import { Vector3 } from 'three';
import { Viewer } from './viewer.js';
import { parseFbxBinary, isBinaryFbx } from './loaders/fbxBinary.js';
import { parseStl } from './loaders/stl.js';
import { parseWithThree } from './loaders/generic.js';
import { createSceneModel, updateMatrix, worldAnchor, metersPerUnit, modelBox, UNITS } from './core/sceneModel.js';
import { findClashes } from './core/clash.js';

const $ = ( id ) => document.getElementById( id );
const esc = ( s ) => String( s ).replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } )[ c ] );
const fmtInt = ( n ) => n.toLocaleString( 'ru-RU' );
const fmtM = ( v ) => v.toLocaleString( 'ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 } );
const fmtSize = ( b ) => b > 1e9 ? `${( b / 1e9 ).toFixed( 2 )} ГБ` : `${( b / 1e6 ).toFixed( 1 )} МБ`;

const state = {
	models: [],
	sceneOrigin: [ 0, 0, 0 ],
	clashes: [],
	stale: false,
	selected: null,
};

const viewer = new Viewer( $( 'viewport' ), { onPick: showPick } );
window.__app = { state, viewer }; // для автотестов

// ---------- прогресс ----------

function progress( show, text, frac ) {

	$( 'progress' ).classList.toggle( 'hidden', ! show );
	if ( text ) $( 'progressText' ).textContent = text;
	if ( frac !== undefined ) $( 'progressBar' ).style.width = `${Math.round( frac * 100 )}%`;

}

// ---------- загрузка ----------

async function parseFile( file, role, onProgress ) {

	const ext = file.name.split( '.' ).pop().toLowerCase();
	const opts = { onProgress, label: role === 'scaffold' ? 'Элемент лесов' : 'Объект' };
	if ( ext === 'fbx' ) {

		if ( await isBinaryFbx( file ) ) return parseFbxBinary( file, opts );
		return parseWithThree( file, 'fbx', opts );

	}

	if ( ext === 'stl' ) return parseStl( file, opts );
	if ( [ 'obj', 'glb', 'gltf' ].includes( ext ) ) return parseWithThree( file, ext, opts );
	throw new Error( `Формат .${ext} не поддерживается. Нужны FBX, STL, OBJ или glTF.` );

}

async function addFiles( files, role ) {

	for ( const file of files ) {

		progress( true, `Открываю ${file.name}…`, 0 );
		try {

			const parsed = await parseFile( file, role, ( f, t ) => progress( true, `${file.name}: ${t}`, f ) );
			if ( parsed.objects.count === 0 ) throw new Error( 'В файле не найдено ни одной сетки (3D-геометрии).' );
			const model = createSceneModel( parsed, { name: file.name, role, fileSize: file.size } );
			model.warnings = [];
			state.models.push( model );
			recomputeOrigin();
			viewer.addModel( model );
			checkPrecision( model );
			if ( state.models.length === 1 || role === 'site' && state.models.filter( ( m ) => m.role === 'site' ).length === 1 ) viewer.frameAll();
			markStale();

		} catch ( err ) {

			console.error( err );
			const msg = err instanceof RangeError || /memory|allocation/i.test( err.message )
				? 'Не хватает памяти: модель слишком большая для браузера. Выгрузите из Navisworks зону поменьше.'
				: err.message;
			alert( `Не удалось открыть ${file.name}:\n${msg}` );

		}

	}

	progress( false );
	renderModels();

}

// Начало координат сцены — по первой модели площадки (или первой модели вообще).
function recomputeOrigin() {

	const first = state.models.find( ( m ) => m.role === 'site' ) || state.models[ 0 ];
	const origin = first ? worldAnchor( first ) : [ 0, 0, 0 ];
	const changed = origin.some( ( v, k ) => v !== state.sceneOrigin[ k ] );
	const shift = new Vector3( state.sceneOrigin[ 0 ] - origin[ 0 ], state.sceneOrigin[ 1 ] - origin[ 1 ], state.sceneOrigin[ 2 ] - origin[ 2 ] );
	state.sceneOrigin = origin;
	for ( const m of state.models ) {

		updateMatrix( m, origin );
		viewer.syncModel( m );

	}

	if ( changed ) {

		// камера и найденные точки остаются на месте в мировых координатах
		viewer.camera.position.add( shift );
		viewer.controls.target.add( shift );
		viewer.controls.update();
		for ( const c of state.clashes ) {

			c.point.add( shift );
			c.box.translate( shift );

		}

	}

}

// В STL и OBJ координаты хранятся во float32: далеко от начала координат точность падает.
function checkPrecision( model ) {

	model.warnings = [];
	if ( ! /STL|OBJ/.test( model.info.format ) ) return;
	const b = model.bboxLocal;
	const o = model.localOrigin;
	let maxAbs = 0;
	for ( let k = 0; k < 3; k ++ ) maxAbs = Math.max( maxAbs, Math.abs( b.min[ k ] + o[ k ] ), Math.abs( b.max[ k ] + o[ k ] ) );
	const stepMm = maxAbs * Math.pow( 2, - 23 ) * metersPerUnit( model ) * 1000;
	if ( stepMm > 0.5 ) {

		model.warnings.push( `Координаты в файле большие: точность хранения около ${stepMm.toFixed( 1 )} мм. Перенесите леса в AutoCAD ближе к началу координат и задайте здесь точку вставки.` );

	}

}

// ---------- панель моделей ----------

function renderModels() {

	const list = $( 'modelList' );
	list.innerHTML = '';
	for ( const m of state.models ) {

		const box = modelBox( m );
		const size = box.isEmpty() ? null : box.getSize( new Vector3() );
		const el = document.createElement( 'div' );
		el.className = 'model';
		const unitOptions = UNITS.map( ( u ) => `<option value="${u.id}" ${u.id === m.placement.unit ? 'selected' : ''}>${u.label}</option>` ).join( '' );
		el.innerHTML = `
			<div class="title">
				<input type="checkbox" data-k="visible" ${m.visible ? 'checked' : ''} title="Показывать">
				<span class="role ${m.role}">${m.role === 'site' ? 'площадка' : 'леса'}</span>
				<span class="name" title="${esc( m.name )}">${esc( m.name )}</span>
				<button class="icon" data-k="remove" title="Убрать модель">✕</button>
			</div>
			<div class="meta">${esc( m.info.format )} · ${fmtSize( m.fileSize || 0 )} · объектов ${fmtInt( m.info.objects )} · треугольников ${fmtInt( m.info.triangles )}${size ? ` · габарит ${size.x.toFixed( 1 )} × ${size.y.toFixed( 1 )} × ${size.z.toFixed( 1 )} м` : ''}</div>
			${m.warnings.map( ( w ) => `<div class="info warn">${esc( w )}</div>` ).join( '' )}
			<details ${m.role === 'scaffold' ? 'open' : ''}>
				<summary>Единицы и размещение</summary>
				<div class="grid">
					<span>Единицы файла</span><span><select data-k="unit">${unitOptions}</select>${m.unitsFromFile ? ' <span class="hint">из файла</span>' : ''}</span>
					<span>Вставка X, м</span><input type="number" step="0.001" data-k="x" value="${m.placement.x}">
					<span>Вставка Y, м</span><input type="number" step="0.001" data-k="y" value="${m.placement.y}">
					<span>Вставка Z, м</span><input type="number" step="0.001" data-k="z" value="${m.placement.z}">
					<span>Поворот, °</span><input type="number" step="0.1" data-k="rotDeg" value="${m.placement.rotDeg}">
					<span>Ось вверх</span><label><input type="checkbox" data-k="yUp" ${m.placement.yUp ? 'checked' : ''}> модель лежит на боку (Y-вверх)</label>
				</div>
				<p class="hint">Если леса начерчены в тех же координатах, что и площадка, оставьте вставку 0. Поворот — вокруг оси Z относительно точки вставки.</p>
			</details>`;
		el.addEventListener( 'change', ( e ) => {

			const k = e.target.dataset.k;
			if ( ! k ) return;
			if ( k === 'visible' ) {

				m.visible = e.target.checked;
				viewer.syncModel( m );
				return;

			}

			if ( k === 'unit' ) m.placement.unit = e.target.value;
			else if ( k === 'yUp' ) m.placement.yUp = e.target.checked;
			else m.placement[ k ] = parseFloat( e.target.value ) || 0;
			recomputeOrigin();
			checkPrecision( m );
			markStale();
			renderModels();

		} );
		el.querySelector( '[data-k=remove]' ).addEventListener( 'click', () => {

			viewer.removeModel( m );
			state.models.splice( state.models.indexOf( m ), 1 );
			state.clashes = state.clashes.filter( ( c ) => c.site !== m && c.scaffold !== m );
			recomputeOrigin();
			markStale();
			renderModels();
			renderClashes();

		} );
		list.appendChild( el );

	}

	const hasSite = state.models.some( ( m ) => m.role === 'site' );
	const hasScaf = state.models.some( ( m ) => m.role === 'scaffold' );
	$( 'btnRun' ).disabled = ! ( hasSite && hasScaf );
	$( 'statusbar' ).textContent = ! state.models.length ? 'Загрузите модели площадки и лесов.'
		: ! ( hasSite && hasScaf ) ? `Добавьте ${hasSite ? 'леса' : 'площадку'}. Щелчок по объекту — его имя и координаты.`
			: 'Щелчок по объекту — его имя и координаты. Двойной щелчок — центр вращения.';


}

function markStale() {

	if ( state.clashes.length ) {

		state.stale = true;
		$( 'runInfo' ).className = 'info warn';
		$( 'runInfo' ).textContent = 'Модели или их размещение изменились — запустите проверку заново.';

	}

}

// ---------- проверка ----------

function toleranceM() {

	return Math.max( 0, parseFloat( $( 'inTol' ).value ) || 0 ) / 1000;

}

async function runCheck() {

	const site = state.models.filter( ( m ) => m.role === 'site' );
	const scaf = state.models.filter( ( m ) => m.role === 'scaffold' );
	const t0 = performance.now();
	progress( true, 'Поиск столкновений…', 0 );
	try {

		const found = await findClashes( site, scaf, { onProgress: ( f, t ) => progress( true, t, f ) } );
		found.forEach( ( c, i ) => {

			c.number = i + 1;

		} );
		state.clashes = found;
		state.stale = false;
		state.selected = null;
		viewer.clearHighlight();
		$( 'details' ).classList.add( 'hidden' );
		const sec = ( ( performance.now() - t0 ) / 1000 ).toFixed( 1 );
		$( 'runInfo' ).className = 'info';
		state.runSeconds = sec;
		renderClashes();

	} catch ( err ) {

		console.error( err );
		$( 'runInfo' ).className = 'info error';
		$( 'runInfo' ).textContent = `Ошибка проверки: ${err.message}`;

	}

	progress( false );

}

function visibleClashes() {

	const tol = toleranceM();
	return state.clashes.filter( ( c ) => c.depth >= tol && c.depth > 0 );

}

const shortName = ( path ) => {

	const parts = path.split( ' / ' );
	return parts.slice( - 2 ).join( ' / ' );

};

function renderClashes() {

	const list = $( 'clashList' );
	const items = visibleClashes();
	$( 'clashCount' ).textContent = state.clashes.length ? fmtInt( items.length ) : '';
	if ( state.clashes.length && ! state.stale ) {

		const touches = state.clashes.length - items.length;
		$( 'runInfo' ).className = 'info';
		$( 'runInfo' ).textContent = `Проверено за ${state.runSeconds} с: столкновений ${fmtInt( items.length )}` + ( touches ? `, касаний и пересечений мельче допуска ${fmtInt( touches )} (скрыты).` : '.' );

	}

	if ( ! state.clashes.length ) {

		list.innerHTML = '<div class="empty">Проверка ещё не запускалась.</div>';
		return;

	}

	if ( ! items.length ) {

		list.innerHTML = '<div class="empty">Столкновений глубже допуска нет.</div>';
		return;

	}

	const html = items.map( ( c ) => {

		const siteName = c.site.objects.names[ c.siteObject ];
		const scafName = c.scaffold.objects.names[ c.scaffoldObject ];
		return `<div class="item ${state.selected === c ? 'selected' : ''}" data-n="${c.number}">
			<div class="l1"><span class="num">№${c.number}</span><span class="what" title="${esc( siteName )}">${esc( shortName( siteName ) )}</span><span class="depth">${Math.round( c.depth * 1000 )} мм</span></div>
			<div class="l2" title="${esc( scafName )}">${esc( shortName( scafName ) )} · ${esc( c.scaffold.name )}</div>
		</div>`;

	} );
	list.innerHTML = html.join( '' );

}

function absPoint( p ) {

	return [ p.x + state.sceneOrigin[ 0 ], p.y + state.sceneOrigin[ 1 ], p.z + state.sceneOrigin[ 2 ] ];

}

function selectClash( c ) {

	state.selected = c;
	viewer.showClash( c );
	for ( const el of document.querySelectorAll( '#clashList .item' ) ) el.classList.toggle( 'selected', + el.dataset.n === c.number );
	const [ x, y, z ] = absPoint( c.point );
	$( 'details' ).classList.remove( 'hidden' );
	$( 'details' ).innerHTML = `
		<h3>Столкновение №${c.number}</h3>
		<div class="kv">
			<div><span class="swatch" style="background:#e53935"></span>Объект</div><div>${esc( c.site.objects.names[ c.siteObject ] )}</div>
			<div><span class="swatch" style="background:#1e88e5"></span>Леса</div><div>${esc( c.scaffold.objects.names[ c.scaffoldObject ] )}</div>
			<div>Глубина</div><div>≈ ${Math.round( c.depth * 1000 )} мм</div>
			<div>Точка, м</div><div>X ${fmtM( x )}<br>Y ${fmtM( y )}<br>Z ${fmtM( z )}</div>
		</div>`;

}

// ---------- выбор объекта ----------

function showPick( hit ) {

	if ( ! hit ) {

		$( 'statusbar' ).textContent = 'Ничего не выбрано.';
		return;

	}

	const [ x, y, z ] = absPoint( hit.point );
	$( 'statusbar' ).textContent = `${hit.model.objects.names[ hit.objectId ]}  ·  ${hit.model.name}  ·  X ${fmtM( x )}  Y ${fmtM( y )}  Z ${fmtM( z )} м`;

}

// ---------- события ----------

$( 'inSite' ).addEventListener( 'change', async ( e ) => {

	await addFiles( [ ...e.target.files ], 'site' );
	e.target.value = '';

} );
$( 'inScaffold' ).addEventListener( 'change', async ( e ) => {

	await addFiles( [ ...e.target.files ], 'scaffold' );
	e.target.value = '';

} );
$( 'btnRun' ).addEventListener( 'click', runCheck );
$( 'inTol' ).addEventListener( 'input', renderClashes );
$( 'clashList' ).addEventListener( 'click', ( e ) => {

	const el = e.target.closest( '.item' );
	if ( ! el ) return;
	const c = state.clashes.find( ( c ) => c.number === + el.dataset.n );
	if ( c ) selectClash( c );

} );
$( 'btnFrame' ).addEventListener( 'click', () => viewer.frameAll() );
$( 'btnHelp' ).addEventListener( 'click', () => $( 'help' ).classList.remove( 'hidden' ) );
$( 'btnHelpClose' ).addEventListener( 'click', () => $( 'help' ).classList.add( 'hidden' ) );

renderModels();
renderClashes();

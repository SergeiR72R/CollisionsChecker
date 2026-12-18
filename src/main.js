import { Box3, Vector3 } from 'three';
import { Viewer, PAIR_COLORS } from './viewer.js';
import { parseFbxBinary, isBinaryFbx } from './loaders/fbxBinary.js';
import { parseStl } from './loaders/stl.js';
import { parseWithThree } from './loaders/generic.js';
import { createSceneModel, updateMatrix, worldAnchor, metersPerUnit, modelBox, mainGroupBox, UNITS } from './core/sceneModel.js';
import { findClashes } from './core/clash.js';
import { STATUSES, statusLabel, mergeCheck, createRecords } from './core/records.js';
import { buildProject, parseProject, PROJECT_EXTENSION } from './core/project.js';
import { buildHtmlReport, buildCsv } from './core/report.js';

const $ = ( id ) => document.getElementById( id );
const esc = ( s ) => String( s ?? '' ).replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } )[ c ] );
const fmtInt = ( n ) => n.toLocaleString( 'ru-RU' );
const fmtM = ( v ) => v.toLocaleString( 'ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 } );
const fmtSize = ( b ) => b > 1e9 ? `${( b / 1e9 ).toFixed( 2 )} ГБ` : `${( b / 1e6 ).toFixed( 1 )} МБ`;
const fmtDate = ( iso ) => iso ? new Date( iso ).toLocaleString( 'ru-RU', { dateStyle: 'short', timeStyle: 'short' } ) : '';
const tick = () => new Promise( ( r ) => setTimeout( r, 0 ) );
const MAX_RENDER = 2000;
const REPORT_IMAGES = 300;
const DISPLAY_MODES = [ 'normal', 'dim', 'pair' ];

const state = {
	title: '',
	user: '',
	models: [],
	sceneOrigin: [ 0, 0, 0 ],
	clashes: [], // все найденные пары последней проверки, включая касания
	records: [], // записи: номер, статус, комментарий, вид
	nextNumber: 1,
	lastCheck: null,
	checked: false, // проверка запускалась в этом сеансе
	stale: false,
	selected: null,
	visible: [], // записи в порядке списка
	settings: { tolerance: 3, clipEnabled: true, clipMargin: 5, ignoreOutliers: true, display: 'dim', groupBy: 'none', sort: 'depth' },
	filters: { statuses: new Set( [ 'new', 'active', 'fixed', 'ok' ] ), text: '' },
	collapsed: new Set(),
	pending: null, // модели, которых ждёт открытый проект
	clipBox: null,
	dirty: false,
	fileHandle: null,
};

const viewer = new Viewer( $( 'viewport' ), { onPick: showPick } );
window.__app = { state, viewer }; // для автотестов

try {

	state.user = localStorage.getItem( 'cc.user' ) || '';

} catch { /* хранилище недоступно — имя просто не запомнится */ }

// ---------- мелочи ----------

function progress( show, text, frac ) {

	$( 'progress' ).classList.toggle( 'hidden', ! show );
	if ( text ) $( 'progressText' ).textContent = text;
	if ( frac !== undefined ) $( 'progressBar' ).style.width = `${Math.round( frac * 100 )}%`;

}

function status( text ) {

	$( 'statusbar' ).textContent = text;

}

function markDirty() {

	state.dirty = true;

}

const toScene = ( p ) => new Vector3( p[ 0 ] - state.sceneOrigin[ 0 ], p[ 1 ] - state.sceneOrigin[ 1 ], p[ 2 ] - state.sceneOrigin[ 2 ] );
const toWorld = ( a ) => [ a[ 0 ] + state.sceneOrigin[ 0 ], a[ 1 ] + state.sceneOrigin[ 1 ], a[ 2 ] + state.sceneOrigin[ 2 ] ];
const toleranceM = () => Math.max( 0, state.settings.tolerance ) / 1000;
const shortName = ( path ) => String( path || '' ).split( ' / ' ).slice( - 2 ).join( ' / ' ) || '—';

function download( content, name, type ) {

	const url = URL.createObjectURL( new Blob( [ content ], { type } ) );
	const a = document.createElement( 'a' );
	a.href = url;
	a.download = name;
	document.body.appendChild( a );
	a.click();
	a.remove();
	setTimeout( () => URL.revokeObjectURL( url ), 10000 );

}

const fileBase = () => ( state.title.trim() || 'Проверка лесов' ).replace( /[\\/:*?"<>|]+/g, '_' );

// ---------- загрузка моделей ----------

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

// saved — описание модели из проекта (размещение, видимость, размер файла).
async function addFile( file, role, saved ) {

	progress( true, `Открываю ${file.name}…`, 0 );
	try {

		const parsed = await parseFile( file, role, ( f, t ) => progress( true, `${file.name}: ${t}`, f ) );
		if ( parsed.objects.count === 0 ) throw new Error( 'В файле не найдено ни одной сетки (3D-геометрии).' );
		const model = createSceneModel( parsed, { name: file.name, role, fileSize: file.size } );
		model.notes = [];
		if ( parsed.info.otherGeometry ) model.notes.push( `В файле есть ${fmtInt( parsed.info.otherGeometry )} объектов не в виде сеток (линии, кривые) — они не показаны и не проверяются.` );
		if ( saved ) {

			if ( saved.placement ) {

				const p = saved.placement;
				if ( UNITS.some( ( u ) => u.id === p.unit ) ) model.placement.unit = p.unit;
				for ( const k of [ 'x', 'y', 'z', 'rotDeg' ] ) if ( Number.isFinite( p[ k ] ) ) model.placement[ k ] = p[ k ];
				model.placement.yUp = !! p.yUp;

			}

			model.visible = saved.visible !== false;
			if ( saved.fileSize && saved.fileSize !== file.size ) model.notes.push( 'Файл отличается от сохранённого в проекте (другой размер) — вероятно, это новая версия модели.' );

		}

		state.models.push( model );
		refreshScene();
		viewer.addModel( model );
		markStale();
		markDirty();
		return model;

	} catch ( err ) {

		console.error( err );
		const msg = err instanceof RangeError || /memory|allocation/i.test( err.message )
			? 'Не хватает памяти: модель слишком большая для браузера. Выгрузите из Navisworks зону поменьше.'
			: err.message;
		alert( `Не удалось открыть ${file.name}:\n${msg}` );
		return null;

	} finally {

		progress( false );

	}

}

async function addFiles( files, role ) {

	for ( const file of files ) await addFile( file, role );
	renderModels();
	viewer.frameAll();

}

// Пересчитывает всё, что зависит от состава моделей и их размещения:
// начало координат сцены, матрицы, область обрезки.
function refreshScene() {

	const first = state.models.find( ( m ) => m.role === 'site' ) || state.models[ 0 ];
	const origin = first ? worldAnchor( first ) : [ 0, 0, 0 ];
	const shift = new Vector3( state.sceneOrigin[ 0 ] - origin[ 0 ], state.sceneOrigin[ 1 ] - origin[ 1 ], state.sceneOrigin[ 2 ] - origin[ 2 ] );
	state.sceneOrigin = origin;
	for ( const m of state.models ) {

		updateMatrix( m, origin );
		viewer.syncModel( m );

	}

	if ( shift.lengthSq() > 0 ) {

		// камера и найденные точки остаются на месте в мировых координатах
		viewer.camera.position.add( shift );
		viewer.controls.target.add( shift );
		viewer.controls.update();
		for ( const c of state.clashes ) {

			c.point.add( shift );
			c.box.translate( shift );

		}

	}

	updateClip();

}

// В STL и OBJ координаты хранятся во float32: далеко от начала координат точность падает.
function modelWarnings( model ) {

	const out = [ ...model.notes ];
	if ( /STL|OBJ/.test( model.info.format ) ) {

		const b = model.bboxLocal, o = model.localOrigin;
		let maxAbs = 0;
		for ( let k = 0; k < 3; k ++ ) maxAbs = Math.max( maxAbs, Math.abs( b.min[ k ] + o[ k ] ), Math.abs( b.max[ k ] + o[ k ] ) );
		const stepMm = maxAbs * Math.pow( 2, - 23 ) * metersPerUnit( model ) * 1000;
		if ( stepMm > 0.5 ) out.push( `Координаты в файле большие: точность хранения около ${stepMm.toFixed( 1 )} мм. Перенесите леса в AutoCAD ближе к началу координат и задайте здесь точку вставки.` );

	}

	return out;

}

// ---------- обрезка по лесам ----------

function updateClip() {

	const box = new Box3();
	for ( const m of state.models ) {

		if ( m.role !== 'scaffold' ) continue;
		m.group = mainGroupBox( m );
		if ( m.visible ) box.union( state.settings.ignoreOutliers ? m.group.main : m.group.full );

	}

	state.clipBox = state.settings.clipEnabled && ! box.isEmpty() ? box.expandByScalar( Math.max( 0, state.settings.clipMargin ) ) : null;
	applyClip();

}

function applyClip() {

	let box = state.clipBox;
	const rec = state.selected;
	if ( box && rec ) {

		// Столкновение за пределами области (удалённый объект лесов) — показываем его окружение.
		const p = toScene( rec.point );
		if ( ! box.containsPoint( p ) ) box = new Box3().setFromCenterAndSize( p, new Vector3( 1, 1, 1 ).multiplyScalar( 2 * state.settings.clipMargin + 6 ) );

	}

	viewer.setClipBox( box );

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
		const g = m.group;
		const outlierNote = g && g.outliers ? `<div class="info warn">${fmtInt( g.outliers )} объектов лежат в стороне от основной группы (до ${Math.round( g.distance )} м).
			<label><input type="checkbox" data-k="ignoreOutliers" ${state.settings.ignoreOutliers ? 'checked' : ''}> не учитывать их в границах обрезки</label></div>` : '';
		el.innerHTML = `
			<div class="title">
				<input type="checkbox" data-k="visible" ${m.visible ? 'checked' : ''} title="Показывать и проверять">
				<span class="role ${m.role}">${m.role === 'site' ? 'площадка' : 'леса'}</span>
				<span class="name" title="${esc( m.name )}">${esc( m.name )}</span>
				<button class="icon" data-k="remove" title="Убрать модель">✕</button>
			</div>
			<div class="meta">${esc( m.info.format )} · ${fmtSize( m.fileSize || 0 )} · объектов ${fmtInt( m.info.objects )} · треугольников ${fmtInt( m.info.triangles )}${size ? ` · ${size.x.toFixed( 1 )} × ${size.y.toFixed( 1 )} × ${size.z.toFixed( 1 )} м` : ''}</div>
			${modelWarnings( m ).map( ( w ) => `<div class="info warn">${esc( w )}</div>` ).join( '' )}
			${outlierNote}
			<details ${m.role === 'scaffold' && ! m.unitsFromFile ? 'open' : ''}>
				<summary>Единицы и размещение</summary>
				<div class="grid">
					<span>Единицы файла</span><span><select data-k="unit">${unitOptions}</select>${m.unitsFromFile ? ' <span class="hint">из файла</span>' : ''}</span>
					<span>Вставка X, м</span><input type="number" step="0.001" data-k="x" value="${m.placement.x}">
					<span>Вставка Y, м</span><input type="number" step="0.001" data-k="y" value="${m.placement.y}">
					<span>Вставка Z, м</span><input type="number" step="0.001" data-k="z" value="${m.placement.z}">
					<span>Поворот, °</span><input type="number" step="0.1" data-k="rotDeg" value="${m.placement.rotDeg}">
					<span>Ось вверх</span><label><input type="checkbox" data-k="yUp" ${m.placement.yUp ? 'checked' : ''}> модель лежит на боку (Y-вверх)</label>
				</div>
				<p class="hint">Если модель в тех же координатах, что и площадка, оставьте вставку 0. Поворот — вокруг оси Z относительно точки вставки.</p>
			</details>`;
		el.addEventListener( 'change', ( e ) => {

			const k = e.target.dataset.k;
			if ( ! k ) return;
			if ( k === 'ignoreOutliers' ) state.settings.ignoreOutliers = e.target.checked;
			else if ( k === 'visible' ) m.visible = e.target.checked;
			else if ( k === 'unit' ) m.placement.unit = e.target.value;
			else if ( k === 'yUp' ) m.placement.yUp = e.target.checked;
			else m.placement[ k ] = parseFloat( e.target.value ) || 0;
			refreshScene();
			if ( k !== 'ignoreOutliers' ) markStale();
			markDirty();
			renderModels();

		} );
		el.querySelector( '[data-k=remove]' ).addEventListener( 'click', () => removeModel( m ) );
		list.appendChild( el );

	}

	renderPending();
	const sites = state.models.filter( ( m ) => m.role === 'site' ).length;
	const scafs = state.models.filter( ( m ) => m.role === 'scaffold' ).length;
	$( 'btnRun' ).disabled = ! ( sites && scafs );
	$( 'modelsSummary' ).textContent = state.models.length ? `площадка: ${sites}, леса: ${scafs}` : '';
	if ( ! state.models.length ) status( state.records.length ? 'Проект открыт. Добавьте файлы моделей, чтобы увидеть столкновения в 3D.' : 'Добавьте модель площадки и модель лесов.' );
	else if ( ! ( sites && scafs ) ) status( `Добавьте ${sites ? 'леса' : 'площадку'}. Щелчок по объекту — его имя и координаты.` );
	else if ( ! state.checked ) status( 'Модели загружены. Нажмите «Найти столкновения».' );

}

function removeModel( m ) {

	viewer.removeModel( m );
	state.models.splice( state.models.indexOf( m ), 1 );
	state.clashes = state.clashes.filter( ( c ) => c.site !== m && c.scaffold !== m );
	for ( const r of state.records ) if ( r.live && ( r.live.site === m || r.live.scaffold === m ) ) r.live = null;
	refreshScene();
	markStale();
	markDirty();
	renderModels();
	renderClashes();
	if ( state.selected ) selectRecord( state.selected, { keepCamera: true } );

}

function markStale() {

	if ( state.checked ) {

		state.stale = true;
		$( 'runInfo' ).className = 'info warn';
		$( 'runInfo' ).textContent = 'Модели или их размещение изменились — запустите проверку заново.';

	}

}

// ---------- проверка ----------

async function runCheck() {

	const site = state.models.filter( ( m ) => m.role === 'site' );
	const scaf = state.models.filter( ( m ) => m.role === 'scaffold' );
	if ( ! site.length || ! scaf.length ) return;
	const t0 = performance.now();
	progress( true, 'Поиск столкновений…', 0 );
	try {

		const found = await findClashes( site, scaf, { onProgress: ( f, t ) => progress( true, t, f ) } );
		const now = new Date().toISOString();
		const hadRecords = state.records.length > 0;
		for ( const r of state.records ) r.isNew = false;
		state.clashes = found;
		const summary = mergeCheck( state.records, found, { sceneOrigin: state.sceneOrigin, now } );
		const made = createRecords( state.records, found, { tolerance: toleranceM(), sceneOrigin: state.sceneOrigin, now, nextNumber: state.nextNumber, markNew: hadRecords } );
		state.nextNumber = made.nextNumber;
		state.lastCheck = now;
		state.checked = true;
		state.stale = false;
		state.checkSummary = { ...summary, created: made.created, hadRecords, seconds: ( ( performance.now() - t0 ) / 1000 ).toFixed( 1 ) };
		if ( summary.gone && ! state.filters.statuses.has( 'gone' ) ) state.filters.statuses.add( 'gone' );
		markDirty();
		renderClashes();
		if ( state.selected ) selectRecord( state.selected, { keepCamera: true } );
		if ( state.visible.length ) $( 'secModels' ).open = false;
		status( 'Проверка завершена. Выбирайте столкновения в списке; клавиши ↓ ↑ — следующее и предыдущее.' );

	} catch ( err ) {

		console.error( err );
		$( 'runInfo' ).className = 'info error';
		$( 'runInfo' ).textContent = `Ошибка проверки: ${err.message}`;

	}

	progress( false );

}

function renderRunInfo() {

	if ( state.stale || ! state.checked ) return;
	const s = state.checkSummary;
	const tol = toleranceM();
	const real = state.clashes.filter( ( c ) => c.depth > 0 && c.depth >= tol ).length;
	const touches = state.clashes.length - real;
	let text = `Проверено за ${s.seconds} с: столкновений ${fmtInt( real )}`;
	if ( touches ) text += `, касаний мельче допуска ${fmtInt( touches )} (скрыты)`;
	if ( s.hadRecords ) text += `. По сравнению с прошлой проверкой: новых ${fmtInt( s.created )}, устранено ${fmtInt( s.gone )}` + ( s.reopened ? `, появилось снова ${fmtInt( s.reopened )}` : '' );
	$( 'runInfo' ).className = 'info';
	$( 'runInfo' ).textContent = text + '.';

}

// ---------- список ----------

function passesBase( rec, tol, text ) {

	if ( rec.live && ( rec.live.depth <= 0 || rec.live.depth < tol ) ) return false;
	if ( text ) {

		const hay = `№${rec.id} ${rec.siteName} ${rec.scaffoldName} ${rec.comment}`.toLowerCase();
		if ( ! hay.includes( text ) ) return false;

	}

	return true;

}

const groupKeyOf = ( rec, by ) => {

	const s = rec.sig[ by ];
	return `${by}:${s.v}:${s.c.join( ',' )}`;

};

function renderClashes() {

	const tol = toleranceM();
	const text = state.filters.text.trim().toLowerCase();
	const base = state.records.filter( ( r ) => passesBase( r, tol, text ) );
	const counts = {};
	for ( const r of base ) counts[ r.status ] = ( counts[ r.status ] || 0 ) + 1;
	const items = base.filter( ( r ) => state.filters.statuses.has( r.status ) );
	const cmp = state.settings.sort === 'id' ? ( a, b ) => a.id - b.id : ( a, b ) => ( b.depth || 0 ) - ( a.depth || 0 ) || a.id - b.id;
	items.sort( cmp );

	// фильтр по статусам
	$( 'chips' ).innerHTML = STATUSES.filter( ( s ) => ! s.auto || counts[ s.id ] ).map( ( s ) =>
		`<button class="chip st-${s.id} ${state.filters.statuses.has( s.id ) ? '' : 'off'}" data-status="${s.id}" title="Показать или скрыть">${esc( s.label )} <b>${fmtInt( counts[ s.id ] || 0 )}</b></button>` ).join( '' );
	$( 'chips' ).classList.toggle( 'hidden', ! state.records.length );

	// прогресс: сколько разобрано
	const doneCount = ( counts.fixed || 0 ) + ( counts.ok || 0 ) + ( counts.gone || 0 );
	$( 'progressLine' ).classList.toggle( 'hidden', ! base.length );
	$( 'progressFill' ).style.width = base.length ? `${100 * doneCount / base.length}%` : '0';
	$( 'clashCount' ).textContent = state.records.length ? ( items.length === base.length ? fmtInt( items.length ) : `${fmtInt( items.length )} из ${fmtInt( base.length )}` ) : '';
	$( 'clashCount' ).title = base.length ? `Разобрано ${fmtInt( doneCount )} из ${fmtInt( base.length )}` : '';

	// группы
	const by = state.settings.groupBy;
	let ordered = items, groups = null;
	if ( by !== 'none' ) {

		const map = new Map();
		for ( const r of items ) {

			const k = groupKeyOf( r, by );
			if ( ! map.has( k ) ) map.set( k, { key: k, name: by === 'site' ? r.siteName : r.scaffoldName, items: [] } );
			map.get( k ).items.push( r );

		}

		groups = [ ...map.values() ];
		ordered = groups.flatMap( ( g ) => g.items );

	}

	state.visible = ordered;
	const list = $( 'clashList' );
	if ( ! state.records.length ) {

		list.innerHTML = `<div class="empty">${state.checked ? 'Столкновений не найдено.' : 'Проверка ещё не запускалась.'}</div>`;
		renderRunInfo();
		return;

	}

	if ( ! ordered.length ) {

		list.innerHTML = '<div class="empty">Нет столкновений под текущий фильтр.</div>';
		renderRunInfo();
		return;

	}

	const itemHtml = ( r ) => {

		const done = r.status === 'fixed' || r.status === 'ok' || r.status === 'gone';
		const tags = ( r.isNew ? '<span class="tag st-new">новое</span>' : '' )
			+ ( r.reopened ? '<span class="tag st-active">снова</span>' : '' )
			+ ( r.status === 'fixed' && r.live && state.checked && r.updated < state.lastCheck ? '<span class="tag st-new" title="Отмечено исправленным, но последняя проверка его нашла">не устранено</span>' : '' )
			+ ( r.comment ? '<span title="Есть комментарий">✎</span>' : '' )
			+ ( r.view ? '<span title="Вид сохранён">◉</span>' : '' );
		return `<div class="item st-${r.status} ${done ? 'done' : ''} ${state.selected === r ? 'selected' : ''}" data-id="${r.id}">
			<div class="l1"><span class="num">№${r.id}</span><span class="what" title="${esc( r.siteName )}">${esc( shortName( r.siteName ) )}</span><span class="depth">${r.depth ? `${Math.round( r.depth * 1000 )} мм` : ''}</span></div>
			<div class="l2"><span class="sn" title="${esc( r.scaffoldName )}">${esc( shortName( r.scaffoldName ) )}</span>${tags}</div>
		</div>`;

	};

	let html = '', rendered = 0;
	if ( groups ) {

		for ( const g of groups ) {

			if ( rendered >= MAX_RENDER ) break;
			const closed = state.collapsed.has( g.key );
			const open = g.items.filter( ( r ) => r.status === 'new' || r.status === 'active' ).length;
			html += `<div class="group" data-group="${esc( g.key )}"><span>${closed ? '▸' : '▾'}</span><span class="gname" title="${esc( g.name )}">${esc( shortName( g.name ) )}</span><span class="gcount">${open ? `осталось ${open} из ` : ''}${g.items.length}</span></div>`;
			if ( ! closed ) for ( const r of g.items ) {

				html += itemHtml( r );
				rendered ++;

			}

		}

	} else {

		for ( const r of ordered.slice( 0, MAX_RENDER ) ) html += itemHtml( r );
		rendered = Math.min( ordered.length, MAX_RENDER );

	}

	if ( ordered.length > MAX_RENDER ) html += `<div class="empty">Показаны первые ${fmtInt( MAX_RENDER )}. Сузьте фильтр или включите группировку.</div>`;
	list.innerHTML = html;
	renderRunInfo();

}

// ---------- выбор столкновения ----------

function selectRecord( rec, { keepCamera = false } = {} ) {

	state.selected = rec;
	applyClip();
	const point = toScene( rec.point );
	const size = rec.live ? Math.max( 0.3, rec.live.box.getSize( new Vector3() ).length() ) : 0.5;
	const view = rec.view ? { position: toScene( rec.view.position ).toArray(), target: toScene( rec.view.target ).toArray() } : null;
	viewer.showClash( { clash: rec.live, point, size }, { view, keepCamera } );
	const by = state.settings.groupBy;
	if ( by !== 'none' && state.collapsed.delete( groupKeyOf( rec, by ) ) ) renderClashes();
	for ( const el of document.querySelectorAll( '#clashList .item' ) ) el.classList.toggle( 'selected', + el.dataset.id === rec.id );
	document.querySelector( `#clashList .item[data-id="${rec.id}"]` )?.scrollIntoView( { block: 'nearest' } );
	renderDetails();

}

function deselect() {

	state.selected = null;
	viewer.clearHighlight();
	applyClip();
	$( 'details' ).classList.add( 'hidden' );
	for ( const el of document.querySelectorAll( '#clashList .item.selected' ) ) el.classList.remove( 'selected' );

}

function renderDetails() {

	const r = state.selected;
	const el = $( 'details' );
	if ( ! r ) {

		el.classList.add( 'hidden' );
		return;

	}

	const idx = state.visible.indexOf( r );
	const notes = [];
	if ( r.status === 'gone' ) notes.push( '<span class="tag st-gone">при последней проверке не найдено</span>' );
	else if ( ! r.live ) notes.push( `<span class="warn">${state.models.length ? 'Пара не найдена в загруженных моделях — показана только точка. Запустите проверку.' : 'Модели не загружены — показана только точка.'}</span>` );
	if ( r.reopened ) notes.push( '<span class="tag st-active">появилось снова после устранения</span>' );
	if ( r.status === 'fixed' && r.live && state.checked && r.updated < state.lastCheck ) notes.push( '<span class="tag st-new">отмечено исправленным, но последняя проверка его нашла</span>' );
	el.className = `details st-${r.status}`;
	el.innerHTML = `
		<div class="dhead">
			<span class="num">№${r.id}</span>
			<span class="pos">${idx >= 0 ? `${idx + 1} из ${state.visible.length}` : 'скрыто фильтром'}</span>
			<button data-a="prev" title="Предыдущее (↑)">‹</button>
			<button data-a="next" title="Следующее (↓)">›</button>
			<button data-a="close" title="Снять выбор (Esc)">✕</button>
		</div>
		<div class="statusbtns">
			${STATUSES.filter( ( s ) => ! s.auto ).map( ( s ) => `<button class="st-${s.id} ${r.status === s.id ? 'on' : ''}" data-status="${s.id}">${esc( s.label )}<kbd>${s.key}</kbd></button>` ).join( '' )}
		</div>
		<div class="notes">${notes.join( '' )}</div>
		<div class="kv">
			<div><span class="swatch" style="background:${PAIR_COLORS.site}"></span>Объект</div><div class="long">${esc( r.siteName )}</div>
			<div><span class="swatch" style="background:${PAIR_COLORS.scaffold}"></span>Леса</div><div class="long">${esc( r.scaffoldName )}</div>
			<div>Глубина</div><div>${r.depth ? `≈ ${Math.round( r.depth * 1000 )} мм` : '—'}</div>
			<div>Точка, м</div><div>X ${fmtM( r.point[ 0 ] )} · Y ${fmtM( r.point[ 1 ] )} · Z ${fmtM( r.point[ 2 ] )}</div>
		</div>
		<textarea id="inComment" rows="2" placeholder="Комментарий: что сделать, кто отвечает…">${esc( r.comment )}</textarea>
		<div class="row" style="margin-top:8px">
			<button data-a="saveView" title="Запомнить текущий вид для этого столкновения (V)">${r.view ? 'Обновить вид' : 'Запомнить вид'}</button>
			${r.view ? '<button data-a="resetView" title="Вернуть автоматический вид">Сбросить вид</button>' : ''}
		</div>
		${r.by || r.updated !== r.created ? `<div class="stamp">Изменено: ${esc( r.by )} ${esc( fmtDate( r.updated ) )}</div>` : ''}`;

}

function touch( rec ) {

	rec.updated = new Date().toISOString();
	rec.by = state.user;
	markDirty();

}

function setStatus( rec, id ) {

	if ( rec.status === id ) return;
	rec.status = id;
	rec.reopened = false;
	rec.isNew = false;
	touch( rec );
	renderClashes();
	renderDetails();

}

function step( delta ) {

	const list = state.visible;
	if ( ! list.length ) return;
	let i = state.selected ? list.indexOf( state.selected ) : - 1;
	i = i < 0 ? ( delta > 0 ? 0 : list.length - 1 ) : Math.min( list.length - 1, Math.max( 0, i + delta ) );
	selectRecord( list[ i ] );

}

function saveView() {

	const r = state.selected;
	if ( ! r ) return;
	const v = viewer.getView();
	r.view = { position: toWorld( v.position ), target: toWorld( v.target ) };
	touch( r );
	renderClashes();
	renderDetails();
	status( `Вид для столкновения №${r.id} сохранён.` );

}

function setDisplay( mode ) {

	state.settings.display = mode;
	viewer.setDisplay( mode );
	for ( const b of document.querySelectorAll( '#segDisplay button' ) ) b.classList.toggle( 'on', b.dataset.mode === mode );

}

function showPick( hit ) {

	if ( ! hit ) return;
	const [ x, y, z ] = toWorld( hit.point.toArray() );
	status( `${hit.model.objects.names[ hit.objectId ]}  ·  ${hit.model.name}  ·  X ${fmtM( x )}  Y ${fmtM( y )}  Z ${fmtM( z )} м` );

}

// ---------- проект ----------

async function saveProject() {

	const text = JSON.stringify( buildProject( state ), null, 1 );
	const name = fileBase() + PROJECT_EXTENSION;
	let saved = false;
	if ( window.showSaveFilePicker ) {

		try {

			if ( ! state.fileHandle ) state.fileHandle = await window.showSaveFilePicker( { suggestedName: name, types: [ { description: 'Проект проверки лесов', accept: { 'application/json': [ '.json' ] } } ] } );
			const w = await state.fileHandle.createWritable();
			await w.write( text );
			await w.close();
			saved = true;

		} catch ( err ) {

			if ( err.name === 'AbortError' ) return;
			console.warn( err );
			state.fileHandle = null;

		}

	}

	if ( ! saved ) download( text, name, 'application/json' );
	state.dirty = false;
	status( `Проект сохранён${state.fileHandle ? ` в файл ${state.fileHandle.name}` : ` (файл ${name} в папке загрузок)`}. Положите его рядом с моделями — коллеге понадобятся и проект, и модели.` );

}

function resetAll() {

	deselect();
	for ( const m of [ ...state.models ] ) viewer.removeModel( m );
	Object.assign( state, { models: [], clashes: [], records: [], nextNumber: 1, lastCheck: null, checked: false, stale: false, visible: [], pending: null, fileHandle: null, checkSummary: null } );
	state.collapsed.clear();
	$( 'runInfo' ).textContent = '';

}

async function openProjectFiles( files ) {

	const jsonFile = files.find( ( f ) => /\.json$/i.test( f.name ) );
	const modelFiles = files.filter( ( f ) => f !== jsonFile );
	if ( ! jsonFile ) {

		if ( state.pending ) return resolvePending( modelFiles );
		alert( `Выберите файл проекта (${PROJECT_EXTENSION}). Вместе с ним можно сразу выбрать и файлы моделей.` );
		return;

	}

	let project;
	try {

		project = parseProject( await jsonFile.text() );

	} catch ( err ) {

		alert( `Не удалось открыть проект ${jsonFile.name}:\n${err.message}` );
		return;

	}

	if ( ( state.models.length || state.records.length ) && state.dirty && ! confirm( 'Открыть проект? Несохранённые изменения текущей работы будут потеряны.' ) ) return;
	resetAll();
	state.title = project.title;
	for ( const k of Object.keys( state.settings ) ) if ( typeof project.settings[ k ] === typeof state.settings[ k ] ) state.settings[ k ] = project.settings[ k ];
	state.records = project.records;
	state.nextNumber = project.nextNumber;
	state.lastCheck = project.lastCheck;
	state.pending = project.models;
	if ( state.records.some( ( r ) => r.status === 'gone' ) ) state.filters.statuses.add( 'gone' );
	syncControls();
	refreshScene();
	renderClashes();
	await resolvePending( modelFiles );
	state.dirty = false;
	if ( project.saved ) status( `Проект открыт: сохранён ${fmtDate( project.saved )}${project.savedBy ? `, ${project.savedBy}` : ''}.` + ( state.pending ? ' Укажите файлы моделей.' : '' ) );

}

// Раздаёт выбранные файлы моделям, которых ждёт проект; когда все на месте — запускает проверку.
async function resolvePending( files ) {

	if ( ! state.pending ) return;
	const left = [ ...files ];
	for ( const pm of [ ...state.pending ] ) {

		const i = left.findIndex( ( f ) => f.name === pm.name );
		if ( i < 0 ) continue;
		const [ file ] = left.splice( i, 1 );
		if ( await addFile( file, pm.role, pm ) ) state.pending.splice( state.pending.indexOf( pm ), 1 );

	}

	// Файл с другим именем — скорее всего новая версия единственной недостающей модели.
	if ( left.length === 1 && state.pending.length === 1 ) {

		const pm = state.pending[ 0 ];
		if ( confirm( `Использовать файл «${left[ 0 ].name}» вместо «${pm.name}» (${pm.role === 'site' ? 'площадка' : 'леса'})?` ) ) {

			if ( await addFile( left[ 0 ], pm.role, { ...pm, fileSize: 0 } ) ) state.pending = [];
			left.length = 0;

		}

	}

	if ( left.length ) alert( `Эти файлы не совпали по имени ни с одной моделью проекта:\n${left.map( ( f ) => f.name ).join( '\n' )}` );
	if ( ! state.pending.length ) state.pending = null;
	renderModels();
	viewer.frameAll();
	if ( ! state.pending && state.models.some( ( m ) => m.role === 'site' ) && state.models.some( ( m ) => m.role === 'scaffold' ) ) await runCheck();

}

function renderPending() {

	const el = $( 'pending' );
	if ( ! state.pending ) {

		el.innerHTML = '';
		return;

	}

	el.innerHTML = `<div class="notice">Проект ждёт файлы моделей:
		<ul>${state.pending.map( ( m ) => `<li><b>${esc( m.name )}</b> — ${m.role === 'site' ? 'площадка' : 'леса'}${m.fileSize ? `, ${fmtSize( m.fileSize )}` : ''}</li>` ).join( '' )}</ul>
		<div class="row"><label class="btn primary">Указать файлы…<input id="inPending" type="file" multiple accept=".fbx,.stl,.obj,.glb,.gltf"></label><button id="btnPendingSkip">Продолжить без них</button></div></div>`;
	$( 'inPending' ).addEventListener( 'change', async ( e ) => {

		await resolvePending( [ ...e.target.files ] );

	} );
	$( 'btnPendingSkip' ).addEventListener( 'click', () => {

		state.pending = null;
		renderModels();

	} );

}

// ---------- отчёт ----------

async function makeHtmlReport() {

	const list = state.visible;
	if ( ! list.length ) {

		alert( 'В списке нет столкновений. Проверьте фильтр.' );
		return;

	}

	const before = { selected: state.selected, view: viewer.getView() };
	const canShoot = state.models.length > 0;
	const rows = [];
	progress( true, 'Отчёт: снимки…', 0 );
	for ( let i = 0; i < list.length; i ++ ) {

		let image = null;
		if ( canShoot && i < REPORT_IMAGES ) {

			selectRecord( list[ i ] );
			image = viewer.capture( 800 );
			progress( true, `Отчёт: снимок ${i + 1} из ${Math.min( list.length, REPORT_IMAGES )}`, ( i + 1 ) / Math.min( list.length, REPORT_IMAGES ) );
			await tick();

		}

		rows.push( { rec: list[ i ], image } );

	}

	if ( before.selected ) selectRecord( before.selected, { keepCamera: true } ); else deselect();
	viewer.setView( before.view );
	progress( false );
	const tol = toleranceM();
	const total = state.records.filter( ( r ) => passesBase( r, tol, '' ) ).length;
	download( buildHtmlReport( { title: state.title, user: state.user, models: state.models, tolerance: state.settings.tolerance, rows, total, imagesLimit: canShoot ? REPORT_IMAGES : 0 } ), `${fileBase()} — отчёт.html`, 'text/html' );
	status( 'Отчёт сохранён в папку загрузок. Откройте его в браузере; для PDF — «Печать» → «Сохранить как PDF».' );

}

function makeCsv() {

	if ( ! state.visible.length ) {

		alert( 'В списке нет столкновений. Проверьте фильтр.' );
		return;

	}

	download( buildCsv( state.visible ), `${fileBase()} — столкновения.csv`, 'text/csv' );
	status( 'Таблица сохранена в папку загрузок.' );

}

// ---------- события ----------

function syncControls() {

	$( 'inTitle' ).value = state.title;
	$( 'inUser' ).value = state.user;
	$( 'inTol' ).value = state.settings.tolerance;
	$( 'chkClip' ).checked = state.settings.clipEnabled;
	$( 'inMargin' ).value = state.settings.clipMargin;
	$( 'selGroup' ).value = state.settings.groupBy;
	$( 'selSort' ).value = state.settings.sort;
	setDisplay( DISPLAY_MODES.includes( state.settings.display ) ? state.settings.display : 'dim' );

}

const fileInput = ( id, handler ) => $( id ).addEventListener( 'change', async ( e ) => {

	const files = [ ...e.target.files ];
	e.target.value = '';
	await handler( files );

} );

fileInput( 'inSite', ( f ) => addFiles( f, 'site' ) );
fileInput( 'inScaffold', ( f ) => addFiles( f, 'scaffold' ) );
fileInput( 'inProject', openProjectFiles );

$( 'btnRun' ).addEventListener( 'click', runCheck );
$( 'btnSave' ).addEventListener( 'click', saveProject );
$( 'btnFrame' ).addEventListener( 'click', () => viewer.frameAll() );
$( 'btnHelp' ).addEventListener( 'click', () => $( 'help' ).classList.remove( 'hidden' ) );
$( 'btnHelpClose' ).addEventListener( 'click', () => $( 'help' ).classList.add( 'hidden' ) );
$( 'btnReport' ).addEventListener( 'click', ( e ) => {

	e.stopPropagation();
	$( 'reportMenu' ).classList.toggle( 'hidden' );

} );
document.addEventListener( 'click', () => $( 'reportMenu' ).classList.add( 'hidden' ) );
$( 'btnReportHtml' ).addEventListener( 'click', makeHtmlReport );
$( 'btnReportCsv' ).addEventListener( 'click', makeCsv );

$( 'inTitle' ).addEventListener( 'input', ( e ) => {

	state.title = e.target.value;
	markDirty();

} );
$( 'inUser' ).addEventListener( 'input', ( e ) => {

	state.user = e.target.value.trim();
	try {

		localStorage.setItem( 'cc.user', state.user );

	} catch { /* не страшно */ }

} );
$( 'inTol' ).addEventListener( 'input', ( e ) => {

	state.settings.tolerance = Math.max( 0, parseFloat( e.target.value ) || 0 );
	if ( state.checked ) {

		// при уменьшении допуска в списке появляются пары, для которых записей ещё не было
		const made = createRecords( state.records, state.clashes, { tolerance: toleranceM(), sceneOrigin: state.sceneOrigin, now: new Date().toISOString(), nextNumber: state.nextNumber, markNew: false } );
		state.nextNumber = made.nextNumber;

	}

	markDirty();
	renderClashes();
	renderDetails();

} );
$( 'chkClip' ).addEventListener( 'change', ( e ) => {

	state.settings.clipEnabled = e.target.checked;
	updateClip();
	markDirty();

} );
$( 'inMargin' ).addEventListener( 'input', ( e ) => {

	state.settings.clipMargin = Math.max( 0, parseFloat( e.target.value ) || 0 );
	updateClip();
	markDirty();

} );
$( 'segDisplay' ).addEventListener( 'click', ( e ) => {

	if ( e.target.dataset.mode ) setDisplay( e.target.dataset.mode );

} );
$( 'inSearch' ).addEventListener( 'input', ( e ) => {

	state.filters.text = e.target.value;
	renderClashes();

} );
$( 'selGroup' ).addEventListener( 'change', ( e ) => {

	state.settings.groupBy = e.target.value;
	state.collapsed.clear();
	renderClashes();

} );
$( 'selSort' ).addEventListener( 'change', ( e ) => {

	state.settings.sort = e.target.value;
	renderClashes();

} );
$( 'chips' ).addEventListener( 'click', ( e ) => {

	const id = e.target.closest( '[data-status]' )?.dataset.status;
	if ( ! id ) return;
	if ( ! state.filters.statuses.delete( id ) ) state.filters.statuses.add( id );
	renderClashes();
	renderDetails();

} );
$( 'clashList' ).addEventListener( 'click', ( e ) => {

	const g = e.target.closest( '.group' );
	if ( g ) {

		const k = g.dataset.group;
		if ( ! state.collapsed.delete( k ) ) state.collapsed.add( k );
		renderClashes();
		return;

	}

	const el = e.target.closest( '.item' );
	if ( ! el ) return;
	const rec = state.records.find( ( r ) => r.id === + el.dataset.id );
	if ( rec ) selectRecord( rec );

} );
$( 'details' ).addEventListener( 'click', ( e ) => {

	const b = e.target.closest( 'button' );
	const r = state.selected;
	if ( ! b || ! r ) return;
	if ( b.dataset.status ) setStatus( r, b.dataset.status );
	else if ( b.dataset.a === 'prev' ) step( - 1 );
	else if ( b.dataset.a === 'next' ) step( 1 );
	else if ( b.dataset.a === 'close' ) deselect();
	else if ( b.dataset.a === 'saveView' ) saveView();
	else if ( b.dataset.a === 'resetView' ) {

		r.view = null;
		touch( r );
		selectRecord( r );
		renderClashes();

	}

} );
$( 'details' ).addEventListener( 'input', ( e ) => {

	if ( e.target.id === 'inComment' && state.selected ) {

		state.selected.comment = e.target.value;
		touch( state.selected );

	}

} );
$( 'details' ).addEventListener( 'change', ( e ) => {

	if ( e.target.id === 'inComment' ) renderClashes();

} );

document.addEventListener( 'keydown', ( e ) => {

	if ( ( e.ctrlKey || e.metaKey ) && e.code === 'KeyS' ) {

		e.preventDefault();
		saveProject();
		return;

	}

	if ( e.key === 'Escape' ) {

		if ( ! $( 'help' ).classList.contains( 'hidden' ) ) $( 'help' ).classList.add( 'hidden' );
		else if ( /INPUT|TEXTAREA|SELECT/.test( document.activeElement?.tagName ) ) document.activeElement.blur();
		else deselect();
		return;

	}

	if ( e.ctrlKey || e.metaKey || e.altKey || /INPUT|TEXTAREA|SELECT/.test( e.target.tagName ) ) return;
	const r = state.selected;
	const st = STATUSES.find( ( s ) => s.key === e.key );
	if ( e.key === 'ArrowDown' || e.key === 'ArrowRight' ) step( 1 );
	else if ( e.key === 'ArrowUp' || e.key === 'ArrowLeft' ) step( - 1 );
	else if ( st && r ) setStatus( r, st.id );
	else if ( e.code === 'Space' && r ) {

		// «Исправлено» и дальше: следующее определяется до смены статуса,
		// потому что отмеченная запись может исчезнуть из списка по фильтру
		const i = state.visible.indexOf( r );
		const next = state.visible[ i + 1 ];
		setStatus( r, 'fixed' );
		if ( next ) selectRecord( next );

	} else if ( e.code === 'KeyD' ) setDisplay( DISPLAY_MODES[ ( DISPLAY_MODES.indexOf( state.settings.display ) + 1 ) % DISPLAY_MODES.length ] );
	else if ( e.code === 'KeyV' && r ) saveView();
	else if ( e.code === 'KeyF' ) {

		if ( r ) selectRecord( r ); else viewer.frameAll();

	} else return;
	e.preventDefault();

} );

window.addEventListener( 'beforeunload', ( e ) => {

	if ( state.dirty && state.records.length ) e.preventDefault();

} );

syncControls();
renderModels();
renderClashes();

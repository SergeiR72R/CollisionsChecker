// Сквозная проверка собранного файла в Chromium: загрузка, обрезка, поиск, статусы,
// виды, группировка, сохранение проекта, отчёты, открытие проекта с новой моделью лесов.
// Запуск: npm run build && npm run test-models && node tests/e2e.mjs [папка для снимков]
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { SITE_ORIGIN, EXPECTED_CLASHES } from '../tools/make-test-models.mjs';

const require = createRequire( import.meta.url );
const { chromium } = require( 'playwright' );
const root = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const shots = process.argv[ 2 ];
const tmp = mkdtempSync( join( tmpdir(), 'cc-e2e-' ) );
const data = ( n ) => join( root, 'test-data', n );
const url = process.env.CC_TEST_URL || pathToFileURL( join( root, 'dist/CollisionsChecker.html' ) ).href;

const browser = await chromium.launch( { executablePath: process.env.CHROMIUM_PATH, args: [ '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader' ] } );
const errors = [];

async function newPage() {

	const page = await browser.newPage( { viewport: { width: 1600, height: 950 }, deviceScaleFactor: shots ? 2 : 1, acceptDownloads: true } );
	page.on( 'pageerror', ( e ) => errors.push( e.message ) );
	page.on( 'dialog', ( d ) => {

		// подтверждения принимаем, предупреждения считаем ошибкой
		if ( d.type() === 'confirm' ) d.accept();
		else if ( d.type() === 'beforeunload' ) d.accept();
		else {

			errors.push( 'dialog: ' + d.message() );
			d.dismiss();

		}

	} );
	await page.goto( url );
	// В автотесте нет окна выбора файла — проект сохраняется как загрузка.
	await page.evaluate( () => {

		delete window.showSaveFilePicker;

	} );
	return page;

}

const shot = async ( page, name ) => shots && page.screenshot( { path: join( shots, name ) } );
const save = async ( page, trigger, name ) => {

	const [ dl ] = await Promise.all( [ page.waitForEvent( 'download' ), trigger() ] );
	const path = join( tmp, name );
	await dl.saveAs( path );
	return path;

};
const count = ( page, sel ) => page.locator( sel ).count();
const app = ( page, fn ) => page.evaluate( fn );

// ---------- сеанс 1: первая проверка ----------
let page = await newPage();
await page.fill( '#inUser', 'Müller' );
await page.fill( '#inTitle', 'Gebäude 1, Achse A' );
await page.setInputFiles( '#inSite', data( 'site.fbx' ) );
await page.waitForFunction( () => window.__app.state.models.length === 1 );
await page.setInputFiles( '#inScaffold', data( 'scaffold.stl' ) );
await page.waitForFunction( () => window.__app.state.models.length === 2 );
const scaf = page.locator( '.model' ).nth( 1 );
for ( const [ k, v ] of [ [ 'x', SITE_ORIGIN[ 0 ] ], [ 'y', SITE_ORIGIN[ 1 ] ], [ 'z', SITE_ORIGIN[ 2 ] ] ] ) {

	await page.locator( '.model' ).nth( 1 ).locator( `input[data-k=${k}]` ).fill( String( v ) );
	await page.locator( '.model' ).nth( 1 ).locator( `input[data-k=${k}]` ).dispatchEvent( 'change' );

}

void scaf;

// Обрезка: границы лесов (27.65 × 1.5 × 8 м) плюс запас 5 м с каждой стороны.
const clip = await app( page, () => {

	const b = window.__app.viewer.clipBox;
	return b && [ b.max.x - b.min.x, b.max.y - b.min.y, b.max.z - b.min.z ];

} );
assert.ok( clip, 'обрезка должна включиться автоматически' );
assert.ok( Math.abs( clip[ 0 ] - 37.65 ) < 0.05 && Math.abs( clip[ 1 ] - 11.5 ) < 0.05 && Math.abs( clip[ 2 ] - 18 ) < 0.05, `clip ${clip}` );
await page.click( '#btnFrame' );
await shot( page, '1-models.png' );

await page.click( '#btnRun' );
await page.waitForFunction( () => window.__app.state.checked );
assert.equal( await count( page, '#clashList .item' ), EXPECTED_CLASHES );
assert.equal( await count( page, '#inTol' ), 0 ); // допуска больше нет
assert.match( await page.locator( '#runInfo' ).innerText(), /20 Kollisionen, 24 Berührungen ohne Durchdringung \(ausgeblendet\)/ );
// Касания можно показать — опорные пластины на основании.
await page.check( '#chkTouches' );
assert.equal( await count( page, '#clashList .item' ), EXPECTED_CLASHES + 24 );
await page.uncheck( '#chkTouches' );
assert.equal( await count( page, '#clashList .item' ), EXPECTED_CLASHES );
// Цвета моделей: из файла или выбранные вручную, отдельно для площадки и лесов.
const matOf = ( role ) => page.evaluate( ( role ) => {

	const v = window.__app.viewer;
	const e = [ ...v.models.values() ].find( ( x ) => x.model.role === role );
	const m = e.meshes[ 0 ].material;
	return m === v.materials[ role ] ? 'file' : m === v.materials[ `${role}Tint` ] ? '#' + m.color.getHexString() : 'other';

}, role );
assert.equal( await matOf( 'scaffold' ), 'file' );
assert.equal( await matOf( 'site' ), 'file' );
await page.locator( '.colorpick[data-role=scaffold] input' ).fill( '#336699' );
await page.locator( '.colorpick[data-role=site] input' ).fill( '#aabbcc' );
assert.equal( await matOf( 'scaffold' ), '#336699' );
assert.equal( await matOf( 'site' ), '#aabbcc' );
assert.ok( await page.locator( '.colorpick[data-role=site] .reset' ).isVisible() );
await page.locator( '.colorpick[data-role=site] .reset' ).click();
assert.equal( await matOf( 'site' ), 'file' );
// Логотип встроен в файл.
assert.ok( ( await page.locator( '#logo' ).getAttribute( 'src' ) ).startsWith( 'data:image/png;base64,' ) );

// Выбор, статусы и клавиши.
await page.locator( '#clashList .item' ).first().click();
await page.waitForTimeout( 200 );
assert.match( await page.locator( '#details' ).innerText(), /Nr\. 1[\s\S]*Rohrleitung R1[\s\S]*124 mm/ );
await shot( page, '2-dim.png' );
await page.keyboard.press( 'd' );
await shot( page, '3-pair.png' );
await page.keyboard.press( 'd' );
await page.keyboard.press( 'd' );
assert.equal( await app( page, () => window.__app.state.settings.display ), 'dim' );
await page.keyboard.press( '2' );
assert.equal( await app( page, () => window.__app.state.selected.status ), 'active' );
await page.fill( '#inComment', 'Riegel um 150 mm anheben' );
await page.locator( '#viewport' ).click( { position: { x: 30, y: 300 } } );
await page.keyboard.press( 'v' );
assert.ok( await app( page, () => !! window.__app.state.selected.view ) );
await page.keyboard.press( 'ArrowDown' );
assert.equal( await app( page, () => window.__app.state.selected.id ), 2 );
await page.keyboard.press( 'Space' );
assert.deepEqual( await app( page, () => [ window.__app.state.records[ 1 ].status, window.__app.state.selected.id ] ), [ 'fixed', 3 ] );
// анкер в стене отмечаем исправленным: в новой модели лесов он действительно убран
await page.locator( '#clashList .item', { hasText: 'Wand Achse A' } ).first().click();
await page.keyboard.press( '3' );
const anchorId = await app( page, () => window.__app.state.selected.id );

// Фильтр по статусу и группировка.
await page.locator( '#chips [data-status=new]' ).click();
assert.equal( await count( page, '#clashList .item' ), 3 );
await page.locator( '#chips [data-status=new]' ).click();
await page.selectOption( '#selGroup', 'site' );
assert.equal( await count( page, '#clashList .group' ), 3 );
await page.locator( '#clashList .group' ).first().click();
assert.ok( await count( page, '#clashList .item' ) < EXPECTED_CLASHES );
await page.locator( '#clashList .group' ).first().click();
await shot( page, '4-groups.png' );
await page.selectOption( '#selGroup', 'none' );
await page.fill( '#inSearch', 'riegel' );
assert.equal( await count( page, '#clashList .item' ), 1 );
await page.fill( '#inSearch', '' );

// Проект и отчёты.
const projectPath = await save( page, () => page.click( '#btnSave' ), 'project.clash.json' ); // латиница: в контейнере без локали Chromium теряет файлы с кириллицей в имени
const project = JSON.parse( readFileSync( projectPath, 'utf8' ) );
assert.equal( project.title, 'Gebäude 1, Achse A' );
assert.equal( project.records.length, EXPECTED_CLASHES );
assert.equal( project.records[ 0 ].comment, 'Riegel um 150 mm anheben' );
assert.equal( project.records[ 0 ].by, 'Müller' );
assert.ok( project.records[ 0 ].view );
assert.equal( project.models[ 1 ].placement.x, SITE_ORIGIN[ 0 ] );
assert.equal( project.settings.scaffoldColor, '#336699' );
assert.equal( project.settings.siteColor, '' );
await page.click( '#btnReport' );
await page.click( '#btnReportHtml' );
assert.equal( await page.inputValue( '#inRepTitle' ), 'Gebäude 1, Achse A' ); // введённое пользователем не заменяется
assert.equal( await page.inputValue( '#inRepScaffold' ), 'scaffold' ); // у STL нет дерева — имя файла
await page.click( '#btnRepCancel' );
const typed = await page.inputValue( '#inTitle' );
await page.fill( '#inTitle', '' );
await page.dispatchEvent( '#inTitle', 'input' );
await page.click( '#btnReport' );
await page.click( '#btnReportHtml' );
assert.equal( await page.inputValue( '#inRepTitle' ), 'Werk' ); // корень дерева объектов площадки
await page.fill( '#inRepTitle', typed );
await page.fill( '#inRepScaffold', 'Fassadengerüst Achse A' );
const reportPath = await save( page, () => page.click( '#btnRepGo' ), 'report.html' );
const report = readFileSync( reportPath, 'utf8' );
assert.equal( ( report.match( /<img src="data:image\/jpeg/g ) || [] ).length, EXPECTED_CLASHES );
assert.ok( report.includes( 'Riegel um 150 mm anheben' ) );
assert.ok( report.includes( 'Gerüst: Fassadengerüst Achse A' ) && report.includes( '<h1>Gebäude 1, Achse A</h1>' ) );
await page.click( '#btnReport' );
await page.click( '#btnReportCsv' );
assert.equal( await page.inputValue( '#inRepScaffold' ), 'Fassadengerüst Achse A' ); // запомнилось
const csv = readFileSync( await save( page, () => page.click( '#btnRepGo' ), 'report.csv' ), 'utf8' );
assert.equal( csv.trim().split( '\r\n' ).length, EXPECTED_CLASHES + 1 );
if ( shots ) {

	const rp = await browser.newPage( { viewport: { width: 1100, height: 900 } } );
	await rp.goto( pathToFileURL( reportPath ).href );
	await rp.screenshot( { path: join( shots, '5-report.png' ) } );
	await rp.close();

}

await page.close();

// ---------- сеанс 2: коллега открывает проект с исправленной моделью лесов ----------
page = await newPage();
await page.setInputFiles( '#inProject', [ projectPath, data( 'site.fbx' ) ] );
await page.waitForFunction( () => window.__app.state.pending && window.__app.state.models.length === 1 );
assert.match( await page.locator( '#pending' ).innerText(), /scaffold\.stl/ );
assert.equal( await count( page, '#clashList .item' ), EXPECTED_CLASHES ); // записи видны ещё до загрузки лесов
await shot( page, '6-pending.png' );
const partialPath = await save( page, () => page.click( '#btnSave' ), 'partial.clash.json' );
assert.deepEqual( JSON.parse( readFileSync( partialPath, 'utf8' ) ).models, project.models );
await page.setInputFiles( '#inPending', data( 'scaffold_v2.stl' ) ); // другое имя — программа спросит подтверждение
await page.waitForFunction( () => window.__app.state.checked );
const st = await app( page, () => {

	const s = window.__app.state;
	const by = ( id ) => s.records.find( ( r ) => r.id === id );
	return {
		title: s.title, gone: s.records.filter( ( r ) => r.status === 'gone' ).length, fresh: s.records.filter( ( r ) => r.isNew ).map( ( r ) => r.id ),
		first: [ by( 1 ).status, by( 1 ).comment, !! by( 1 ).view, !! by( 1 ).live ], second: by( 2 ).status, total: s.records.length,
	};

} );
assert.deepEqual( st, { title: 'Gebäude 1, Achse A', gone: 2, fresh: [ 21 ], first: [ 'active', 'Riegel um 150 mm anheben', true, true ], second: 'fixed', total: 21 } );
assert.equal( await app( page, () => window.__app.state.records.find( ( r ) => r.status === 'gone' && r.prevStatus === 'fixed' )?.id ), anchorId );
assert.match( await page.locator( '#runInfo' ).innerText(), /neu 1, entfallen 2/ );
// №2 отмечено исправленным, но в новой модели осталось — должно быть видно.
assert.equal( await count( page, '#clashList .item[data-id="2"] .tag' ), 1 );
// Сохранённый вид восстанавливается.
await page.locator( '#clashList .item[data-id="1"]' ).click();
await page.waitForTimeout( 200 );
const camOk = await app( page, () => {

	const s = window.__app.state, v = window.__app.viewer.getView(), r = s.selected;
	return v.position.every( ( c, k ) => Math.abs( c + s.sceneOrigin[ k ] - r.view.position[ k ] ) < 1e-3 );

} );
assert.ok( camOk, 'камера должна встать в сохранённый вид' );
await page.locator( '#chips [data-status=gone]' ).click(); // скрыть
await page.locator( '#chips [data-status=gone]' ).click(); // показать
await page.locator( '#clashList .item.st-gone' ).first().click();
await page.waitForTimeout( 200 );
await shot( page, '7-recheck.png' );

// Щелчок по обрезанной области не выбирает скрытую геометрию.
await page.keyboard.press( 'Escape' );
await page.click( '#btnFrame' );
const vp = await page.locator( '#viewport canvas' ).boundingBox();
await page.mouse.click( vp.x + vp.width / 2, vp.y + vp.height / 2 );
console.log( 'Строка состояния:', await page.locator( '#statusbar' ).innerText() );

await page.close();

// ---------- сеанс 3: сохранение без моделей и автоматическая перепроверка ----------
page = await newPage();
await page.setInputFiles( '#inProject', projectPath );
await page.waitForFunction( () => window.__app.state.pending?.length === 2 );
const pendingPath = await save( page, () => page.click( '#btnSave' ), 'pending.clash.json' );
assert.deepEqual( JSON.parse( readFileSync( pendingPath, 'utf8' ) ).models, project.models );
await page.setInputFiles( '#inProject', [ pendingPath, data( 'site.fbx' ), data( 'scaffold_v2.stl' ) ] );
await page.waitForFunction( () => window.__app.state.checked );
assert.equal( await app( page, () => window.__app.state.dirty ), true );
assert.equal( await app( page, () => window.__app.state.records.filter( r => r.status === 'gone' ).length ), 2 );
await page.locator( '#secModels summary' ).first().click();
await page.locator( '.model [data-k=visible]' ).first().uncheck();
assert.ok( await page.isDisabled( '#btnRun' ) );
await page.locator( '.model [data-k=visible]' ).first().check();
assert.ok( await page.isEnabled( '#btnRun' ) );
assert.deepEqual( errors, [] );
await browser.close();
console.log( 'OK' );

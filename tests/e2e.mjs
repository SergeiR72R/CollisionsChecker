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
const url = pathToFileURL( join( root, 'dist/CollisionsChecker.html' ) ).href;

const browser = await chromium.launch( { args: [ '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader' ] } );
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
await page.fill( '#inUser', 'Иванов' );
await page.fill( '#inTitle', 'Корпус 1, ось А' );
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

// Выбор, статусы и клавиши.
await page.locator( '#clashList .item' ).first().click();
await page.waitForTimeout( 200 );
assert.match( await page.locator( '#details' ).innerText(), /№1[\s\S]*Трубопровод Т1[\s\S]*124 мм/ );
await shot( page, '2-dim.png' );
await page.keyboard.press( 'd' );
await shot( page, '3-pair.png' );
await page.keyboard.press( 'd' );
await page.keyboard.press( 'd' );
assert.equal( await app( page, () => window.__app.state.settings.display ), 'dim' );
await page.keyboard.press( '2' );
assert.equal( await app( page, () => window.__app.state.selected.status ), 'active' );
await page.fill( '#inComment', 'Поднять ригель на 150 мм' );
await page.locator( '#viewport' ).click( { position: { x: 30, y: 300 } } );
await page.keyboard.press( 'v' );
assert.ok( await app( page, () => !! window.__app.state.selected.view ) );
await page.keyboard.press( 'ArrowDown' );
assert.equal( await app( page, () => window.__app.state.selected.id ), 2 );
await page.keyboard.press( 'Space' );
assert.deepEqual( await app( page, () => [ window.__app.state.records[ 1 ].status, window.__app.state.selected.id ] ), [ 'fixed', 3 ] );
// анкер в стене отмечаем исправленным: в новой модели лесов он действительно убран
await page.locator( '#clashList .item', { hasText: 'Стена по оси А' } ).first().click();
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
await page.fill( '#inSearch', 'ригель' );
assert.equal( await count( page, '#clashList .item' ), 1 );
await page.fill( '#inSearch', '' );

// Проект и отчёты.
const projectPath = await save( page, () => page.click( '#btnSave' ), 'project.clash.json' ); // латиница: в контейнере без локали Chromium теряет файлы с кириллицей в имени
const project = JSON.parse( readFileSync( projectPath, 'utf8' ) );
assert.equal( project.title, 'Корпус 1, ось А' );
assert.equal( project.records.length, EXPECTED_CLASHES );
assert.equal( project.records[ 0 ].comment, 'Поднять ригель на 150 мм' );
assert.equal( project.records[ 0 ].by, 'Иванов' );
assert.ok( project.records[ 0 ].view );
assert.equal( project.models[ 1 ].placement.x, SITE_ORIGIN[ 0 ] );
await page.click( '#btnReport' );
const reportPath = await save( page, () => page.click( '#btnReportHtml' ), 'report.html' );
const report = readFileSync( reportPath, 'utf8' );
assert.equal( ( report.match( /<img src="data:image\/jpeg/g ) || [] ).length, EXPECTED_CLASHES );
assert.ok( report.includes( 'Поднять ригель на 150 мм' ) );
await page.click( '#btnReport' );
const csv = readFileSync( await save( page, () => page.click( '#btnReportCsv' ), 'report.csv' ), 'utf8' );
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
assert.deepEqual( st, { title: 'Корпус 1, ось А', gone: 2, fresh: [ 21 ], first: [ 'active', 'Поднять ригель на 150 мм', true, true ], second: 'fixed', total: 21 } );
assert.equal( await app( page, () => window.__app.state.records.find( ( r ) => r.status === 'gone' && r.prevStatus === 'fixed' )?.id ), anchorId );
assert.match( await page.locator( '#runInfo' ).innerText(), /новых 1, устранено 2/ );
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

assert.deepEqual( errors, [] );
await browser.close();
console.log( 'OK' );

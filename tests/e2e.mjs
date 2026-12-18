// Сквозная проверка собранного файла в Chromium: загрузка, совмещение, поиск, выбор.
// Запуск: npm run build && npm run test-models && node tests/e2e.mjs [папка для снимков]
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { SITE_ORIGIN, EXPECTED_CLASHES } from '../tools/make-test-models.mjs';

const require = createRequire( import.meta.url );
const { chromium } = require( 'playwright' );
const root = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const shots = process.argv[ 2 ];

const browser = await chromium.launch( { args: [ '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader' ] } );
const page = await browser.newPage( { viewport: { width: 1500, height: 900 }, deviceScaleFactor: shots ? 2 : 1 } );
const errors = [];
page.on( 'pageerror', ( e ) => errors.push( e.message ) );
page.on( 'dialog', ( d ) => {

	errors.push( 'dialog: ' + d.message() );
	d.dismiss();

} );
await page.goto( pathToFileURL( join( root, 'dist/CollisionsChecker.html' ) ).href );
await page.setInputFiles( '#inSite', join( root, 'test-data/site.fbx' ) );
await page.waitForFunction( () => window.__app.state.models.length === 1 );
await page.setInputFiles( '#inScaffold', join( root, 'test-data/scaffold.stl' ) );
await page.waitForFunction( () => window.__app.state.models.length === 2 );

const scaf = page.locator( '.model' ).nth( 1 );
for ( const [ k, v ] of [ [ 'x', SITE_ORIGIN[ 0 ] ], [ 'y', SITE_ORIGIN[ 1 ] ], [ 'z', SITE_ORIGIN[ 2 ] ] ] ) {

	await scaf.locator( `input[data-k=${k}]` ).fill( String( v ) );
	await scaf.locator( `input[data-k=${k}]` ).dispatchEvent( 'change' );

}

await page.click( '#btnFrame' );
if ( shots ) await page.screenshot( { path: join( shots, '1-models.png' ) } );
await page.click( '#btnRun' );
await page.waitForFunction( () => window.__app.state.clashes.length > 0 );
const count = await page.locator( '#clashList .item' ).count();
console.log( 'Столкновений в списке:', count );
if ( count !== EXPECTED_CLASHES ) throw new Error( `Ожидалось ${EXPECTED_CLASHES}, получено ${count}` );

// Выбор столкновения: подсветка пары и камера на точке.
await page.locator( '#clashList .item' ).first().click();
await page.waitForTimeout( 300 );
const details = await page.locator( '#details' ).innerText();
console.log( details.replace( /\n+/g, ' | ' ) );
if ( ! /Трубопровод Т1/.test( details ) || ! /124 мм/.test( details ) ) throw new Error( 'Первым должен быть ригель в трубе (124 мм)' );
if ( shots ) await page.screenshot( { path: join( shots, '2-clash.png' ) } );
const lotok = page.locator( '#clashList .item', { hasText: 'Лоток' } ).first();
await lotok.click();
await page.waitForTimeout( 300 );
if ( shots ) await page.screenshot( { path: join( shots, '3-clash-tray.png' ) } );

// Щелчок по объекту в 3D показывает имя.
const box = await page.locator( '#viewport canvas' ).boundingBox();
await page.mouse.click( box.x + box.width / 2, box.y + box.height / 2 );
console.log( 'Строка состояния:', await page.locator( '#statusbar' ).innerText() );

// Допуск 80 мм оставляет только трубу и анкеры.
await page.fill( '#inTol', '80' );
const deep = await page.locator( '#clashList .item' ).count();
console.log( 'При допуске 80 мм:', deep );
if ( deep !== 10 ) throw new Error( `При допуске 80 мм ожидалось 10, получено ${deep}` );

if ( errors.length ) throw new Error( 'Ошибки страницы: ' + errors.join( '; ' ) );
await browser.close();
console.log( 'OK' );

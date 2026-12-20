// Проверка ядра без браузера: разбор FBX и STL, совмещение координат, поиск столкновений.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Box3 } from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { makeSite, makeScaffold, SITE_ORIGIN, EXPECTED_CLASHES } from '../tools/make-test-models.mjs';
import { parseFbxBinary, isBinaryFbx } from '../src/loaders/fbxBinary.js';
import { parseStl } from '../src/loaders/stl.js';
import { createSceneModel, updateMatrix, worldAnchor, objectBox } from '../src/core/sceneModel.js';
import { findClashes } from '../src/core/clash.js';

const siteBlob = new Blob( [ makeSite() ] );
const scaffoldBlob = new Blob( [ makeScaffold() ] );

async function loadAll( { chunkVertices } = {} ) {

	const site = createSceneModel( await parseFbxBinary( siteBlob, { maxChunkVertices: chunkVertices } ), { name: 'site.fbx', role: 'site' } );
	const scaf = createSceneModel( await parseStl( scaffoldBlob, { maxChunkVertices: chunkVertices } ), { name: 'scaffold.stl', role: 'scaffold' } );
	Object.assign( scaf.placement, { x: SITE_ORIGIN[ 0 ], y: SITE_ORIGIN[ 1 ], z: SITE_ORIGIN[ 2 ] } );
	const origin = worldAnchor( site );
	updateMatrix( site, origin );
	updateMatrix( scaf, origin );
	return { site, scaf, origin };

}

const byName = ( model, name ) => model.objects.names.findIndex( ( n ) => n.endsWith( name ) );

test( 'FBX: структура, единицы, иерархия и экземпляры', async () => {

	assert.equal( await isBinaryFbx( siteBlob ), true );
	const { site, origin } = await loadAll();
	assert.equal( site.placement.unit, 'm' );
	assert.equal( site.objects.count, 7 );
	assert.ok( site.objects.names.includes( 'Werk / Gebäude 1 / Wand Achse A' ) );
	// Труба после поворота лежит вдоль X от 5 до 25 м относительно начала площадки.
	const pipe = objectBox( site, byName( site, 'Rohrleitung R1' ), new Box3() );
	const abs = ( v, k ) => v + origin[ k ];
	assert.ok( Math.abs( abs( pipe.min.x, 0 ) - ( SITE_ORIGIN[ 0 ] + 5 ) ) < 1e-3, `pipe min x ${abs( pipe.min.x, 0 )}` );
	assert.ok( Math.abs( abs( pipe.max.x, 0 ) - ( SITE_ORIGIN[ 0 ] + 25 ) ) < 1e-3 );
	assert.ok( Math.abs( abs( ( pipe.min.z + pipe.max.z ) / 2, 2 ) - ( SITE_ORIGIN[ 2 ] + 3 ) ) < 1e-3 );
	// Вторая колонна — экземпляр той же геометрии со своим смещением.
	const k2 = objectBox( site, byName( site, 'Stütze S2' ), new Box3() );
	assert.ok( Math.abs( abs( k2.min.x, 0 ) - ( SITE_ORIGIN[ 0 ] + 19.8 ) ) < 1e-3 );

} );

test( 'FBX: совпадает с эталонным загрузчиком three.js по числу треугольников', async () => {

	const parsed = await parseFbxBinary( siteBlob );
	const root = new FBXLoader().parse( await siteBlob.arrayBuffer(), '' );
	let ref = 0;
	root.traverse( ( o ) => {

		if ( o.isMesh ) ref += ( o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count ) / 3;

	} );
	const ours = parsed.chunks.reduce( ( s, c ) => s + c.index.length / 3, 0 );
	assert.equal( ours, ref );

} );

test( 'STL: разбиение на элементы', async () => {

	const parsed = await parseStl( scaffoldBlob );
	// 12 × (2 пластины + 2 стойки + 2 ригеля) + 11 настилов + 2 анкера
	assert.equal( parsed.objects.count, 12 * 6 + 11 + 2 );

} );

for ( const chunkVertices of [ undefined, 200 ] ) {

	test( `Поиск столкновений (куски по ${chunkVertices ?? 'умолчанию'} вершин)`, async () => {

		const { site, scaf } = await loadAll( { chunkVertices } );
		const all = await findClashes( [ site ], [ scaf ] );
		const real = all.filter( ( c ) => c.depth >= 0.001 );
		const count = ( name ) => real.filter( ( c ) => site.objects.names[ c.siteObject ].endsWith( name ) ).length;
		assert.equal( count( 'Rohrleitung R1' ), 8 );
		assert.equal( count( 'Wand Achse A' ), 2 );
		assert.equal( count( 'Kabeltrasse K1' ), 10 );
		assert.equal( real.length, EXPECTED_CLASHES );
		// Опорные пластины только касаются отмостки.
		const touches = all.filter( ( c ) => site.objects.names[ c.siteObject ].endsWith( 'Außenfläche' ) );
		assert.equal( touches.length, 24 );
		for ( const c of touches ) {

			assert.ok( objectBox( scaf, c.scaffoldObject ).expandByScalar( 1e-6 ).containsPoint( c.point ) );

		}
		assert.ok( touches.every( ( c ) => c.depth < 1e-4 ) );
		// Глубина — наименьший сдвиг, разводящий пару.
		const depthOf = ( name ) => real.filter( ( c ) => site.objects.names[ c.siteObject ].endsWith( name ) ).map( ( c ) => Math.round( c.depth * 1000 ) );
		assert.deepEqual( [ ...new Set( depthOf( 'Wand Achse A' ) ) ], [ 100 ] ); // анкер зашёл в стену на 100 мм
		assert.deepEqual( [ ...new Set( depthOf( 'Rohrleitung R1' ) ) ], [ 124 ] ); // ригель поднять на 124 мм
		assert.deepEqual( [ ...new Set( depthOf( 'Kabeltrasse K1' ) ) ], [ 74 ] ); // стойку отодвинуть на 74 мм

	} );

}

// ---------- записи, повторная проверка, проект, отчёт ----------

import { mergeCheck, createRecords, serializeRecord } from '../src/core/records.js';
import { buildProject, parseProject } from '../src/core/project.js';
import { buildCsv, buildHtmlReport } from '../src/core/report.js';
import { mainGroupBox, modelBox } from '../src/core/sceneModel.js';

async function loadScaffold( blob, origin ) {

	const scaf = createSceneModel( await parseStl( blob ), { name: 'scaffold.stl', role: 'scaffold' } );
	Object.assign( scaf.placement, { x: SITE_ORIGIN[ 0 ], y: SITE_ORIGIN[ 1 ], z: SITE_ORIGIN[ 2 ] } );
	updateMatrix( scaf, origin );
	return scaf;

}

test( 'Повторная проверка сохраняет статусы, находит устранённые и новые', async () => {

	const { site, scaf, origin } = await loadAll();
	const records = [];
	const first = await findClashes( [ site ], [ scaf ] );
	mergeCheck( records, first, { sceneOrigin: origin, now: 't1' } );
	let { nextNumber, created } = createRecords( records, first, { sceneOrigin: origin, now: 't1', nextNumber: 1 } );
	assert.equal( created, 20 );
	assert.deepEqual( records.map( ( r ) => r.id ), [ ...Array( 20 ).keys() ].map( ( k ) => k + 1 ) );
	const anchor = records.find( ( r ) => r.siteName.endsWith( 'Wand Achse A' ) );
	const pipe = records.find( ( r ) => r.siteName.endsWith( 'Rohrleitung R1' ) );
	anchor.status = 'fixed';
	pipe.status = 'ok';
	pipe.comment = 'согласовано';

	// Проект сохраняется и читается обратно без потерь.
	const state = { title: 'Тест', user: 'И', settings: { tolerance: 3 }, models: [ site, scaf ], nextNumber, lastCheck: 't1', records };
	const project = parseProject( JSON.stringify( buildProject( state ) ) );
	assert.equal( project.records.length, 20 );
	assert.equal( project.models[ 1 ].placement.x, SITE_ORIGIN[ 0 ] );
	assert.deepEqual( project.records.find( ( r ) => r.id === pipe.id ).comment, 'согласовано' );
	assert.throws( () => parseProject( '{"app":"other"}' ), /kein Projekt/ );
	assert.ok( ! ( 'live' in serializeRecord( pipe ) ) );

	// Вторая проверка — на записях из проекта и исправленной модели лесов.
	const restored = project.records;
	const scaf2 = await loadScaffold( new Blob( [ makeScaffold( 1, { fixed: true } ) ] ), origin );
	const second = await findClashes( [ site ], [ scaf2 ] );
	const summary = mergeCheck( restored, second, { sceneOrigin: origin, now: 't2' } );
	const made = createRecords( restored, second, { sceneOrigin: origin, now: 't2', nextNumber: project.nextNumber, markNew: true } );
	assert.equal( summary.matched, 18 + 24 - 24 ); // 18 прежних столкновений найдены снова
	assert.equal( summary.gone, 2 );
	assert.equal( made.created, 1 );
	const gone = restored.filter( ( r ) => r.status === 'gone' );
	assert.ok( gone.every( ( r ) => r.siteName.endsWith( 'Wand Achse A' ) && r.live === null ) );
	assert.equal( gone.find( ( r ) => r.id === anchor.id ).prevStatus, 'fixed' );
	const pipe2 = restored.find( ( r ) => r.id === pipe.id );
	assert.equal( pipe2.status, 'ok' );
	assert.ok( pipe2.live );
	const fresh = restored.find( ( r ) => r.isNew );
	assert.equal( fresh.id, 21 );
	assert.ok( fresh.siteName.endsWith( 'Kabeltrasse K1' ) );

	// Третья проверка — снова на старой модели: устранённые возвращаются.
	const third = await findClashes( [ site ], [ scaf ] );
	const s3 = mergeCheck( restored, third, { sceneOrigin: origin, now: 't3' } );
	assert.equal( s3.reopened, 2 );
	assert.equal( restored.find( ( r ) => r.id === anchor.id ).status, 'new' ); // «исправлено» не подтвердилось
	assert.equal( restored.find( ( r ) => r.id === 21 ).status, 'gone' );

} );

test( 'Отчёты: CSV экранирует формулы, HTML экранирует имена', () => {

	const rec = { id: 1, status: 'new', depth: 0.124, siteName: '=HYPERLINK("x")', scaffoldName: '<b>A</b>', point: [ 1.5, 2, 3 ], comment: 'a;"b"', by: '', updated: '', siteModel: 's', scaffoldModel: 'a' };
	const csv = buildCsv( [ rec ] );
	assert.ok( csv.includes( `"'=HYPERLINK(""x"")"` ) );
	assert.ok( csv.includes( '"a;""b"""' ) );
	const html = buildHtmlReport( { title: 'T<', user: '', models: [], rows: [ { rec, image: null } ], total: 1 } ).join( '' );
	assert.ok( html.includes( '&lt;b&gt;A&lt;/b&gt;' ) && ! html.includes( '<b>A</b>' ) );

} );

test( 'Границы основной группы лесов не растягиваются удалённым объектом', async () => {

	const { scaf } = await loadAll();
	const g = mainGroupBox( scaf );
	assert.equal( g.outliers, 0 );
	// Добавляем «мусор» в 300 м от лесов.
	const stl = makeScaffold();
	const extra = new Uint8Array( stl.length + 50 );
	extra.set( stl );
	const dv = new DataView( extra.buffer );
	dv.setUint32( 80, dv.getUint32( 80, true ) + 1, true );
	const o = stl.length + 12;
	[ [ 0, 300000, 0 ], [ 100, 300000, 0 ], [ 0, 300100, 0 ] ].forEach( ( p, j ) => p.forEach( ( c, k ) => dv.setFloat32( o + ( j * 3 + k ) * 4, c, true ) ) );
	const dirty = createSceneModel( await parseStl( new Blob( [ extra ] ) ), { name: 'd.stl', role: 'scaffold' } );
	updateMatrix( dirty, [ 0, 0, 0 ] );
	const g2 = mainGroupBox( dirty );
	assert.equal( g2.outliers, 1 );
	assert.ok( g2.distance > 250 );
	assert.ok( modelBox( dirty ).max.y > 299 );
	assert.ok( g2.main.max.y < 5 );

} );

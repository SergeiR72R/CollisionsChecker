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
	assert.ok( site.objects.names.includes( 'Площадка / Корпус 1 / Стена по оси А' ) );
	// Труба после поворота лежит вдоль X от 5 до 25 м относительно начала площадки.
	const pipe = objectBox( site, byName( site, 'Трубопровод Т1' ), new Box3() );
	const abs = ( v, k ) => v + origin[ k ];
	assert.ok( Math.abs( abs( pipe.min.x, 0 ) - ( SITE_ORIGIN[ 0 ] + 5 ) ) < 1e-3, `pipe min x ${abs( pipe.min.x, 0 )}` );
	assert.ok( Math.abs( abs( pipe.max.x, 0 ) - ( SITE_ORIGIN[ 0 ] + 25 ) ) < 1e-3 );
	assert.ok( Math.abs( abs( ( pipe.min.z + pipe.max.z ) / 2, 2 ) - ( SITE_ORIGIN[ 2 ] + 3 ) ) < 1e-3 );
	// Вторая колонна — экземпляр той же геометрии со своим смещением.
	const k2 = objectBox( site, byName( site, 'Колонна К2' ), new Box3() );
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
		assert.equal( count( 'Трубопровод Т1' ), 8 );
		assert.equal( count( 'Стена по оси А' ), 2 );
		assert.equal( count( 'Лоток кабельный Л1' ), 10 );
		assert.equal( real.length, EXPECTED_CLASHES );
		// Опорные пластины только касаются отмостки.
		const touches = all.filter( ( c ) => site.objects.names[ c.siteObject ].endsWith( 'Отмостка' ) );
		assert.equal( touches.length, 24 );
		assert.ok( touches.every( ( c ) => c.depth < 1e-4 ) );
		// Глубина — наименьший сдвиг, разводящий пару.
		const depthOf = ( name ) => real.filter( ( c ) => site.objects.names[ c.siteObject ].endsWith( name ) ).map( ( c ) => Math.round( c.depth * 1000 ) );
		assert.deepEqual( [ ...new Set( depthOf( 'Стена по оси А' ) ) ], [ 100 ] ); // анкер зашёл в стену на 100 мм
		assert.deepEqual( [ ...new Set( depthOf( 'Трубопровод Т1' ) ) ], [ 124 ] ); // ригель поднять на 124 мм
		assert.deepEqual( [ ...new Set( depthOf( 'Лоток кабельный Л1' ) ) ], [ 74 ] ); // стойку отодвинуть на 74 мм

	} );

}

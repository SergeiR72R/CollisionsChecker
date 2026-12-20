import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BoxGeometry, Vector3 } from 'three';
import { ModelBuilder } from '../src/core/modelBuilder.js';
import { createSceneModel, objectBox, updateMatrix } from '../src/core/sceneModel.js';
import { findClashes } from '../src/core/clash.js';
import { createRecords, mergeCheck, isTouch } from '../src/core/records.js';
import { buildProject, parseProject } from '../src/core/project.js';
import { buildHtmlReport, buildCsv } from '../src/core/report.js';
import { makeSite } from '../tools/make-test-models.mjs';
import { parseFbxBinary } from '../src/loaders/fbxBinary.js';

const opts = { sceneOrigin: [ 0, 0, 0 ], now: '2026-01-01', nextNumber: 1 };

function cubes( role, xs, name = role ) {

	const builder = new ModelBuilder();
	for ( const x of xs ) {

		const g = new BoxGeometry().translate( x, 0, 0 );
		builder.addObject( 'cube', [ 1, 1, 1 ], g.attributes.position.array, g.index.array );

	}

	const model = createSceneModel( { ...builder.finish(), metersPerUnit: 1 }, { name, role } );
	updateMatrix( model, opts.sceneOrigin );
	return model;

}

const site = cubes( 'site', [ 0, 100 ] );
const check = ( ...xs ) => findClashes( [ site ], [ cubes( 'scaffold', xs ) ] );

test( 'Совпадающие грани вдали от начала координат: границы и точка внутри пересечения', async () => {

	for ( const x of [ 100.5, 101 ] ) {

		const [ c ] = await check( x );
		const expected = objectBox( site, 1 ).intersect( objectBox( c.scaffold, 0 ) );
		assert.ok( expected.equals( c.box ) );
		assert.ok( expected.getCenter( new Vector3() ).equals( c.point ) );

	}

} );

test( 'Проникновение 0,25 мм сохраняется в проекте и обоих отчётах', async () => {

	const records = [];
	const [ c ] = await check( 100.99975 );
	createRecords( records, [ c ], opts );
	const project = buildProject( { models: [ site, c.scaffold ], records } );
	const [ rec ] = parseProject( JSON.stringify( project ) ).records;
	assert.equal( rec.depth, c.depth );
	assert.equal( isTouch( rec.depth ), false );
	assert.match( buildCsv( [ rec ] ), /;0,25;/ );
	assert.match( buildHtmlReport( { rows: [ { rec } ], models: [], total: 1 } ).join( '' ), /0,25 mm/ );

} );

test( 'Перестановка и сдвиг соседних элементов не меняют принадлежность комментариев', async () => {

	const records = [];
	createRecords( records, await check( 100.5, 100.52 ), opts );
	records[ 0 ].comment = 'left';
	const second = ( await check( 100.501, 100.519 ) ).reverse();
	mergeCheck( records, second, opts );
	assert.equal( second[ 1 ].record?.comment, 'left' );
	assert.equal( second[ 0 ].record?.comment, '' );

} );

test( 'Граница допуска на отрицательных координатах и неоднозначное соответствие', async () => {

	const records = [];
	createRecords( records, await check( -0.07 ), opts );
	assert.equal( mergeCheck( records, await check( -0.04 ), opts ).matched, 1 );
	assert.equal( mergeCheck( records, await check( -0.009 ), opts ).matched, 0 );

	const adjacent = [];
	createRecords( adjacent, await check( 100.5, 100.52 ), opts );
	adjacent[ 0 ].status = 'ok';
	const middle = await check( 100.51 );
	assert.equal( mergeCheck( adjacent, middle, opts ).matched, 0 );
	createRecords( adjacent, middle, { ...opts, nextNumber: 3 } );
	assert.equal( middle[ 0 ].record.status, 'new' );

} );

test( 'При частичной проверке сохраняются статусы скрытой модели', async () => {

	const other = cubes( 'site', [ 100 ], 'other' );
	const scaf = cubes( 'scaffold', [ 100.5 ] );
	const records = [];
	createRecords( records, await findClashes( [ site, other ], [ scaf ] ), opts );
	const hidden = records.find( r => r.siteModel === 'other' );
	hidden.status = 'active';
	other.visible = false;
	const summary = mergeCheck( records, [], { ...opts, models: [ site, other, scaf ] } );
	assert.equal( hidden.status, 'active' );
	assert.equal( hidden.live, null );
	assert.equal( summary.gone, 1 );

} );

test( 'FBX: U-образная грань не перекрывает вырез', async () => {

	const points = [ [ 0, 0 ], [ 3, 0 ], [ 3, 3 ], [ 2, 3 ], [ 2, 1 ], [ 1, 1 ], [ 1, 3 ], [ 0, 3 ] ];
	for ( const sign of [ 1, -1 ] ) {

		const indices = points.map( ( _, i ) => i );
		const mesh = { v: points.flatMap( ( [ x, y ] ) => [ 0, x, y ] ), quads: [ sign > 0 ? indices : indices.reverse() ] };
		const parsed = await parseFbxBinary( new Blob( [ makeSite( 1, mesh ) ] ) );
		const { index, positions } = parsed.chunks[ 0 ];
		let area = 0;
		for ( let i = 0; i < parsed.objects.iCount[ 0 ]; i += 3 ) {

			const [ a, b, c ] = Array.from( index.slice( i, i + 3 ), j => new Vector3().fromArray( positions, j * 3 ) );
			const dx = b.sub( a ).cross( c.sub( a ) ).x;
			assert.ok( dx * sign > 0 );
			area += Math.abs( dx ) / 2;

		}
		assert.equal( area, 7 );

	}

} );

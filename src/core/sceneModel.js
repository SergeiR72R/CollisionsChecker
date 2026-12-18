// Модель в сцене: куски геометрии, объекты, единицы и размещение.
//
// Мировые координаты (метры, как в исходной модели):
//   W = Ins + Rz(rot) · Swap · S(metersPerUnit) · (p + localOrigin)
// В сцене всё рисуется относительно sceneOrigin (W − sceneOrigin), чтобы
// видеокарта и float32 не теряли точность на больших координатах.

import { BufferGeometry, BufferAttribute, Matrix4, Box3, Vector3 } from 'three';
import { MeshBVH } from 'three-mesh-bvh';

export const UNITS = [
	{ id: 'mm', label: 'мм', m: 0.001 },
	{ id: 'cm', label: 'см', m: 0.01 },
	{ id: 'm', label: 'м', m: 1 },
	{ id: 'in', label: 'дюйм', m: 0.0254 },
	{ id: 'ft', label: 'фут', m: 0.3048 },
];

let nextId = 1;

export function createSceneModel( parsed, { name, role, fileSize } ) {

	const chunks = parsed.chunks.map( ( c ) => {

		const geometry = new BufferGeometry();
		geometry.setAttribute( 'position', new BufferAttribute( c.positions, 3 ) );
		geometry.setAttribute( 'color', new BufferAttribute( c.colors, 3, true ) );
		geometry.setIndex( new BufferAttribute( c.index, 1 ) );
		geometry.computeBoundingBox();
		geometry.computeBoundingSphere();
		return { geometry, objStart: c.objStart, objEnd: c.objEnd, bvh: null };

	} );

	let triangles = 0;
	for ( const c of parsed.chunks ) triangles += c.index.length / 3;
	const fileMpu = parsed.metersPerUnit;
	const model = {
		id: nextId ++,
		name,
		role, // 'site' | 'scaffold'
		fileSize,
		chunks,
		objects: parsed.objects,
		localOrigin: parsed.localOrigin,
		bboxLocal: parsed.bbox,
		info: { ...parsed.info, triangles, objects: parsed.objects.count },
		unitsFromFile: parsed.unitsFromFile,
		fileMetersPerUnit: fileMpu,
		placement: {
			unit: unitIdFor( fileMpu ) || ( role === 'scaffold' ? 'mm' : 'm' ),
			x: 0, y: 0, z: 0, rotDeg: 0, yUp: false,
		},
		matrix: new Matrix4(),
		visible: true,
	};
	return model;

}

function unitIdFor( mpu ) {

	if ( ! mpu ) return null;
	const u = UNITS.find( ( u ) => Math.abs( u.m - mpu ) / u.m < 1e-6 );
	return u ? u.id : null;

}

export function metersPerUnit( model ) {

	const u = UNITS.find( ( u ) => u.id === model.placement.unit );
	return u ? u.m : 1;

}

// Матрица «мир модели в метрах» без вычитания sceneOrigin (двойная точность в JS).
export function worldMatrix( model ) {

	const p = model.placement;
	const s = metersPerUnit( model );
	const m = new Matrix4().makeTranslation( p.x, p.y, p.z );
	m.multiply( new Matrix4().makeRotationZ( p.rotDeg * Math.PI / 180 ) );
	if ( p.yUp ) m.multiply( new Matrix4().makeRotationX( Math.PI / 2 ) );
	m.multiply( new Matrix4().makeScale( s, s, s ) );
	const o = model.localOrigin;
	m.multiply( new Matrix4().makeTranslation( o[ 0 ], o[ 1 ], o[ 2 ] ) );
	return m;

}

// Точка начала модели в мировых метрах (для выбора sceneOrigin).
export function worldAnchor( model ) {

	const v = new Vector3().applyMatrix4( worldMatrix( model ) );
	return [ Math.round( v.x ), Math.round( v.y ), Math.round( v.z ) ];

}

export function updateMatrix( model, sceneOrigin ) {

	model.matrix.copy( new Matrix4().makeTranslation( - sceneOrigin[ 0 ], - sceneOrigin[ 1 ], - sceneOrigin[ 2 ] ).multiply( worldMatrix( model ) ) );

}

export function ensureBvh( chunk ) {

	if ( ! chunk.bvh ) {

		chunk.bvh = new MeshBVH( chunk.geometry, { indirect: true, maxLeafSize: 8 } );
		chunk.geometry.boundsTree = chunk.bvh;

	}

	return chunk.bvh;

}

export function chunkBox( model, chunk, target = new Box3() ) {

	return target.copy( chunk.geometry.boundingBox ).applyMatrix4( model.matrix );

}

export function modelBox( model, target = new Box3() ) {

	target.makeEmpty();
	const b = new Box3();
	for ( const c of model.chunks ) target.union( chunkBox( model, c, b ) );
	return target;

}

// Габарит объекта в координатах сцены.
export function objectBox( model, objectId, target = new Box3() ) {

	const o = model.objects;
	const chunk = model.chunks[ o.chunk[ objectId ] ];
	const pos = chunk.geometry.attributes.position.array;
	const v0 = o.vStart[ objectId ], v1 = v0 + o.vCount[ objectId ];
	target.makeEmpty();
	const v = new Vector3();
	for ( let i = v0; i < v1; i ++ ) target.expandByPoint( v.set( pos[ i * 3 ], pos[ i * 3 + 1 ], pos[ i * 3 + 2 ] ) );
	return target.applyMatrix4( model.matrix );

}

// Отдельная геометрия одного объекта (позиции общие с куском, без копирования).
export function objectGeometry( model, objectId ) {

	const o = model.objects;
	const chunk = model.chunks[ o.chunk[ objectId ] ];
	const g = new BufferGeometry();
	g.setAttribute( 'position', chunk.geometry.attributes.position );
	const i0 = o.iStart[ objectId ];
	g.setIndex( new BufferAttribute( chunk.geometry.index.array.slice( i0, i0 + o.iCount[ objectId ] ), 1 ) );
	return g;

}

// Габариты всех объектов модели в локальных координатах (min xyz, max xyz), с запоминанием.
export function objectBoxesLocal( model ) {

	if ( model._boxes ) return model._boxes;
	const o = model.objects;
	const out = new Float32Array( o.count * 6 );
	for ( let id = 0; id < o.count; id ++ ) {

		const pos = model.chunks[ o.chunk[ id ] ].geometry.attributes.position.array;
		let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = - Infinity, y1 = - Infinity, z1 = - Infinity;
		const v1 = o.vStart[ id ] + o.vCount[ id ];
		for ( let v = o.vStart[ id ]; v < v1; v ++ ) {

			const x = pos[ v * 3 ], y = pos[ v * 3 + 1 ], z = pos[ v * 3 + 2 ];
			if ( x < x0 ) x0 = x; if ( x > x1 ) x1 = x;
			if ( y < y0 ) y0 = y; if ( y > y1 ) y1 = y;
			if ( z < z0 ) z0 = z; if ( z > z1 ) z1 = z;

		}

		out.set( [ x0, y0, z0, x1, y1, z1 ], id * 6 );

	}

	model._boxes = out;
	return out;

}

// Границы «основной группы» объектов модели в координатах сцены.
// Отдельные объекты, лежащие далеко в стороне (мусор в чертеже, забытые блоки),
// не должны растягивать область обрезки на сотни метров.
export function mainGroupBox( model ) {

	const boxes = objectBoxesLocal( model );
	const n = model.objects.count;
	const full = modelBox( model );
	const result = { full, main: full.clone(), outliers: 0, distance: 0 };
	if ( n < 20 ) return result;
	const b = new Box3();
	const centers = [ new Float64Array( n ), new Float64Array( n ), new Float64Array( n ) ];
	const sceneBoxes = new Array( n );
	const c = new Vector3();
	for ( let id = 0; id < n; id ++ ) {

		b.min.set( boxes[ id * 6 ], boxes[ id * 6 + 1 ], boxes[ id * 6 + 2 ] );
		b.max.set( boxes[ id * 6 + 3 ], boxes[ id * 6 + 4 ], boxes[ id * 6 + 5 ] );
		b.applyMatrix4( model.matrix );
		sceneBoxes[ id ] = b.clone();
		b.getCenter( c );
		centers[ 0 ][ id ] = c.x; centers[ 1 ][ id ] = c.y; centers[ 2 ][ id ] = c.z;

	}

	const lo = [ 0, 0, 0 ], hi = [ 0, 0, 0 ];
	for ( let k = 0; k < 3; k ++ ) {

		const sorted = centers[ k ].slice().sort();
		const p2 = sorted[ Math.ceil( ( n - 1 ) * 0.02 ) ], p98 = sorted[ Math.floor( ( n - 1 ) * 0.98 ) ];
		const pad = Math.max( 10, p98 - p2 );
		lo[ k ] = p2 - pad; hi[ k ] = p98 + pad;

	}

	const main = new Box3();
	let outliers = 0, distance = 0;
	for ( let id = 0; id < n; id ++ ) {

		let out = 0;
		for ( let k = 0; k < 3; k ++ ) {

			const v = centers[ k ][ id ];
			if ( v < lo[ k ] ) out = Math.max( out, lo[ k ] - v ); else if ( v > hi[ k ] ) out = Math.max( out, v - hi[ k ] );

		}

		if ( out > 0 ) {

			outliers ++;
			distance = Math.max( distance, out );

		} else main.union( sceneBoxes[ id ] );

	}

	if ( outliers > 0 && ! main.isEmpty() ) Object.assign( result, { main, outliers, distance } );
	return result;

}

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

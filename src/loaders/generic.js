// Запасные загрузчики three.js для небольших файлов: текстовый FBX, OBJ, glTF/GLB.
// Геометрия переводится в общий формат ModelBuilder.

import { Matrix4, Vector3, Mesh } from 'three';
import { FBXLoader } from 'three/examples/jsm/loaders/FBXLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { ModelBuilder } from '../core/modelBuilder.js';

function objectToModel( root, { maxChunkVertices, zUp } ) {

	root.updateMatrixWorld( true );
	const builder = new ModelBuilder( { maxChunkVertices } );
	// three.js-загрузчики выдают Y-вверх; переводим в Z-вверх.
	const conv = zUp ? new Matrix4() : new Matrix4().makeRotationX( Math.PI / 2 );
	const v = new Vector3();
	root.traverse( ( o ) => {

		if ( ! ( o instanceof Mesh ) || ! o.geometry?.attributes?.position ) return;
		const g = o.geometry, pa = g.attributes.position;
		const m = conv.clone().multiply( o.matrixWorld );
		const positions = new Float64Array( pa.count * 3 );
		for ( let i = 0; i < pa.count; i ++ ) {

			v.fromBufferAttribute( pa, i ).applyMatrix4( m );
			positions[ i * 3 ] = v.x; positions[ i * 3 + 1 ] = v.y; positions[ i * 3 + 2 ] = v.z;

		}

		let tris;
		if ( g.index ) tris = g.index.array;
		else {

			tris = new Uint32Array( pa.count );
			for ( let i = 0; i < pa.count; i ++ ) tris[ i ] = i;

		}

		const mat = Array.isArray( o.material ) ? o.material[ 0 ] : o.material;
		const c = mat?.color ? [ mat.color.r, mat.color.g, mat.color.b ] : [ 0.72, 0.72, 0.72 ];
		const names = [];
		for ( let p = o; p && p !== root; p = p.parent ) if ( p.name ) names.unshift( p.name );
		builder.addObject( names.join( ' / ' ) || 'Объект', c, positions, tris );

	} );

	return builder.finish();

}

export async function parseWithThree( file, ext, { maxChunkVertices } = {} ) {

	const buf = await file.arrayBuffer();
	let root, zUp = false, metersPerUnit = null, format;
	if ( ext === 'fbx' ) {

		root = new FBXLoader().parse( buf, '' );
		format = 'FBX (текстовый)';
		metersPerUnit = 0.01;

	} else if ( ext === 'obj' ) {

		root = new OBJLoader().parse( new TextDecoder().decode( buf ) );
		format = 'OBJ';
		zUp = true; // OBJ из САПР обычно уже Z-вверх

	} else {

		const gltf = await new GLTFLoader().parseAsync( buf, '' );
		root = gltf.scene;
		format = 'glTF';
		metersPerUnit = 1;

	}

	return { ...objectToModel( root, { maxChunkVertices, zUp } ), metersPerUnit, unitsFromFile: metersPerUnit !== null, info: { format } };

}

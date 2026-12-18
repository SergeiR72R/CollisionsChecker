// Загрузка STL (двоичный и текстовый) и разбиение на элементы.
// STL — это «суп» треугольников без объектов. Совпадающие вершины склеиваются,
// а связные группы треугольников становятся отдельными элементами
// (стойка, ригель, настил…), чтобы столкновения считались поэлементно.

import { ModelBuilder } from '../core/modelBuilder.js';

const SCAFFOLD_COLOR = [ 0.88, 0.69, 0.0 ]; // в STL нет цветов — по умолчанию жёлтый

function isBinaryStl( buf ) {

	if ( buf.byteLength < 84 ) return false;
	const n = new DataView( buf ).getUint32( 80, true );
	return 84 + n * 50 === buf.byteLength;

}

function readBinary( buf ) {

	const dv = new DataView( buf );
	const n = dv.getUint32( 80, true );
	const pos = new Float32Array( n * 9 );
	let o = 0;
	for ( let t = 0; t < n; t ++ ) {

		const base = 84 + t * 50 + 12;
		for ( let k = 0; k < 9; k ++ ) pos[ o ++ ] = dv.getFloat32( base + k * 4, true );

	}

	return pos;

}

function readAscii( buf ) {

	const text = new TextDecoder().decode( buf );
	const re = /vertex\s+([-+\d.eE]+)\s+([-+\d.eE]+)\s+([-+\d.eE]+)/g;
	const out = [];
	let m;
	while ( ( m = re.exec( text ) ) ) out.push( + m[ 1 ], + m[ 2 ], + m[ 3 ] );
	if ( out.length === 0 || out.length % 9 !== 0 ) throw new Error( 'STL: Dreiecke konnten nicht gelesen werden' );
	return Float32Array.from( out );

}

// Склейка вершин с одинаковыми координатами (хеш-таблица на битах float32).
function weld( pos ) {

	const vCount = pos.length / 3;
	const bits = new Uint32Array( pos.buffer, pos.byteOffset, pos.length );
	let cap = 1;
	while ( cap < vCount * 2 ) cap <<= 1;
	const table = new Int32Array( cap ).fill( - 1 );
	const remap = new Uint32Array( vCount );
	const uniq = new Float32Array( pos.length );
	let u = 0;
	for ( let v = 0; v < vCount; v ++ ) {

		const a = bits[ v * 3 ], b = bits[ v * 3 + 1 ], c = bits[ v * 3 + 2 ];
		let h = ( Math.imul( a, 73856093 ) ^ Math.imul( b, 19349663 ) ^ Math.imul( c, 83492791 ) ) & ( cap - 1 );
		for ( ;; ) {

			const e = table[ h ];
			if ( e === - 1 ) {

				table[ h ] = u;
				uniq[ u * 3 ] = pos[ v * 3 ]; uniq[ u * 3 + 1 ] = pos[ v * 3 + 1 ]; uniq[ u * 3 + 2 ] = pos[ v * 3 + 2 ];
				remap[ v ] = u ++;
				break;

			}

			const ub = new Uint32Array( uniq.buffer, e * 12, 3 );
			if ( ub[ 0 ] === a && ub[ 1 ] === b && ub[ 2 ] === c ) {

				remap[ v ] = e;
				break;

			}

			h = ( h + 1 ) & ( cap - 1 );

		}

	}

	return { verts: uniq.subarray( 0, u * 3 ), index: remap };

}

function components( vertCount, index ) {

	const parent = new Uint32Array( vertCount );
	for ( let i = 0; i < vertCount; i ++ ) parent[ i ] = i;
	const find = ( x ) => {

		while ( parent[ x ] !== x ) {

			parent[ x ] = parent[ parent[ x ] ];
			x = parent[ x ];

		}

		return x;

	};

	for ( let t = 0; t < index.length; t += 3 ) {

		const a = find( index[ t ] ), b = find( index[ t + 1 ] ), c = find( index[ t + 2 ] );
		parent[ b ] = a;
		parent[ find( c ) ] = a;

	}

	for ( let i = 0; i < vertCount; i ++ ) parent[ i ] = find( i );
	return parent;

}

export async function parseStl( file, { onProgress = () => {}, maxChunkVertices, label = 'Element' } = {} ) {

	onProgress( 0.05, 'STL wird gelesen …' );
	const buf = await file.arrayBuffer();
	const pos = isBinaryStl( buf ) ? readBinary( buf ) : readAscii( buf );
	onProgress( 0.3, 'Punkte werden zusammengeführt …' );
	await new Promise( ( r ) => setTimeout( r, 0 ) );
	const { verts, index } = weld( pos );
	const vertCount = verts.length / 3;
	onProgress( 0.5, 'Aufteilung in Elemente …' );
	await new Promise( ( r ) => setTimeout( r, 0 ) );
	const root = components( vertCount, index );

	// Группировка треугольников по элементам.
	const compOf = new Map();
	let compCount = 0;
	const triComp = new Uint32Array( index.length / 3 );
	for ( let t = 0; t < triComp.length; t ++ ) {

		const r = root[ index[ t * 3 ] ];
		let c = compOf.get( r );
		if ( c === undefined ) {

			c = compCount ++;
			compOf.set( r, c );

		}

		triComp[ t ] = c;

	}

	const triStart = new Uint32Array( compCount + 1 );
	for ( let t = 0; t < triComp.length; t ++ ) triStart[ triComp[ t ] + 1 ] ++;
	for ( let c = 0; c < compCount; c ++ ) triStart[ c + 1 ] += triStart[ c ];
	const order = new Uint32Array( triComp.length );
	const fill = triStart.slice( 0, compCount );
	for ( let t = 0; t < triComp.length; t ++ ) order[ fill[ triComp[ t ] ] ++ ] = t;

	const builder = new ModelBuilder( { maxChunkVertices } );
	const local = new Map();
	for ( let c = 0; c < compCount; c ++ ) {

		local.clear();
		const positions = [];
		const tris = [];
		for ( let k = triStart[ c ]; k < triStart[ c + 1 ]; k ++ ) {

			const t = order[ k ];
			for ( let j = 0; j < 3; j ++ ) {

				const gv = index[ t * 3 + j ];
				let lv = local.get( gv );
				if ( lv === undefined ) {

					lv = positions.length / 3;
					local.set( gv, lv );
					positions.push( verts[ gv * 3 ], verts[ gv * 3 + 1 ], verts[ gv * 3 + 2 ] );

				}

				tris.push( lv );

			}

		}

		builder.addObject( `${label} ${c + 1}`, SCAFFOLD_COLOR, positions, tris );
		if ( c % 2000 === 0 ) {

			onProgress( 0.5 + 0.5 * c / compCount, `Elemente: ${c} von ${compCount}` );
			await new Promise( ( r ) => setTimeout( r, 0 ) );

		}

	}

	return {
		...builder.finish(),
		metersPerUnit: null, // в STL нет единиц — их задаёт пользователь
		unitsFromFile: false,
		info: { format: 'STL', triangles: index.length / 3, elements: compCount },
	};

}

// Экономный разбор двоичного FBX (версии 7.x), рассчитанный на большие файлы
// экспорта из Navisworks. Файл читается блоками в три прохода:
//   1) заголовки объектов: модели, материалы и только положение геометрии в файле;
//   2) связи (Connections);
//   3) геометрия читается по одной, переводится в мировые координаты
//      в двойной точности и сразу складывается в ModelBuilder.
// Нормали, текстурные координаты и прочие слои не читаются вовсе.

import { unzlibSync } from 'fflate';
import { Matrix4, Euler, MathUtils, ShapeUtils, Vector2, Vector3 } from 'three';
import { BlockReader } from './blockReader.js';
import { ModelBuilder } from '../core/modelBuilder.js';

const MAGIC = 'Kaydara FBX Binary  ';
const textDecoder = new TextDecoder( 'utf-8' );
const EULER_ORDERS = [ 'ZYX', 'YZX', 'XZY', 'ZXY', 'YXZ', 'XYZ' ];
const DEFAULT_COLOR = [ 0.72, 0.72, 0.72 ];

export async function isBinaryFbx( file ) {

	if ( file.size < 27 ) return false;
	const head = new Uint8Array( await file.slice( 0, 20 ).arrayBuffer() );
	return textDecoder.decode( head ) === MAGIC;

}

// ---------- низкоуровневое чтение узлов ----------

function readNodeHeader( r, pos, wide ) {

	const i = pos - r.base, dv = r.dv;
	let end, nprops, plen, p;
	if ( wide ) {

		end = Number( dv.getBigUint64( i, true ) );
		nprops = Number( dv.getBigUint64( i + 8, true ) );
		plen = Number( dv.getBigUint64( i + 16, true ) );
		p = i + 24;

	} else {

		end = dv.getUint32( i, true );
		nprops = dv.getUint32( i + 4, true );
		plen = dv.getUint32( i + 8, true );
		p = i + 12;

	}

	const nameLen = r.u8[ p ];
	const name = textDecoder.decode( r.u8.subarray( p + 1, p + 1 + nameLen ) );
	const propsStart = pos + ( p + 1 + nameLen - i );
	return { pos, end, nprops, plen, name, propsStart, propsEnd: propsStart + plen };

}

async function headerAt( r, pos, wide ) {

	await r.view( pos, Math.min( r.size, pos + ( wide ? 25 : 13 ) + 256 ) );
	return readNodeHeader( r, pos, wide );

}

const ARRAY_TYPES = { f: [ Float32Array, 4 ], d: [ Float64Array, 8 ], l: [ BigInt64Array, 8 ], i: [ Int32Array, 4 ], b: [ Uint8Array, 1 ] };

function parseProps( r, h ) {

	const u8 = r.u8, dv = r.dv;
	let i = h.propsStart - r.base;
	const props = [];
	for ( let k = 0; k < h.nprops; k ++ ) {

		const t = String.fromCharCode( u8[ i ++ ] );
		switch ( t ) {

			case 'Y': props.push( dv.getInt16( i, true ) ); i += 2; break;
			case 'C': props.push( u8[ i ] !== 0 ); i += 1; break;
			case 'I': props.push( dv.getInt32( i, true ) ); i += 4; break;
			case 'F': props.push( dv.getFloat32( i, true ) ); i += 4; break;
			case 'D': props.push( dv.getFloat64( i, true ) ); i += 8; break;
			case 'L': props.push( dv.getBigInt64( i, true ) ); i += 8; break;
			case 'S': case 'R': {

				const len = dv.getUint32( i, true ); i += 4;
				const bytes = u8.subarray( i, i + len ); i += len;
				props.push( t === 'S' ? textDecoder.decode( bytes ) : bytes );
				break;

			}

			case 'f': case 'd': case 'l': case 'i': case 'b': {

				const count = dv.getUint32( i, true );
				const enc = dv.getUint32( i + 4, true );
				const clen = dv.getUint32( i + 8, true );
				i += 12;
				props.push( { array: t, count, enc, data: u8.subarray( i, i + clen ) } );
				i += clen;
				break;

			}

			default: throw new Error( `FBX: unbekannter Eigenschaftstyp „${t}“` );

		}

	}

	return props;

}

// Полный разбор узла; диапазон [h.pos, h.end) должен быть в текущем блоке.
function parseNodeFull( r, h, wide ) {

	const node = { name: h.name, props: parseProps( r, h ), children: [] };
	let p = h.propsEnd;
	while ( p < h.end ) {

		const ch = readNodeHeader( r, p, wide );
		if ( ch.end === 0 ) break;
		node.children.push( parseNodeFull( r, ch, wide ) );
		p = ch.end;

	}

	return node;

}

function decodeArray( a ) {

	const [ Type, size ] = ARRAY_TYPES[ a.array ];
	let bytes = a.enc === 1 ? unzlibSync( a.data ) : a.data.slice();
	if ( bytes.byteOffset % size !== 0 ) bytes = bytes.slice();
	return new Type( bytes.buffer, bytes.byteOffset, a.count );

}

function child( node, name ) {

	return node.children.find( ( c ) => c.name === name );

}

function props70( node ) {

	const map = new Map();
	const p70 = node && child( node, 'Properties70' );
	if ( ! p70 ) return map;
	for ( const p of p70.children ) if ( p.name === 'P' ) map.set( p.props[ 0 ], p.props.slice( 4 ) );
	return map;

}

function cleanName( s ) {

	const k = s.indexOf( '\u0000\u0001' );
	return k >= 0 ? s.slice( 0, k ) : s.replace( /^(Model|Material|Geometry)::/, '' );

}

// ---------- преобразования ----------

function eulerMatrix( deg, order ) {

	return new Matrix4().makeRotationFromEuler( new Euler( MathUtils.degToRad( deg[ 0 ] ), MathUtils.degToRad( deg[ 1 ] ), MathUtils.degToRad( deg[ 2 ] ), order ) );

}

function translation( v ) {

	return new Matrix4().makeTranslation( v[ 0 ], v[ 1 ], v[ 2 ] );

}

function localTransform( p ) {

	const order = EULER_ORDERS[ p.get( 'RotationOrder' )?.[ 0 ] ?? 0 ] || 'ZYX';
	const m = new Matrix4();
	const T = p.get( 'Lcl Translation' ), R = p.get( 'Lcl Rotation' ), S = p.get( 'Lcl Scaling' );
	const Rpre = p.get( 'PreRotation' ), Rpost = p.get( 'PostRotation' );
	const Roff = p.get( 'RotationOffset' ), Rp = p.get( 'RotationPivot' );
	const Soff = p.get( 'ScalingOffset' ), Sp = p.get( 'ScalingPivot' );
	if ( T ) m.multiply( translation( T ) );
	if ( Roff ) m.multiply( translation( Roff ) );
	if ( Rp ) m.multiply( translation( Rp ) );
	if ( Rpre ) m.multiply( eulerMatrix( Rpre, 'ZYX' ) );
	if ( R ) m.multiply( eulerMatrix( R, order ) );
	if ( Rpost ) m.multiply( eulerMatrix( Rpost, 'ZYX' ).invert() );
	if ( Rp ) m.multiply( translation( Rp ).invert() );
	if ( Soff ) m.multiply( translation( Soff ) );
	if ( Sp ) m.multiply( translation( Sp ) );
	if ( S ) m.multiply( new Matrix4().makeScale( S[ 0 ], S[ 1 ], S[ 2 ] ) );
	if ( Sp ) m.multiply( translation( Sp ).invert() );
	return m;

}

function geometricTransform( p ) {

	const m = new Matrix4();
	const T = p.get( 'GeometricTranslation' ), R = p.get( 'GeometricRotation' ), S = p.get( 'GeometricScaling' );
	if ( T ) m.multiply( translation( T ) );
	if ( R ) m.multiply( eulerMatrix( R, 'ZYX' ) );
	if ( S ) m.multiply( new Matrix4().makeScale( S[ 0 ], S[ 1 ], S[ 2 ] ) );
	return m;

}

// Матрица, переводящая оси файла в оси программы (X вправо, Y вперёд, Z вверх).
function axisConversion( gs ) {

	const axis = ( name, def ) => gs.get( name )?.[ 0 ] ?? def;
	const up = axis( 'UpAxis', 1 ), upSign = axis( 'UpAxisSign', 1 );
	const front = axis( 'FrontAxis', 2 ), frontSign = axis( 'FrontAxisSign', 1 );
	const coord = axis( 'CoordAxis', 0 ), coordSign = axis( 'CoordAxisSign', 1 );
	const row = ( a, s ) => [ 0, 1, 2 ].map( ( k ) => ( k === a ? s : 0 ) );
	const rx = row( coord, coordSign ), ry = row( front, - frontSign ), rz = row( up, upSign );
	const m = new Matrix4().set(
		rx[ 0 ], rx[ 1 ], rx[ 2 ], 0,
		ry[ 0 ], ry[ 1 ], ry[ 2 ], 0,
		rz[ 0 ], rz[ 1 ], rz[ 2 ], 0,
		0, 0, 0, 1 );
	// Защита от некорректных настроек осей: без поворота, если матрица вырождена.
	return Math.abs( m.determinant() ) > 0.5 ? m : new Matrix4();

}

// ---------- триангуляция ----------

// Для обычных четырёхугольников сохраняем исходную диагональ без вызова Earcut.
// Обе половины должны иметь одинаковый обход, иначе диагональ проходит снаружи.
const qa = new Vector3(), qb = new Vector3(), qc = new Vector3(), qd = new Vector3();
function validDiagonal( vertices, face ) {

	qa.fromArray( vertices, face[ 0 ] * 3 );
	qb.fromArray( vertices, face[ 1 ] * 3 ).sub( qa );
	qc.fromArray( vertices, face[ 2 ] * 3 ).sub( qa );
	qd.fromArray( vertices, face[ 3 ] * 3 ).sub( qa );
	return qb.cross( qc ).dot( qc.cross( qd ) ) > 0;

}

// Проецируем грань на плоскость с наибольшей площадью проекции.
// Earcut возвращает треугольники против часовой стрелки — восстанавливаем обход FBX.
function triangulateFace( vertices, face, out, offset ) {

	const origin = new Vector3().fromArray( vertices, face[ 0 ] * 3 );
	const normal = new Vector3(), prev = new Vector3(), v = new Vector3();
	for ( const id of face ) {

		v.fromArray( vertices, id * 3 ).sub( origin );
		normal.add( prev.cross( v ) );
		prev.copy( v );

	}

	const axes = normal.toArray().map( Math.abs );
	const drop = axes.indexOf( Math.max( ...axes ) );
	const x = ( drop + 1 ) % 3, y = ( drop + 2 ) % 3;
	const points = face.map( id => new Vector2( vertices[ id * 3 + x ] - origin.getComponent( x ), vertices[ id * 3 + y ] - origin.getComponent( y ) ) );
	const reverse = ShapeUtils.isClockWise( points );
	for ( const [ a, b, c ] of ShapeUtils.triangulateShape( points, [] ) ) {

		out[ offset ++ ] = face[ a ];
		out[ offset ++ ] = face[ reverse ? c : b ];
		out[ offset ++ ] = face[ reverse ? b : c ];

	}

	return offset;

}

function triangulate( vertices, polyIndex ) {

	let triCount = 0, n = 0;
	for ( const id of polyIndex ) {

		n ++;
		if ( id < 0 ) {

			if ( n >= 3 ) triCount += n - 2;
			n = 0;

		}

	}

	const out = new Uint32Array( triCount * 3 );
	const face = [];
	let offset = 0;
	for ( const id of polyIndex ) {

		const v = id < 0 ? ~ id : id;
		if ( v >= vertices.length / 3 ) throw new Error( 'FBX: Ungültiger Punktindex' );
		face.push( v );
		if ( id >= 0 ) continue;
		if ( face.length === 3 || ( face.length === 4 && validDiagonal( vertices, face ) ) ) {

			out[ offset ++ ] = face[ 0 ];
			out[ offset ++ ] = face[ 1 ];
			out[ offset ++ ] = face[ 2 ];
			if ( face.length === 4 ) {

				out[ offset ++ ] = face[ 0 ];
				out[ offset ++ ] = face[ 2 ];
				out[ offset ++ ] = face[ 3 ];

			}

		} else if ( face.length > 3 ) offset = triangulateFace( vertices, face, out, offset );
		face.length = 0;

	}

	return out.subarray( 0, offset );

}

// ---------- основной разбор ----------

export async function parseFbxBinary( file, { onProgress = () => {}, maxChunkVertices } = {} ) {

	const r = new BlockReader( file );
	await r.view( 0, 27 );
	if ( textDecoder.decode( r.u8.subarray( 0, 20 ) ) !== MAGIC ) throw new Error( 'Keine binäre FBX-Datei' );
	const version = r.dv.getUint32( 23, true );
	if ( version < 7000 ) throw new Error( `FBX-Version ${version} ist zu alt. Bitte als FBX 2014 oder neuer exportieren.` );
	const wide = version >= 7500;

	let lastYield = performance.now();
	const breathe = async () => {

		if ( performance.now() - lastYield > 150 ) {

			await new Promise( ( res ) => setTimeout( res, 0 ) );
			lastYield = performance.now();

		}

	};

	// Проход 1: верхний уровень и Objects.
	let globalSettings = new Map();
	const models = new Map(); // id → { name, p70 }
	const materials = new Map(); // id → color
	const geometries = []; // { id, pos, end }
	let connectionsHeader = null;
	let otherGeometry = 0; // кривые, NURBS и прочее, что не является сеткой

	let pos = 27;
	while ( pos < r.size ) {

		const h = await headerAt( r, pos, wide );
		if ( h.end === 0 ) break;
		if ( h.name === 'GlobalSettings' ) {

			await r.view( h.pos, h.end );
			globalSettings = props70( parseNodeFull( r, h, wide ) );

		} else if ( h.name === 'Objects' ) {

			let p = h.propsEnd;
			while ( p < h.end ) {

				const ch = await headerAt( r, p, wide );
				if ( ch.end === 0 ) break;
				if ( ch.name === 'Geometry' ) {

					await r.view( ch.propsStart, ch.propsEnd );
					const pr = parseProps( r, ch );
					if ( pr[ 2 ] === 'Mesh' ) geometries.push( { id: pr[ 0 ], pos: ch.pos, end: ch.end } );
					else otherGeometry ++;

				} else if ( ch.name === 'Model' || ch.name === 'Material' ) {

					await r.view( ch.pos, ch.end );
					const node = parseNodeFull( r, ch, wide );
					const p70 = props70( node );
					if ( ch.name === 'Model' ) {

						models.set( node.props[ 0 ], { name: cleanName( node.props[ 1 ] || '' ), p70 } );

					} else {

						const c = p70.get( 'DiffuseColor' ) || p70.get( 'Diffuse' );
						materials.set( node.props[ 0 ], c ? [ c[ 0 ], c[ 1 ], c[ 2 ] ] : DEFAULT_COLOR );

					}

				}

				p = ch.end;
				onProgress( 0.3 * p / r.size, 'Modellstruktur wird gelesen …' );
				await breathe();

			}

		} else if ( h.name === 'Connections' ) {

			connectionsHeader = h;

		}

		pos = h.end;

	}

	// Проход 2: связи.
	const parentOf = new Map();
	const geomModels = new Map();
	const modelMaterials = new Map();
	if ( connectionsHeader ) {

		const h = connectionsHeader;
		let p = h.propsEnd;
		while ( p < h.end ) {

			const ch = await headerAt( r, p, wide );
			if ( ch.end === 0 ) break;
			await r.view( ch.propsStart, ch.propsEnd );
			const [ type, src, dst ] = parseProps( r, ch );
			if ( type === 'OO' ) {

				if ( models.has( src ) && models.has( dst ) ) parentOf.set( src, dst );
				else if ( models.has( dst ) && materials.has( src ) ) {

					if ( ! modelMaterials.has( dst ) ) modelMaterials.set( dst, [] );
					modelMaterials.get( dst ).push( src );

				} else if ( models.has( dst ) ) {

					if ( ! geomModels.has( src ) ) geomModels.set( src, [] );
					geomModels.get( src ).push( dst );

				}

			}

			p = ch.end;
			await breathe();

		}

	}

	// Мировые матрицы моделей (с запоминанием).
	const conv = axisConversion( globalSettings );
	const worldCache = new Map();
	const worldOf = ( id ) => {

		let m = worldCache.get( id );
		if ( m ) return m;
		const model = models.get( id );
		const local = localTransform( model.p70 );
		const parent = parentOf.get( id );
		m = parent !== undefined ? worldOf( parent ).clone().multiply( local ) : conv.clone().multiply( local );
		worldCache.set( id, m );
		return m;

	};

	const pathOf = ( id ) => {

		const parts = [];
		let cur = id, guard = 0;
		while ( cur !== undefined && guard ++ < 64 ) {

			const n = models.get( cur )?.name;
			if ( n ) parts.push( n );
			cur = parentOf.get( cur );

		}

		return parts.reverse().join( ' / ' );

	};

	// Проход 3: геометрия.
	const builder = new ModelBuilder( { maxChunkVertices } );
	geometries.sort( ( a, b ) => a.pos - b.pos );
	let skipped = 0;
	for ( let g = 0; g < geometries.length; g ++ ) {

		const geo = geometries[ g ];
		const users = geomModels.get( geo.id );
		if ( ! users ) continue;
		await r.view( geo.pos, geo.end );
		const node = parseNodeFull( r, readNodeHeader( r, geo.pos, wide ), wide );
		const vNode = child( node, 'Vertices' ), iNode = child( node, 'PolygonVertexIndex' );
		if ( ! vNode || ! iNode ) {

			skipped ++;
			continue;

		}

		const verts = decodeArray( vNode.props[ 0 ] );
		const tris = triangulate( verts, decodeArray( iNode.props[ 0 ] ) );
		if ( tris.length === 0 ) continue;
		const out = new Float64Array( verts.length );
		for ( const modelId of users ) {

			const model = models.get( modelId );
			const m = worldOf( modelId ).clone().multiply( geometricTransform( model.p70 ) );
			const e = m.elements;
			for ( let k = 0; k < verts.length; k += 3 ) {

				const x = verts[ k ], y = verts[ k + 1 ], z = verts[ k + 2 ];
				out[ k ] = e[ 0 ] * x + e[ 4 ] * y + e[ 8 ] * z + e[ 12 ];
				out[ k + 1 ] = e[ 1 ] * x + e[ 5 ] * y + e[ 9 ] * z + e[ 13 ];
				out[ k + 2 ] = e[ 2 ] * x + e[ 6 ] * y + e[ 10 ] * z + e[ 14 ];

			}

			const mats = modelMaterials.get( modelId );
			const color = ( mats && materials.get( mats[ 0 ] ) ) || DEFAULT_COLOR;
			builder.addObject( pathOf( modelId ) || model.name || 'Objekt', color, out, tris );

		}

		onProgress( 0.3 + 0.7 * ( g + 1 ) / geometries.length, `Geometrie: ${g + 1} von ${geometries.length}` );
		await breathe();

	}

	const unitScaleFactor = globalSettings.get( 'UnitScaleFactor' )?.[ 0 ];
	return {
		...builder.finish(),
		metersPerUnit: unitScaleFactor ? unitScaleFactor / 100 : 0.01,
		unitsFromFile: unitScaleFactor !== undefined,
		info: { format: `FBX ${version}`, geometries: geometries.length, skipped, otherGeometry },
	};

}

// Генерирует тестовые модели с заранее известными столкновениями:
//   test-data/site.fbx      — площадка (двоичный FBX 7.5, метры, Z-вверх,
//                             геодезические координаты ~500 км, иерархия, повороты,
//                             повторно используемая геометрия);
//   test-data/scaffold.stl  — леса (двоичный STL, миллиметры, локальные координаты).
// Ожидаемо при допуске 1 мм: 8 ригелей × труба, 2 анкера × стена, 10 стоек × лоток = 20.

import { zlibSync } from 'fflate';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SITE_ORIGIN = [ 500000, 6000000, 100 ]; // метры
export const EXPECTED_CLASHES = 20;

// ---------- двоичный FBX ----------

const enc = new TextEncoder();
const S = ( v ) => ( { t: 'S', v } );
const I = ( v ) => ( { t: 'I', v } );
const D = ( v ) => ( { t: 'D', v } );
const L = ( v ) => ( { t: 'L', v: BigInt( v ) } );
const ad = ( v ) => ( { t: 'd', v } );
const ai = ( v ) => ( { t: 'i', v } );

function propBytes( p ) {

	const t = enc.encode( p.t );
	switch ( p.t ) {

		case 'S': {

			const s = enc.encode( p.v );
			const b = new Uint8Array( 5 + s.length );
			b[ 0 ] = t[ 0 ];
			new DataView( b.buffer ).setUint32( 1, s.length, true );
			b.set( s, 5 );
			return b;

		}

		case 'I': { const b = new Uint8Array( 5 ); b[ 0 ] = t[ 0 ]; new DataView( b.buffer ).setInt32( 1, p.v, true ); return b; }
		case 'D': { const b = new Uint8Array( 9 ); b[ 0 ] = t[ 0 ]; new DataView( b.buffer ).setFloat64( 1, p.v, true ); return b; }
		case 'L': { const b = new Uint8Array( 9 ); b[ 0 ] = t[ 0 ]; new DataView( b.buffer ).setBigInt64( 1, p.v, true ); return b; }
		case 'd': case 'i': {

			const arr = p.t === 'd' ? Float64Array.from( p.v ) : Int32Array.from( p.v );
			const raw = new Uint8Array( arr.buffer );
			const data = zlibSync( raw );
			const b = new Uint8Array( 13 + data.length );
			b[ 0 ] = t[ 0 ];
			const dv = new DataView( b.buffer );
			dv.setUint32( 1, arr.length, true );
			dv.setUint32( 5, 1, true );
			dv.setUint32( 9, data.length, true );
			b.set( data, 13 );
			return b;

		}

		default: throw new Error( p.t );

	}

}

function concat( parts ) {

	const len = parts.reduce( ( s, p ) => s + p.length, 0 );
	const out = new Uint8Array( len );
	let o = 0;
	for ( const p of parts ) {

		out.set( p, o ); o += p.length;

	}

	return out;

}

const NULL_RECORD = new Uint8Array( 25 );

function nodeBytes( node, offset ) {

	const name = enc.encode( node.name );
	const props = concat( ( node.props || [] ).map( propBytes ) );
	const headerLen = 25 + name.length;
	let pos = offset + headerLen + props.length;
	const kids = [];
	for ( const c of node.children || [] ) {

		const b = nodeBytes( c, pos );
		kids.push( b );
		pos += b.length;

	}

	if ( kids.length ) {

		kids.push( NULL_RECORD );
		pos += 25;

	}

	const head = new Uint8Array( headerLen );
	const dv = new DataView( head.buffer );
	dv.setBigUint64( 0, BigInt( pos ), true );
	dv.setBigUint64( 8, BigInt( ( node.props || [] ).length ), true );
	dv.setBigUint64( 16, BigInt( props.length ), true );
	head[ 24 ] = name.length;
	head.set( name, 25 );
	return concat( [ head, props, ...kids ] );

}

function writeFbx( nodes ) {

	const header = new Uint8Array( 27 );
	header.set( enc.encode( 'Kaydara FBX Binary  ' ), 0 );
	header[ 21 ] = 0x1a;
	new DataView( header.buffer ).setUint32( 23, 7500, true );
	const parts = [ header ];
	let pos = 27;
	for ( const n of nodes ) {

		const b = nodeBytes( n, pos );
		parts.push( b );
		pos += b.length;

	}

	parts.push( NULL_RECORD, new Uint8Array( 240 ) );
	return concat( parts );

}

const P = ( name, type, ...vals ) => ( { name: 'P', props: [ S( name ), S( type ), S( '' ), S( 'A' ), ...vals ] } );
const P70 = ( ...ps ) => ( { name: 'Properties70', children: ps } );

// ---------- геометрия ----------

function boxMesh( x0, y0, z0, x1, y1, z1 ) {

	const v = [ x0, y0, z0, x1, y0, z0, x1, y1, z0, x0, y1, z0, x0, y0, z1, x1, y0, z1, x1, y1, z1, x0, y1, z1 ];
	const quads = [ [ 0, 3, 2, 1 ], [ 4, 5, 6, 7 ], [ 0, 1, 5, 4 ], [ 1, 2, 6, 5 ], [ 2, 3, 7, 6 ], [ 3, 0, 4, 7 ] ];
	return { v, quads };

}

function cylinderZ( r, z0, z1, n = 12 ) {

	const v = [];
	for ( let k = 0; k < n; k ++ ) {

		const a = 2 * Math.PI * k / n;
		v.push( r * Math.cos( a ), r * Math.sin( a ), z0 );

	}

	for ( let k = 0; k < n; k ++ ) {

		const a = 2 * Math.PI * k / n;
		v.push( r * Math.cos( a ), r * Math.sin( a ), z1 );

	}

	const quads = [];
	for ( let k = 0; k < n; k ++ ) quads.push( [ k, ( k + 1 ) % n, n + ( k + 1 ) % n, n + k ] );
	quads.push( [ ...Array( n ).keys() ].reverse() );
	quads.push( [ ...Array( n ).keys() ].map( ( k ) => n + k ) );
	return { v, quads };

}

function polyIndex( quads ) {

	const out = [];
	for ( const q of quads ) q.forEach( ( k, j ) => out.push( j === q.length - 1 ? ~ k : k ) );
	return out;

}

// ---------- площадка ----------

function makeSite( copies = 1, floorMesh ) {

	let id = 1000;
	const objects = [], connections = [];
	const material = ( name, rgb ) => {

		const mid = id ++;
		objects.push( { name: 'Material', props: [ L( mid ), S( `${name}\u0000\u0001Material` ), S( '' ) ], children: [ { name: 'ShadingModel', props: [ S( 'lambert' ) ] }, P70( P( 'DiffuseColor', 'Color', D( rgb[ 0 ] ), D( rgb[ 1 ] ), D( rgb[ 2 ] ) ) ) ] } );
		return mid;

	};

	const geometry = ( mesh ) => {

		const gid = id ++;
		objects.push( { name: 'Geometry', props: [ L( gid ), S( '\u0000\u0001Geometry' ), S( 'Mesh' ) ], children: [
			{ name: 'Vertices', props: [ ad( mesh.v ) ] },
			{ name: 'PolygonVertexIndex', props: [ ai( polyIndex( mesh.quads ) ) ] },
		] } );
		return gid;

	};

	const model = ( name, parent, { t, r } = {}, gid, mid ) => {

		const ps = [];
		if ( t ) ps.push( P( 'Lcl Translation', 'Lcl Translation', D( t[ 0 ] ), D( t[ 1 ] ), D( t[ 2 ] ) ) );
		if ( r ) ps.push( P( 'Lcl Rotation', 'Lcl Rotation', D( r[ 0 ] ), D( r[ 1 ] ), D( r[ 2 ] ) ) );
		const oid = id ++;
		objects.push( { name: 'Model', props: [ L( oid ), S( `${name}\u0000\u0001Model` ), S( gid ? 'Mesh' : 'Null' ) ], children: [ P70( ...ps ) ] } );
		connections.push( { name: 'C', props: [ S( 'OO' ), L( oid ), L( parent ) ] } );
		if ( gid ) connections.push( { name: 'C', props: [ S( 'OO' ), L( gid ), L( oid ) ] } );
		if ( mid ) connections.push( { name: 'C', props: [ S( 'OO' ), L( mid ), L( oid ) ] } );
		return oid;

	};

	const concrete = material( 'Beton', [ 0.75, 0.75, 0.72 ] );
	const steel = material( 'Stahl', [ 0.3, 0.45, 0.8 ] );
	const tray = material( 'Trasse', [ 0.2, 0.7, 0.3 ] );

	const root = model( 'Werk', 0, { t: SITE_ORIGIN } );
	// Для нагрузочной проверки: дополнительные корпуса с мелкими объектами.
	for ( let c = 1; c < copies; c ++ ) {

		const b = model( `Gebäude ${c + 1}`, root, { t: [ ( c % 20 ) * 50, Math.floor( c / 20 ) * 50 + 30, 0 ] } );
		for ( let k = 0; k < 500; k ++ ) model( `Element ${k}`, b, { t: [ ( k % 25 ) * 1.2, Math.floor( k / 25 ) * 1.2, 0 ] }, geometry( cylinderZ( 0.2, 0, 3, 16 ) ), steel );

	}

	const building = model( 'Gebäude 1', root, { t: [ 0, 0, 0 ] } );
	model( 'Geschossdecke', building, {}, geometry( floorMesh ?? boxMesh( 0, 0, - 0.3, 30, 12, 0 ) ), concrete );
	model( 'Wand Achse A', building, {}, geometry( boxMesh( 0, 0, 0, 30, 0.3, 6 ) ), concrete );
	model( 'Außenfläche', root, {}, geometry( boxMesh( - 5, - 5, - 0.2, 35, 0, 0 ) ), concrete );
	// Труба: цилиндр вдоль локальной Z, поворот на 90° вокруг Y кладёт его вдоль X.
	model( 'Rohrleitung R1', building, { t: [ 15, - 0.9, 3.0 ], r: [ 0, 90, 0 ] }, geometry( cylinderZ( 0.1, - 10, 10 ) ), steel );
	model( 'Kabeltrasse K1', building, {}, geometry( boxMesh( 2, - 0.45, 4.4, 28, - 0.15, 4.5 ) ), tray );
	// Две колонны с общей геометрией (как экземпляры в Navisworks).
	const col = geometry( boxMesh( - 0.2, - 0.2, 0, 0.2, 0.2, 6 ) );
	model( 'Stütze S1', building, { t: [ 10, 6, 0 ] }, col, concrete );
	model( 'Stütze S2', building, { t: [ 20, 6, 0 ] }, col, concrete );

	const globalSettings = { name: 'GlobalSettings', children: [ P70(
		{ name: 'P', props: [ S( 'UpAxis' ), S( 'int' ), S( 'Integer' ), S( '' ), I( 2 ) ] },
		{ name: 'P', props: [ S( 'UpAxisSign' ), S( 'int' ), S( 'Integer' ), S( '' ), I( 1 ) ] },
		{ name: 'P', props: [ S( 'FrontAxis' ), S( 'int' ), S( 'Integer' ), S( '' ), I( 1 ) ] },
		{ name: 'P', props: [ S( 'FrontAxisSign' ), S( 'int' ), S( 'Integer' ), S( '' ), I( - 1 ) ] },
		{ name: 'P', props: [ S( 'CoordAxis' ), S( 'int' ), S( 'Integer' ), S( '' ), I( 0 ) ] },
		{ name: 'P', props: [ S( 'CoordAxisSign' ), S( 'int' ), S( 'Integer' ), S( '' ), I( 1 ) ] },
		{ name: 'P', props: [ S( 'UnitScaleFactor' ), S( 'double' ), S( 'Number' ), S( '' ), D( 100 ) ] },
	) ] };

	return writeFbx( [
		{ name: 'FBXHeaderExtension', children: [ { name: 'FBXHeaderVersion', props: [ I( 1003 ) ] } ] },
		globalSettings,
		{ name: 'Objects', children: objects },
		{ name: 'Connections', children: connections },
	] );

}

// ---------- леса (STL, мм) ----------

// fixed: «исправленная» версия — анкеры больше не заходят в стену (2 столкновения устранены),
// зато добавлена связь, пересекающая лоток (1 новое).
function makeScaffold( copies = 1, { fixed = false } = {} ) {

	const tris = [];
	const box = ( x0, y0, z0, x1, y1, z1 ) => {

		const { v, quads } = boxMesh( x0, y0, z0, x1, y1, z1 );
		const P = ( k ) => [ v[ k * 3 ], v[ k * 3 + 1 ], v[ k * 3 + 2 ] ];
		for ( const q of quads ) {

			tris.push( [ P( q[ 0 ] ), P( q[ 1 ] ), P( q[ 2 ] ) ] );
			tris.push( [ P( q[ 0 ] ), P( q[ 2 ] ), P( q[ 3 ] ) ] );

		}

	};

	const t = 24; // полутолщина трубы 48 мм
	for ( let k = 0; k < 12; k ++ ) {

		const x = 1000 + 2500 * k;
		for ( const y of [ - 400, - 1300 ] ) {

			box( x - 75, y - 75, 0, x + 75, y + 75, 10 ); // опорная пластина (касается отмостки)
			box( x - t, y - t, 10, x + t, y + t, 8000 ); // стойка

		}

		box( x - t, - 1300 + t, 3000 - t, x + t, - 400 - t, 3000 + t ); // ригель на 3 м
		box( x - t, - 1300 + t, 6000 - t, x + t, - 400 - t, 6000 + t ); // ригель на 6 м
		if ( k < 11 ) box( x + 100, - 1300, 2000, x + 2400, - 400, 2040 ); // настил

	}

	// Для нагрузочной проверки: леса вокруг дополнительных корпусов.
	for ( let c = 1; c < copies; c ++ ) {

		const ox = ( c % 20 ) * 50000, oy = Math.floor( c / 20 ) * 50000 + 30000;
		for ( let k = 0; k < 60; k ++ ) for ( let j = 0; j < 4; j ++ ) box( ox + k * 500 - t, oy + j * 7000 - t, 10, ox + k * 500 + t, oy + j * 7000 + t, 4000 );

	}

	// Анкеры в стену (заходят на 100 мм).
	for ( const x of [ 6000, 16000 ] ) box( x - 10, - 400 + t, 5000 - 10, x + 10, fixed ? - 20 : 100, 5000 + 10 );
	if ( fixed ) box( 2250 - t, - 500, 4400, 2250 + t, - 100, 4500 );

	const buf = new ArrayBuffer( 84 + tris.length * 50 );
	const dv = new DataView( buf );
	dv.setUint32( 80, tris.length, true );
	tris.forEach( ( tri, i ) => {

		const o = 84 + i * 50 + 12;
		tri.forEach( ( p, j ) => p.forEach( ( c, k ) => dv.setFloat32( o + ( j * 3 + k ) * 4, c, true ) ) );

	} );
	return new Uint8Array( buf );

}

if ( process.argv[ 1 ] === fileURLToPath( import.meta.url ) ) {

	const dir = join( dirname( fileURLToPath( import.meta.url ) ), '..', 'test-data' );
	mkdirSync( dir, { recursive: true } );
	writeFileSync( join( dir, 'site.fbx' ), makeSite() );
	writeFileSync( join( dir, 'scaffold.stl' ), makeScaffold() );
	writeFileSync( join( dir, 'scaffold_v2.stl' ), makeScaffold( 1, { fixed: true } ) );
	console.log( 'Записано в', dir );

}

export { makeSite, makeScaffold };

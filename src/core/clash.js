// Поиск столкновений «леса ↔ площадка».
//
// Для каждой пары кусков (лес × площадка) с пересекающимися габаритами
// деревья BVH обходятся совместно (bvhcast), и пересекающиеся треугольники
// собираются в пары объектов «элемент лесов ↔ объект площадки».
//
// Глубина — оценка наименьшего сдвига, разводящего пару: по набору направлений
// (оси и нормали пересекающихся треугольников) берётся перекрытие проекций
// двух объектов, и из них выбирается наименьшее. Для выпуклых тел это
// оценка сверху точной глубины проникновения. Касание (опорная пластина
// стоит на плите, настил прилегает к стене) даёт глубину около нуля
// и отсекается допуском.

import { Box3, Line3, Matrix4, Vector3 } from 'three';
import { ensureBvh, chunkBox, metersPerUnit, objectBox } from './sceneModel.js';
import { objectOfVertex } from './modelBuilder.js';

const SMALL_OBJECT = 5000; // вершин: для объектов меньше — берём их целиком
const MAX_TRIS = 4000; // сколько пересекающихся треугольников запоминать на сторону
const MAX_DIRS = 48;
const AXES = [ [ 1, 0, 0 ], [ 0, 1, 0 ], [ 0, 0, 1 ] ];
const _e1 = new Vector3(), _e2 = new Vector3(), _n = new Vector3(), _v = new Vector3();

// Для треугольников в одной плоскости BVH возвращает вместо отрезка два нуля.
// Обрезаем первый треугольник тремя полуплоскостями второго (Сазерленд — Ходжман).
function expandIntersection( box, a, b, seg ) {

	if ( seg.start.lengthSq() || seg.end.lengthSq() ) {

		box.expandByPoint( seg.start ).expandByPoint( seg.end );
		return;

	}

	const normal = b.getNormal( new Vector3() );
	if ( ! normal.lengthSq() || Math.abs( normal.dot( a.getNormal( _n ) ) ) < 1 - 1e-10 ) {

		// Невырожденное пересечение разных плоскостей в самом начале координат.
		box.expandByPoint( seg.start );
		return;

	}

	let polygon = [ a.a, a.b, a.c ];
	const clip = [ b.a, b.b, b.c ];
	for ( let i = 0; i < 3 && polygon.length; i ++ ) {

		const start = clip[ i ];
		const inward = _e1.subVectors( clip[ ( i + 1 ) % 3 ], start ).cross( normal ).negate();
		const result = [];
		let prev = polygon[ polygon.length - 1 ];
		let d0 = _e2.subVectors( prev, start ).dot( inward );
		for ( const v of polygon ) {

			const d1 = _e2.subVectors( v, start ).dot( inward );
			if ( ( d0 < 0 ) !== ( d1 < 0 ) ) result.push( prev.clone().lerp( v, d0 / ( d0 - d1 ) ) );
			if ( d1 >= 0 ) result.push( v );
			prev = v;
			d0 = d1;

		}

		polygon = result;

	}

	for ( const v of polygon ) box.expandByPoint( v );

}

function addNormal( p, tri ) {

	if ( p.dirs.length >= MAX_DIRS * 3 ) return;
	_e1.subVectors( tri.b, tri.a );
	_e2.subVectors( tri.c, tri.a );
	_n.crossVectors( _e1, _e2 );
	const len = _n.length();
	if ( len < 1e-12 ) return;
	_n.divideScalar( len );
	// направление без знака: приводим к виду с положительной первой ненулевой компонентой
	if ( _n.x < - 1e-9 || ( Math.abs( _n.x ) <= 1e-9 && ( _n.y < - 1e-9 || ( Math.abs( _n.y ) <= 1e-9 && _n.z < 0 ) ) ) ) _n.negate();
	const key = `${Math.round( _n.x * 200 )},${Math.round( _n.y * 200 )},${Math.round( _n.z * 200 )}`;
	if ( p.dirKeys.has( key ) ) return;
	p.dirKeys.add( key );
	p.dirs.push( _n.x, _n.y, _n.z );

}

// Точки объекта для проекций: весь объект, если он небольшой, иначе — вершины
// его пересекающихся треугольников. matrix переводит их в систему площадки.
function objectPoints( model, chunk, objectId, tris, matrix ) {

	const pos = chunk.geometry.attributes.position.array;
	const index = chunk.geometry.index.array;
	const o = model.objects;
	const out = [];
	const push = ( v ) => {

		_v.set( pos[ v * 3 ], pos[ v * 3 + 1 ], pos[ v * 3 + 2 ] );
		if ( matrix ) _v.applyMatrix4( matrix );
		out.push( _v.x, _v.y, _v.z );

	};

	if ( o.vCount[ objectId ] <= SMALL_OBJECT ) {

		const v0 = o.vStart[ objectId ];
		for ( let v = v0; v < v0 + o.vCount[ objectId ]; v ++ ) push( v );

	} else {

		for ( const t of tris ) for ( let k = 0; k < 3; k ++ ) push( index[ t * 3 + k ] );

	}

	return out;

}

function penetration( a, b, dirs ) {

	let best = Infinity;
	for ( let d = 0; d < dirs.length; d += 3 ) {

		const nx = dirs[ d ], ny = dirs[ d + 1 ], nz = dirs[ d + 2 ];
		let aMin = Infinity, aMax = - Infinity, bMin = Infinity, bMax = - Infinity;
		for ( let i = 0; i < a.length; i += 3 ) {

			const s = a[ i ] * nx + a[ i + 1 ] * ny + a[ i + 2 ] * nz;
			if ( s < aMin ) aMin = s; if ( s > aMax ) aMax = s;

		}

		for ( let i = 0; i < b.length; i += 3 ) {

			const s = b[ i ] * nx + b[ i + 1 ] * ny + b[ i + 2 ] * nz;
			if ( s < bMin ) bMin = s; if ( s > bMax ) bMax = s;

		}

		const overlap = Math.max( 0, Math.min( aMax - bMin, bMax - aMin ) );
		if ( overlap < best ) best = overlap;
		if ( best === 0 ) break;

	}

	return best === Infinity ? 0 : best;

}

const tick = () => new Promise( ( r ) => setTimeout( r, 0 ) );

// Возвращает все пары объектов с пересекающимися треугольниками (включая касания).
// Фильтрация по допуску делается отдельно — её можно менять без пересчёта.
export async function findClashes( siteModels, scaffoldModels, { onProgress = () => {} } = {} ) {

	const pairs = new Map();
	const seg = new Line3();
	const tasks = [];
	const bA = new Box3(), bS = new Box3();
	for ( const a of scaffoldModels ) {

		if ( ! a.visible ) continue;
		for ( const ac of a.chunks ) {

			chunkBox( a, ac, bA );
			for ( const s of siteModels ) {

				if ( ! s.visible ) continue;
				for ( const sc of s.chunks ) if ( chunkBox( s, sc, bS ).intersectsBox( bA ) ) tasks.push( [ a, ac, s, sc ] );

			}

		}

	}

	let done = 0;
	for ( const [ a, ac, s, sc ] of tasks ) {

		onProgress( done / Math.max( 1, tasks.length ), `Vorbereitung und Prüfung: Teil ${done + 1} von ${tasks.length}` );
		await tick();
		const sBvh = ensureBvh( sc );
		const aBvh = ensureBvh( ac );
		const toSite = new Matrix4().copy( s.matrix ).invert().multiply( a.matrix );
		const sIndex = sc.geometry.index.array, aIndex = ac.geometry.index.array;
		const scale = metersPerUnit( s );

		const taskPairs = [];
		sBvh.bvhcast( aBvh, toSite, {
			intersectsTriangles( t1, t2, i1, i2 ) {

				if ( ! t1.intersectsTriangle( t2, seg, true ) ) return false;
				const so = objectOfVertex( s.objects, sc, sIndex[ i1 * 3 ] );
				const ao = objectOfVertex( a.objects, ac, aIndex[ i2 * 3 ] );
				const key = `${s.id}:${so}|${a.id}:${ao}`;
				let p = pairs.get( key );
				if ( ! p ) {

					p = { site: s, siteObject: so, scaffold: a, scaffoldObject: ao, depth: 0, triPairs: 0, box: new Box3(),
						siteTris: new Set(), scafTris: new Set(), dirs: AXES.flat(), dirKeys: new Set( [ '200,0,0', '0,200,0', '0,0,200' ] ) };
					pairs.set( key, p );
					taskPairs.push( p );

				}

				p.triPairs ++;
				if ( p.siteTris.size < MAX_TRIS && ! p.siteTris.has( i1 ) ) {

					p.siteTris.add( i1 );
					addNormal( p, t1 );

				}

				if ( p.scafTris.size < MAX_TRIS && ! p.scafTris.has( i2 ) ) {

					p.scafTris.add( i2 );
					addNormal( p, t2 );

				}

				expandIntersection( p.box, t1, t2, seg );
				return false;

			},
		} );

		for ( const p of taskPairs ) {

			const sp = objectPoints( s, sc, p.siteObject, p.siteTris, null );
			const ap = objectPoints( a, ac, p.scaffoldObject, p.scafTris, toSite );
			p.depth = penetration( sp, ap, p.dirs ) * scale;
			p.siteTris = p.scafTris = p.dirs = p.dirKeys = null;

		}

		done ++;

	}

	onProgress( 1, 'Fertig' );

	// Перевод в координаты сцены и итоговые записи.
	const result = [];
	for ( const p of pairs.values() ) {

		const box = p.box.clone().applyMatrix4( p.site.matrix );
		// Резерв для вырожденных граней или контакта на пределе точности.
		if ( box.isEmpty() ) box.copy( objectBox( p.site, p.siteObject ) ).intersect( objectBox( p.scaffold, p.scaffoldObject ) );
		result.push( {
			site: p.site,
			siteObject: p.siteObject,
			scaffold: p.scaffold,
			scaffoldObject: p.scaffoldObject,
			depth: p.depth, // метры
			triPairs: p.triPairs,
			box,
			point: box.getCenter( new Vector3() ),
		} );

	}

	result.sort( ( x, y ) => y.depth - x.depth );
	return result;

}

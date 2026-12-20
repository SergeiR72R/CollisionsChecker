// Записи о столкновениях: то, что переживает повторную проверку и сохраняется в проект
// (номер, статус, комментарий, сохранённый вид).
//
// Запись привязана к паре объектов не по номеру в файле, а по «отпечатку»:
// число вершин, центр и размеры габарита каждого объекта в мировых координатах.
// Поэтому после новой выгрузки модели записи находят свои пары, а если элемент
// лесов передвинули — старая запись становится «Устранено».

import { Box3, Vector3 } from 'three';
import { objectBox } from './sceneModel.js';

export const STATUSES = [
	{ id: 'new', label: 'Neu', key: '1' },
	{ id: 'active', label: 'In Bearbeitung', key: '2' },
	{ id: 'fixed', label: 'Behoben', key: '3' },
	{ id: 'ok', label: 'Zulässig', key: '4' },
	{ id: 'gone', label: 'Entfallen', auto: true },
];

export const statusLabel = ( id ) => STATUSES.find( ( s ) => s.id === id )?.label || id;

const MATCH_MM = 30;

// Любое проникновение считается столкновением. Порог нужен только чтобы отличить
// касание (опора стоит на плите: глубина 0 с точностью до погрешности float32)
// от настоящего пересечения.
export const TOUCH_EPS = 0.0001; // м = 0,1 мм
export const isTouch = ( depth ) => ! ( depth >= TOUCH_EPS );

// Точность хранения не зависит от округления в интерфейсе и отчётах.
export function depthMm( depth ) {

	if ( isTouch( depth ) ) return 0;
	return depth < 0.001 ? Math.round( depth * 100000 ) / 100 : Math.round( depth * 1000 );

}

const _box = new Box3(), _c = new Vector3(), _s = new Vector3();
const r3 = ( v ) => Math.round( v * 1000 ) / 1000;

function objectSignature( model, objectId, sceneOrigin, cache ) {

	const key = `${model.id}:${objectId}`;
	const cached = cache?.get( key );
	if ( cached ) return cached;
	const sig = computeSignature( model, objectId, sceneOrigin );
	cache?.set( key, sig );
	return sig;

}

function computeSignature( model, objectId, sceneOrigin ) {

	objectBox( model, objectId, _box );
	_box.getCenter( _c );
	_box.getSize( _s );
	return {
		v: model.objects.vCount[ objectId ],
		c: [ r3( _c.x + sceneOrigin[ 0 ] ), r3( _c.y + sceneOrigin[ 1 ] ), r3( _c.z + sceneOrigin[ 2 ] ) ],
		s: [ r3( _s.x ), r3( _s.y ), r3( _s.z ) ],
	};

}

export function clashSignature( clash, sceneOrigin, cache ) {

	return {
		site: objectSignature( clash.site, clash.siteObject, sceneOrigin, cache ),
		scaffold: objectSignature( clash.scaffold, clash.scaffoldObject, sceneOrigin, cache ),
	};

}

// Индекс по центру элемента лесов: при повторной проверке крупных моделей
// достаточно посмотреть соседние ячейки, даже если у всех стоек одинаковое число вершин.
const cell = ( coord, delta = 0 ) => Math.floor( ( Math.round( coord * 1000 ) + delta ) / ( 2 * MATCH_MM ) );
const bucketKey = ( sig, x, y, z ) => `${sig.site.v}|${sig.scaffold.v}|${x},${y},${z}`;

function* nearby( buckets, sig ) {

	const [ x, y, z ] = sig.scaffold.c.map( coord => cell( coord, - MATCH_MM ) );
	// Интервал ±30 мм пересекает ровно две ячейки шириной 60 мм по каждой оси.
	for ( const i of [ x, x + 1 ] ) {

		for ( const j of [ y, y + 1 ] ) {

			for ( const k of [ z, z + 1 ] ) {

				const entries = buckets.get( bucketKey( sig, i, j, k ) );
				if ( entries ) yield* entries;

			}

		}

	}

}

// Сигнатуры округлены до мм. Целые расстояния исключают случайный выбор
// из равноудалённых вариантов на больших геодезических координатах.
function distanceSq( a, b ) {

	let sum = 0;
	for ( let k = 0; k < 3; k ++ ) {

		const dc = Math.round( ( a.c[ k ] - b.c[ k ] ) * 1000 );
		const ds = Math.round( ( a.s[ k ] - b.s[ k ] ) * 1000 );
		if ( Math.max( Math.abs( dc ), Math.abs( ds ) ) > MATCH_MM ) return Infinity;
		sum += dc * dc + ds * ds;

	}

	return sum;

}

function consider( map, from, to, score ) {

	const best = map.get( from );
	if ( ! best || score < best.score ) map.set( from, { score, match: to } );
	else if ( score === best.score ) best.match = null;

}

function fillFromClash( rec, clash, sceneOrigin ) {

	rec.live = clash;
	clash.record = rec;
	rec.depth = clash.depth;
	rec.point = [ r3( clash.point.x + sceneOrigin[ 0 ] ), r3( clash.point.y + sceneOrigin[ 1 ] ), r3( clash.point.z + sceneOrigin[ 2 ] ) ];
	rec.siteName = clash.site.objects.names[ clash.siteObject ];
	rec.scaffoldName = clash.scaffold.objects.names[ clash.scaffoldObject ];
	rec.siteModel = clash.site.name;
	rec.scaffoldModel = clash.scaffold.name;

}

// Сопоставляет результаты новой проверки с имеющимися записями.
// Меняет records на месте; возвращает сводку { matched, reopened, gone }.
export function mergeCheck( records, clashes, { sceneOrigin, now, models = [] } ) {

	const hidden = new Set( models.filter( m => ! m.visible ).map( m => `${m.role}:${m.name}` ) );
	const buckets = new Map();
	for ( const rec of records ) {

		rec.live = null;
		rec.skipped = hidden.has( `site:${rec.siteModel}` ) || hidden.has( `scaffold:${rec.scaffoldModel}` );
		if ( rec.skipped ) continue;
		const [ x, y, z ] = rec.sig.scaffold.c;
		const k = bucketKey( rec.sig, cell( x ), cell( y ), cell( z ) );
		if ( ! buckets.has( k ) ) buckets.set( k, [] );
		buckets.get( k ).push( rec );

	}

	const summary = { matched: 0, reopened: 0, gone: 0 };
	const byClash = new Map(), byRecord = new Map();
	const cache = new Map(); // крупный объект (плита, грунт) участвует во многих парах
	for ( const clash of clashes ) {

		clash.record = null;
		clash.sig = clashSignature( clash, sceneOrigin, cache );
		if ( ! buckets.size ) continue;
		for ( const rec of nearby( buckets, clash.sig ) ) {

			const a = distanceSq( rec.sig.scaffold, clash.sig.scaffold );
			if ( ! Number.isFinite( a ) ) continue;
			const b = distanceSq( rec.sig.site, clash.sig.site );
			if ( ! Number.isFinite( b ) ) continue;
			// Имена учитываем только при одинаковом расстоянии.
			const sameFiles = rec.siteModel === clash.site.name && rec.scaffoldModel === clash.scaffold.name;
			const sameNames = rec.siteName === clash.site.objects.names[ clash.siteObject ] && rec.scaffoldName === clash.scaffold.objects.names[ clash.scaffoldObject ];
			const score = a + b + ( sameFiles ? 0 : 0.5 ) + ( sameNames ? 0 : 0.25 );
			consider( byClash, clash, rec, score );
			consider( byRecord, rec, clash, score );

		}

	}

	// Переносим решения только между взаимно ближайшими однозначными парами.
	for ( const clash of clashes ) {

		const rec = byClash.get( clash )?.match;
		if ( ! rec || byRecord.get( rec ).match !== clash ) continue;
		fillFromClash( rec, clash, sceneOrigin );
		rec.sig = clash.sig;
		summary.matched ++;
		if ( rec.status === 'gone' ) {

			// Столкновение вернулось: статус «Исправлено» больше не верен.
			rec.status = rec.prevStatus && rec.prevStatus !== 'fixed' ? rec.prevStatus : 'new';
			rec.reopened = true;
			rec.updated = now;
			summary.reopened ++;

		}

	}

	for ( const rec of records ) {

		if ( rec.skipped || rec.live || rec.status === 'gone' ) continue;
		rec.prevStatus = rec.status;
		rec.status = 'gone';
		rec.updated = now;
		summary.gone ++;

	}

	return summary;

}

// Создаёт записи для найденных пересечений (и касаний, если includeTouches), у которых записи ещё нет.
// Возвращает следующий свободный номер.
export function createRecords( records, clashes, { includeTouches = false, sceneOrigin, now, nextNumber, markNew } ) {

	let created = 0;
	for ( const clash of clashes ) {

		if ( clash.record || ( ! includeTouches && isTouch( clash.depth ) ) ) continue;
		const rec = {
			id: nextNumber ++,
			sig: clash.sig || clashSignature( clash, sceneOrigin ),
			status: 'new',
			comment: '',
			view: null,
			created: now,
			updated: now,
			by: '',
			isNew: !! markNew,
		};
		fillFromClash( rec, clash, sceneOrigin );
		records.push( rec );
		created ++;

	}

	return { nextNumber, created };

}

const SAVED_FIELDS = [ 'id', 'sig', 'status', 'prevStatus', 'comment', 'view', 'depth', 'point', 'siteName', 'scaffoldName', 'siteModel', 'scaffoldModel', 'created', 'updated', 'by', 'reopened' ];

export function serializeRecord( rec ) {

	const out = {};
	for ( const k of SAVED_FIELDS ) if ( rec[ k ] !== undefined && rec[ k ] !== null && rec[ k ] !== '' && rec[ k ] !== false ) out[ k ] = rec[ k ];
	return out;

}

export function deserializeRecord( data ) {

	if ( ! data || typeof data.id !== 'number' || ! data.sig?.site || ! data.sig?.scaffold || ! Array.isArray( data.point ) ) throw new Error( 'Beschädigter Kollisionseintrag' );
	return {
		comment: '', view: null, by: '', depth: 0, siteName: '', scaffoldName: '', siteModel: '', scaffoldModel: '',
		...data,
		status: STATUSES.some( ( s ) => s.id === data.status ) ? data.status : 'new',
		live: null,
	};

}

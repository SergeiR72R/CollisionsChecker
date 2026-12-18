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

const MATCH_TOLERANCE = 0.03; // м

// Любое проникновение считается столкновением. Порог нужен только чтобы отличить
// касание (опора стоит на плите: глубина 0 с точностью до погрешности float32)
// от настоящего пересечения.
export const TOUCH_EPS = 0.0001; // м = 0,1 мм
export const isTouch = ( depth ) => ! ( depth >= TOUCH_EPS );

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

const near = ( a, b ) => Math.abs( a[ 0 ] - b[ 0 ] ) <= MATCH_TOLERANCE && Math.abs( a[ 1 ] - b[ 1 ] ) <= MATCH_TOLERANCE && Math.abs( a[ 2 ] - b[ 2 ] ) <= MATCH_TOLERANCE;
const sameObject = ( a, b ) => a.v === b.v && near( a.c, b.c ) && near( a.s, b.s );
const bucketKey = ( sig ) => `${sig.site.v}|${sig.scaffold.v}`;

function fillFromClash( rec, clash, sceneOrigin ) {

	rec.live = clash;
	clash.record = rec;
	rec.depth = r3( clash.depth );
	rec.point = [ r3( clash.point.x + sceneOrigin[ 0 ] ), r3( clash.point.y + sceneOrigin[ 1 ] ), r3( clash.point.z + sceneOrigin[ 2 ] ) ];
	rec.siteName = clash.site.objects.names[ clash.siteObject ];
	rec.scaffoldName = clash.scaffold.objects.names[ clash.scaffoldObject ];
	rec.siteModel = clash.site.name;
	rec.scaffoldModel = clash.scaffold.name;

}

// Сопоставляет результаты новой проверки с имеющимися записями.
// Меняет records на месте; возвращает сводку { matched, reopened, gone }.
export function mergeCheck( records, clashes, { sceneOrigin, now } ) {

	const buckets = new Map();
	for ( const rec of records ) {

		rec.live = null;
		const k = bucketKey( rec.sig );
		if ( ! buckets.has( k ) ) buckets.set( k, [] );
		buckets.get( k ).push( rec );

	}

	const summary = { matched: 0, reopened: 0, gone: 0 };
	const cache = new Map(); // крупный объект (плита, грунт) участвует во многих парах
	for ( const clash of clashes ) {

		clash.record = null;
		clash.sig = clashSignature( clash, sceneOrigin, cache );
		const candidates = buckets.get( bucketKey( clash.sig ) );
		if ( ! candidates ) continue;
		const rec = candidates.find( ( r ) => ! r.live && sameObject( r.sig.site, clash.sig.site ) && sameObject( r.sig.scaffold, clash.sig.scaffold ) );
		if ( ! rec ) continue;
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

		if ( rec.live || rec.status === 'gone' ) continue;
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

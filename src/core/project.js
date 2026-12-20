// Файл проекта: всё, что нужно коллеге, чтобы продолжить работу, кроме самих моделей.
// Модели (FBX, STL) в проект не входят — они лежат рядом на общем диске,
// и при открытии проекта программа просит указать их.

import { serializeRecord, deserializeRecord } from './records.js';

export const PROJECT_EXTENSION = '.clash.json';
const APP = 'CollisionsChecker';
const VERSION = 1;

export function buildProject( state ) {

	return {
		app: APP,
		version: VERSION,
		saved: new Date().toISOString(),
		savedBy: state.user || '',
		title: state.title || '',
		settings: { ...state.settings },
		models: [ ...state.models, ...( state.pending || [] ) ].map( ( m ) => ( {
			name: m.name,
			role: m.role,
			fileSize: m.fileSize || 0,
			visible: m.visible,
			placement: m.placement ? { ...m.placement } : null,
		} ) ),
		nextNumber: state.nextNumber,
		lastCheck: state.lastCheck,
		records: state.records.map( serializeRecord ),
	};

}

export function parseProject( text ) {

	let data;
	try {

		data = JSON.parse( text );

	} catch {

		throw new Error( 'Die Datei ist kein Projekt: kein gültiges JSON.' );

	}

	if ( ! data || data.app !== APP ) throw new Error( 'Die Datei ist kein Projekt dieses Programms.' );
	if ( data.version > VERSION ) throw new Error( 'Das Projekt wurde mit einer neueren Programmversion gespeichert. Bitte die Programmdatei aktualisieren.' );
	if ( ! Array.isArray( data.models ) || ! Array.isArray( data.records ) ) throw new Error( 'Projekt beschädigt: Modell- oder Kollisionsliste fehlt.' );
	const records = data.records.map( deserializeRecord );
	const maxId = records.reduce( ( m, r ) => Math.max( m, r.id ), 0 );
	return {
		title: String( data.title || '' ),
		saved: data.saved || null,
		savedBy: String( data.savedBy || '' ),
		settings: data.settings && typeof data.settings === 'object' ? data.settings : {},
		models: data.models.map( ( m ) => ( {
			name: String( m.name ),
			role: m.role === 'scaffold' ? 'scaffold' : 'site',
			fileSize: Number( m.fileSize ) || 0,
			visible: m.visible !== false,
			placement: m.placement && typeof m.placement === 'object' ? m.placement : null,
		} ) ),
		nextNumber: Math.max( Number( data.nextNumber ) || 1, maxId + 1 ),
		lastCheck: data.lastCheck || null,
		records,
	};

}

// Отчёт: самодостаточная HTML-страница со снимками (печатается в PDF из браузера)
// и таблица CSV для Excel. Язык отчёта — немецкий.

import { statusLabel, depthMm, isTouch } from './records.js';

const esc = ( s ) => String( s ?? '' ).replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } )[ c ] );
const fmt = ( v ) => v.toLocaleString( 'de-DE', { minimumFractionDigits: 3, maximumFractionDigits: 3 } );
const date = ( iso ) => iso ? new Date( iso ).toLocaleString( 'de-DE', { dateStyle: 'short', timeStyle: 'short' } ) : '';

const STATUS_COLORS = { new: '#d64545', active: '#ef7c00', fixed: '#81b71a', ok: '#8a94a0', gone: '#035081' };
const DEFAULT_TITLE = 'Kollisionsbericht Gerüst';

// rows: [{ rec, image }] — image может отсутствовать. logo — data URI логотипа или пусто.
// Возвращает массив кусков HTML: при тысяче снимков одна склеенная строка
// заняла бы лишнюю сотню мегабайт, а Blob из кусков собирается без копирования.
export function buildHtmlReport( { title, scaffoldName, user, models, rows, total, logo } ) {

	const counts = {};
	for ( const { rec } of rows ) counts[ rec.status ] = ( counts[ rec.status ] || 0 ) + 1;
	const summary = Object.entries( counts ).map( ( [ s, n ] ) => `<span class="chip" style="--c:${STATUS_COLORS[ s ]}">${esc( statusLabel( s ) )}: ${n}</span>` ).join( ' ' );
	const modelRows = models.map( ( m ) => `<tr><th>${m.role === 'site' ? 'Bestandsmodell' : 'Gerüstmodell'}</th><td>${esc( m.name )}</td></tr>` ).join( '' );
	const card = ( { rec, image } ) => `
<section class="card">
	<div class="head"><span class="num">Nr. ${rec.id}</span><span class="chip" style="--c:${STATUS_COLORS[ rec.status ]}">${esc( statusLabel( rec.status ) )}</span><span class="depth">${! isTouch( rec.depth ) ? `Eindringtiefe ≈ ${depthMm( rec.depth ).toLocaleString( 'de-DE' )} mm` : ''}</span></div>
	<div class="body">
		${image ? `<img src="${image}" alt="Ansicht Kollision Nr. ${rec.id}">` : ''}
		<table>
			<tr><th>Bestandsobjekt</th><td>${esc( rec.siteName )}</td></tr>
			<tr><th>Gerüstelement</th><td>${esc( rec.scaffoldName )}</td></tr>
			<tr><th>Punkt, m</th><td>X ${fmt( rec.point[ 0 ] )} · Y ${fmt( rec.point[ 1 ] )} · Z ${fmt( rec.point[ 2 ] )}</td></tr>
			${rec.comment ? `<tr><th>Kommentar</th><td>${esc( rec.comment )}</td></tr>` : ''}
			${rec.by || rec.updated !== rec.created ? `<tr><th>Geändert</th><td>${esc( rec.by )} ${esc( date( rec.updated ) )}</td></tr>` : ''}
		</table>
	</div>
</section>`;

	const head = `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${esc( [ title || DEFAULT_TITLE, scaffoldName ].filter( Boolean ).join( ' – ' ) )}</title>
<style>
body{font:13px/1.45 "Segoe UI",system-ui,sans-serif;color:#1c2b39;margin:0;background:#f5f5f5}
.page{max-width:1000px;margin:0 auto;padding:24px;background:#fff}
.top{display:flex;align-items:flex-start;justify-content:space-between;gap:20px;margin-bottom:6px}
.top img{height:42px}
h1{font-size:22px;color:#035081;text-transform:uppercase;letter-spacing:.04em;margin:0 0 4px;border-left:6px solid #9dc43b;padding-left:12px}
.sub{font-size:16px;font-weight:600;color:#1c2b39;margin:2px 0 4px 18px}
.meta{color:#6d6d6d;margin:0 0 16px 18px}
table{border-collapse:collapse;width:100%}
th{text-align:left;color:#6d6d6d;font-weight:400;width:150px;vertical-align:top;padding:3px 10px 3px 0}
td{padding:3px 0;word-break:break-word;vertical-align:top}
.chip{display:inline-block;padding:1px 9px;border-radius:10px;background:var(--c);color:#fff;font-size:12px}
.card{border:1px solid #dfdfdf;border-radius:6px;margin:14px 0;overflow:hidden;break-inside:avoid}
.head{display:flex;gap:10px;align-items:center;background:#f5f5f5;padding:7px 12px}
.num{font-weight:700;color:#035081;font-size:15px}
.depth{margin-left:auto;color:#d64545;font-weight:600}
.body{display:flex;gap:14px;padding:12px}
.body table{flex:1;align-self:flex-start}
.body img{width:48%;border-radius:4px;border:1px solid #dfdfdf;align-self:flex-start}
@media print{body{background:#fff}.page{padding:0}}
</style></head><body><div class="page">
<div class="top"><div><h1>${esc( title || DEFAULT_TITLE )}</h1>
${scaffoldName ? `<p class="sub">Gerüst: ${esc( scaffoldName )}</p>` : ''}
<p class="meta">Erstellt am ${esc( date( new Date().toISOString() ) )}${user ? ` · ${esc( user )}` : ''}</p></div>
${logo ? `<img src="${logo}" alt="promaintain">` : ''}</div>
<table style="margin-bottom:10px">${modelRows}</table>
<p>Kollisionen im Bericht: <b>${rows.length}</b>${total !== rows.length ? ` von ${total} (aktueller Filter)` : ''}. ${summary}</p>
`;
	return [ head, ...rows.map( card ), '\n</div></body></html>' ];

}

export function buildCsv( records ) {

	// Имена объектов приходят из файлов моделей: значение, начинающееся с = + - @,
	// Excel принял бы за формулу — такие ячейки экранируются апострофом.
	const cell = ( v ) => {

		let s = String( v ?? '' );
		if ( /^[=+\-@\t\r]/.test( s ) ) s = `'${s}`;
		return `"${s.replace( /"/g, '""' )}"`;

	};

	const num = ( v ) => String( v ).replace( '.', ',' );
	const head = [ 'Nr.', 'Status', 'Eindringtiefe, mm', 'Bestandsobjekt', 'Gerüstelement', 'X, m', 'Y, m', 'Z, m', 'Kommentar', 'Geändert von', 'Geändert am', 'Bestandsmodell', 'Gerüstmodell' ];
	const lines = [ head.map( cell ).join( ';' ) ];
	for ( const r of records ) {

		lines.push( [
			r.id, cell( statusLabel( r.status ) ), num( depthMm( r.depth ) ), cell( r.siteName ), cell( r.scaffoldName ),
			num( r.point[ 0 ] ), num( r.point[ 1 ] ), num( r.point[ 2 ] ), cell( r.comment ), cell( r.by ), cell( date( r.updated ) ), cell( r.siteModel ), cell( r.scaffoldModel ),
		].join( ';' ) );

	}

	return '\ufeff' + lines.join( '\r\n' );

}

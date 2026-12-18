// Отчёт: самодостаточная HTML-страница со снимками (печатается в PDF из браузера)
// и таблица CSV для Excel.

import { statusLabel } from './records.js';

const esc = ( s ) => String( s ?? '' ).replace( /[&<>"]/g, ( c ) => ( { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } )[ c ] );
const fmt = ( v ) => v.toLocaleString( 'ru-RU', { minimumFractionDigits: 3, maximumFractionDigits: 3 } );
const date = ( iso ) => iso ? new Date( iso ).toLocaleString( 'ru-RU', { dateStyle: 'short', timeStyle: 'short' } ) : '';

const STATUS_COLORS = { new: '#d64545', active: '#ef7c00', fixed: '#81b71a', ok: '#8a94a0', gone: '#035081' };

// rows: [{ rec, image }] — image может отсутствовать.
export function buildHtmlReport( { title, user, models, tolerance, rows, total, imagesLimit } ) {

	const counts = {};
	for ( const { rec } of rows ) counts[ rec.status ] = ( counts[ rec.status ] || 0 ) + 1;
	const summary = Object.entries( counts ).map( ( [ s, n ] ) => `<span class="chip" style="--c:${STATUS_COLORS[ s ]}">${esc( statusLabel( s ) )}: ${n}</span>` ).join( ' ' );
	const modelRows = models.map( ( m ) => `<tr><td>${m.role === 'site' ? 'Площадка' : 'Леса'}</td><td>${esc( m.name )}</td></tr>` ).join( '' );
	const cards = rows.map( ( { rec, image } ) => `
<section class="card">
	<div class="head"><span class="num">№${rec.id}</span><span class="chip" style="--c:${STATUS_COLORS[ rec.status ]}">${esc( statusLabel( rec.status ) )}</span><span class="depth">${rec.depth ? `глубина ≈ ${Math.round( rec.depth * 1000 )} мм` : ''}</span></div>
	<div class="body">
		${image ? `<img src="${image}" alt="Вид столкновения №${rec.id}">` : ''}
		<table>
			<tr><th>Объект площадки</th><td>${esc( rec.siteName )}</td></tr>
			<tr><th>Элемент лесов</th><td>${esc( rec.scaffoldName )}</td></tr>
			<tr><th>Точка, м</th><td>X ${fmt( rec.point[ 0 ] )} · Y ${fmt( rec.point[ 1 ] )} · Z ${fmt( rec.point[ 2 ] )}</td></tr>
			${rec.comment ? `<tr><th>Комментарий</th><td>${esc( rec.comment )}</td></tr>` : ''}
			${rec.by || rec.updated !== rec.created ? `<tr><th>Изменено</th><td>${esc( rec.by )} ${esc( date( rec.updated ) )}</td></tr>` : ''}
		</table>
	</div>
</section>` ).join( '' );

	return `<!DOCTYPE html>
<html lang="ru"><head><meta charset="utf-8"><title>${esc( title || 'Отчёт о столкновениях лесов' )}</title>
<style>
body{font:13px/1.45 "Segoe UI",system-ui,sans-serif;color:#1c2b39;margin:0;background:#f5f5f5}
.page{max-width:1000px;margin:0 auto;padding:24px;background:#fff}
h1{font-size:22px;color:#035081;text-transform:uppercase;letter-spacing:.04em;margin:0 0 4px;border-left:6px solid #9dc43b;padding-left:12px}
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
.note{color:#a35a00}
@media print{body{background:#fff}.page{padding:0}}
</style></head><body><div class="page">
<h1>${esc( title || 'Отчёт о столкновениях лесов' )}</h1>
<p class="meta">Сформирован ${esc( date( new Date().toISOString() ) )}${user ? ` · ${esc( user )}` : ''} · допуск ${tolerance} мм</p>
<table style="margin-bottom:10px">${modelRows}</table>
<p>В отчёте столкновений: <b>${rows.length}</b>${total !== rows.length ? ` из ${total} (по текущему фильтру)` : ''}. ${summary}</p>
${imagesLimit && rows.length > imagesLimit ? `<p class="note">Снимки сделаны для первых ${imagesLimit} столкновений. Чтобы получить снимки остальных, сузьте фильтр и сформируйте отчёт ещё раз.</p>` : ''}
${cards}
</div></body></html>`;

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
	const head = [ '№', 'Статус', 'Глубина, мм', 'Объект площадки', 'Элемент лесов', 'X, м', 'Y, м', 'Z, м', 'Комментарий', 'Кто изменил', 'Когда', 'Файл площадки', 'Файл лесов' ];
	const lines = [ head.map( cell ).join( ';' ) ];
	for ( const r of records ) {

		lines.push( [
			r.id, cell( statusLabel( r.status ) ), Math.round( ( r.depth || 0 ) * 1000 ), cell( r.siteName ), cell( r.scaffoldName ),
			num( r.point[ 0 ] ), num( r.point[ 1 ] ), num( r.point[ 2 ] ), cell( r.comment ), cell( r.by ), cell( date( r.updated ) ), cell( r.siteModel ), cell( r.scaffoldModel ),
		].join( ';' ) );

	}

	return '\ufeff' + lines.join( '\r\n' );

}

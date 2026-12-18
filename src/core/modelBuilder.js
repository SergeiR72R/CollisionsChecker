// Собирает геометрию модели в несколько крупных «кусков» (chunks).
// Каждый кусок — одна сетка для видеокарты, поэтому даже сотни тысяч объектов
// рисуются десятками вызовов отрисовки. Объекты внутри куска лежат подряд,
// так что по номеру вершины или треугольника объект находится двоичным поиском.
//
// Координаты принимаются в двойной точности (единицы файла) и сохраняются
// во float32 относительно localOrigin — так большие геодезические координаты
// не теряют точность.

class Grow {

	constructor( Type, capacity ) {

		this.Type = Type;
		this.a = new Type( capacity );
		this.n = 0;

	}

	reserve( extra ) {

		const need = this.n + extra;
		if ( need <= this.a.length ) return;
		let cap = this.a.length * 2;
		while ( cap < need ) cap *= 2;
		const b = new this.Type( cap );
		b.set( this.a.subarray( 0, this.n ) );
		this.a = b;

	}

	trimmed() {

		return this.a.slice( 0, this.n );

	}

}

export class ModelBuilder {

	constructor( { maxChunkVertices = 2_000_000 } = {} ) {

		this.maxChunkVertices = maxChunkVertices;
		this.localOrigin = null;
		this.chunks = [];
		this.names = [];
		this.objChunk = [];
		this.objVStart = [];
		this.objVCount = [];
		this.objIStart = [];
		this.objICount = [];
		this.min = [ Infinity, Infinity, Infinity ];
		this.max = [ - Infinity, - Infinity, - Infinity ];
		this.cur = null;

	}

	_newChunk() {

		this._closeChunk();
		this.cur = {
			pos: new Grow( Float32Array, 3 * 65536 ),
			col: new Grow( Uint8Array, 3 * 65536 ),
			idx: new Grow( Uint32Array, 3 * 65536 ),
			objStart: this.names.length,
		};

	}

	_closeChunk() {

		const c = this.cur;
		if ( ! c ) return;
		if ( c.idx.n > 0 ) {

			this.chunks.push( {
				positions: c.pos.trimmed(),
				colors: c.col.trimmed(),
				index: c.idx.trimmed(),
				objStart: c.objStart,
				objEnd: this.names.length,
			} );

		}

		this.cur = null;

	}

	// positions: x,y,z,... в единицах файла (двойная точность);
	// indices: тройки индексов вершин этого объекта; color: [r,g,b] 0..1.
	addObject( name, color, positions, indices ) {

		const vCount = positions.length / 3;
		if ( vCount === 0 || indices.length < 3 ) return - 1;
		if ( this.localOrigin === null ) {

			this.localOrigin = [ Math.round( positions[ 0 ] ), Math.round( positions[ 1 ] ), Math.round( positions[ 2 ] ) ];

		}

		if ( ! this.cur || ( this.cur.pos.n / 3 + vCount > this.maxChunkVertices && this.cur.pos.n > 0 ) ) this._newChunk();
		const c = this.cur;
		const [ ox, oy, oz ] = this.localOrigin;
		const vStart = c.pos.n / 3;
		c.pos.reserve( vCount * 3 );
		c.col.reserve( vCount * 3 );
		const pa = c.pos.a, ca = c.col.a, min = this.min, max = this.max;
		const r = Math.round( color[ 0 ] * 255 ), g = Math.round( color[ 1 ] * 255 ), b = Math.round( color[ 2 ] * 255 );
		let p = c.pos.n;
		for ( let i = 0; i < positions.length; i += 3 ) {

			const x = positions[ i ] - ox, y = positions[ i + 1 ] - oy, z = positions[ i + 2 ] - oz;
			pa[ p ] = x; pa[ p + 1 ] = y; pa[ p + 2 ] = z;
			ca[ p ] = r; ca[ p + 1 ] = g; ca[ p + 2 ] = b;
			p += 3;
			if ( x < min[ 0 ] ) min[ 0 ] = x; if ( x > max[ 0 ] ) max[ 0 ] = x;
			if ( y < min[ 1 ] ) min[ 1 ] = y; if ( y > max[ 1 ] ) max[ 1 ] = y;
			if ( z < min[ 2 ] ) min[ 2 ] = z; if ( z > max[ 2 ] ) max[ 2 ] = z;

		}

		c.pos.n = p;
		c.col.n = p;

		const iStart = c.idx.n;
		const triCount = Math.floor( indices.length / 3 );
		c.idx.reserve( triCount * 3 );
		const ia = c.idx.a;
		let q = c.idx.n;
		for ( let i = 0; i < triCount * 3; i ++ ) {

			const v = indices[ i ];
			if ( v >= vCount ) throw new Error( `Punktindex ${v} außerhalb des Bereichs im Objekt „${name}“` );
			ia[ q ++ ] = vStart + v;

		}

		c.idx.n = q;

		this.names.push( name );
		this.objChunk.push( this.chunks.length );
		this.objVStart.push( vStart );
		this.objVCount.push( vCount );
		this.objIStart.push( iStart );
		this.objICount.push( triCount * 3 );
		return this.names.length - 1;

	}

	finish() {

		this._closeChunk();
		return {
			chunks: this.chunks,
			objects: {
				count: this.names.length,
				names: this.names,
				chunk: Uint32Array.from( this.objChunk ),
				vStart: Uint32Array.from( this.objVStart ),
				vCount: Uint32Array.from( this.objVCount ),
				iStart: Uint32Array.from( this.objIStart ),
				iCount: Uint32Array.from( this.objICount ),
			},
			localOrigin: this.localOrigin || [ 0, 0, 0 ],
			bbox: { min: this.min, max: this.max },
		};

	}

}

// Номер объекта по номеру вершины внутри куска (двоичный поиск).
export function objectOfVertex( objects, chunk, v ) {

	let lo = chunk.objStart, hi = chunk.objEnd - 1;
	const vs = objects.vStart;
	while ( lo < hi ) {

		const mid = ( lo + hi + 1 ) >> 1;
		if ( vs[ mid ] <= v ) lo = mid; else hi = mid - 1;

	}

	return lo;

}

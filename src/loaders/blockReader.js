// Чтение большого файла кусками: файл никогда не загружается в память целиком.
// source — любой объект с полем size и методом slice(a, b) → Blob (File, Blob).

export class BlockReader {
	constructor( source, blockSize = 32 * 1024 * 1024 ) {

		this.source = source;
		this.size = source.size;
		this.blockSize = blockSize;
		this.base = 0;
		this.u8 = new Uint8Array( 0 );
		this.dv = new DataView( this.u8.buffer );

	}

	// Гарантирует, что диапазон [start, end) лежит в текущем блоке.
	// Возвращает { u8, dv, base }: абсолютная позиция p → индекс p - base.
	async view( start, end ) {

		if ( end > this.size ) throw new Error( 'Datei abgeschnitten oder beschädigt (Lesen über das Dateiende hinaus)' );
		if ( start >= this.base && end <= this.base + this.u8.length ) return this;
		const len = Math.min( this.size - start, Math.max( end - start, this.blockSize ) );
		const buf = await this.source.slice( start, start + len ).arrayBuffer();
		this.base = start;
		this.u8 = new Uint8Array( buf );
		this.dv = new DataView( buf );
		return this;

	}

	// Отдельная копия диапазона, не затрагивающая текущий блок.
	async bytes( start, end ) {

		if ( start >= this.base && end <= this.base + this.u8.length ) {

			return this.u8.subarray( start - this.base, end - this.base );

		}

		return new Uint8Array( await this.source.slice( start, end ).arrayBuffer() );

	}

}

// Сборка в один файл dist/CollisionsChecker.html: открывается двойным щелчком,
// без установки и без интернета (все библиотеки встроены).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join( dirname( fileURLToPath( import.meta.url ) ), '..' );
const pkg = JSON.parse( readFileSync( join( root, 'package.json' ), 'utf8' ) );
const result = await build( {
	entryPoints: [ join( root, 'src/main.js' ) ],
	bundle: true,
	format: 'iife',
	minify: true,
	write: false,
	target: 'es2020',
	legalComments: 'none',
	define: { __VERSION__: JSON.stringify( pkg.version ) },
} );
const js = result.outputFiles[ 0 ].text.replace( /<\/script/gi, '<\\/script' );
const css = readFileSync( join( root, 'src/styles.css' ), 'utf8' );
const dataUri = ( f ) => `data:image/png;base64,${readFileSync( join( root, 'src/assets', f ) ).toString( 'base64' )}`;
const logo = dataUri( 'logo-pm.png' );
const html = readFileSync( join( root, 'src/index.html' ), 'utf8' )
	.replace( '/*STYLE*/', () => css )
	.replace( '/*LOGO*/', () => logo )
	.replace( '/*FAVICON*/', () => dataUri( 'favicon-32.png' ) )
	.replace( '/*SCRIPT*/', () => js );
mkdirSync( join( root, 'dist' ), { recursive: true } );
writeFileSync( join( root, 'dist/CollisionsChecker.html' ), html );
console.log( `dist/CollisionsChecker.html — ${( html.length / 1024 ).toFixed( 0 )} КБ` );

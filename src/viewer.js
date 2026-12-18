// 3D-просмотр: сцена Z-вверх, навигация мышью, обрезка по границам лесов,
// подсветка пары столкновения с затенением остальной модели, выбор объекта щелчком.
// Кадр перерисовывается только при изменениях.

import {
	WebGLRenderer, Scene, PerspectiveCamera, Color, HemisphereLight, DirectionalLight,
	Mesh, MeshLambertMaterial, MeshBasicMaterial, DoubleSide, Box3, Vector3, Raycaster, Vector2, Sphere,
	BufferGeometry, Float32BufferAttribute, LineSegments, LineBasicMaterial, Group, Plane,
} from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { acceleratedRaycast } from 'three-mesh-bvh';
import { ensureBvh, modelBox, objectBox, objectGeometry } from './core/sceneModel.js';
import { objectOfVertex } from './core/modelBuilder.js';

Mesh.prototype.raycast = acceleratedRaycast;

export const PAIR_COLORS = { site: '#e5393a', scaffold: '#1e88e5' };
const DEFAULT_DIRECTION = new Vector3( 1, - 1.2, 0.9 );

export class Viewer {

	constructor( container, { onPick } = {} ) {

		this.container = container;
		this.onPick = onPick || ( () => {} );
		this.renderer = new WebGLRenderer( { antialias: true, logarithmicDepthBuffer: true, preserveDrawingBuffer: true } );
		this.renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
		container.appendChild( this.renderer.domElement );

		this.scene = new Scene();
		this.scene.background = new Color( 0xeef1f4 );
		this.camera = new PerspectiveCamera( 50, 1, 0.05, 1e6 );
		this.camera.up.set( 0, 0, 1 );
		this.camera.position.set( 30, - 30, 25 );

		this.scene.add( new HemisphereLight( 0xffffff, 0x707a85, 1.6 ) );
		this.sun = new DirectionalLight( 0xffffff, 1.4 );
		this.scene.add( this.sun, this.sun.target );

		this.controls = new OrbitControls( this.camera, this.renderer.domElement );
		this.controls.screenSpacePanning = true;
		this.controls.zoomToCursor = true;
		this.controls.addEventListener( 'change', () => this.requestRender() );

		this.models = new Map(); // id → { model, group, meshes }
		this.highlight = new Group();
		this.scene.add( this.highlight );

		this.materials = {
			site: new MeshLambertMaterial( { vertexColors: true, flatShading: true, side: DoubleSide } ),
			// Модели — в цветах из файла; по желанию пользователя — одним выбранным цветом.
			scaffold: new MeshLambertMaterial( { vertexColors: true, flatShading: true, side: DoubleSide } ),
			siteTint: new MeshLambertMaterial( { flatShading: true, side: DoubleSide } ),
			scaffoldTint: new MeshLambertMaterial( { flatShading: true, side: DoubleSide } ),
			ghost: new MeshBasicMaterial( { color: 0x8793a0, transparent: true, opacity: 0.1, depthWrite: false, side: DoubleSide } ),
		};

		this.roleColors = { site: null, scaffold: null }; // null — цвета из файла
		this.clipBox = null;
		this.display = 'dim'; // 'normal' | 'dim' | 'pair'
		this.hasSelection = false;

		this._needsRender = true;
		this._resize();
		new ResizeObserver( () => this._resize() ).observe( container );
		this._setupPicking();
		const loop = () => {

			requestAnimationFrame( loop );
			if ( this._needsRender ) this.renderNow();

		};

		loop();

	}

	requestRender() {

		this._needsRender = true;

	}

	renderNow() {

		this._needsRender = false;
		this.sun.position.copy( this.camera.position ).add( new Vector3( 10, - 5, 20 ) );
		this.sun.target.position.copy( this.controls.target );
		this.renderer.render( this.scene, this.camera );

	}

	_resize() {

		const w = this.container.clientWidth || 1, h = this.container.clientHeight || 1;
		this.renderer.setSize( w, h );
		this.camera.aspect = w / h;
		this.camera.updateProjectionMatrix();
		this.requestRender();

	}

	// ---------- модели ----------

	addModel( model ) {

		const group = new Group();
		group.matrixAutoUpdate = false;
		const meshes = model.chunks.map( ( c, k ) => {

			const mesh = new Mesh( c.geometry, this.materials[ model.role ] );
			mesh.userData = { model, chunk: k };
			group.add( mesh );
			return mesh;

		} );
		this.scene.add( group );
		this.models.set( model.id, { model, group, meshes } );
		this.syncModel( model );

	}

	removeModel( model ) {

		const e = this.models.get( model.id );
		if ( ! e ) return;
		this.scene.remove( e.group );
		for ( const c of model.chunks ) c.geometry.dispose();
		this.models.delete( model.id );
		this.clearHighlight();

	}

	syncModel( model ) {

		const e = this.models.get( model.id );
		if ( ! e ) return;
		e.group.matrix.copy( model.matrix );
		e.group.matrixWorldNeedsUpdate = true;
		this._applyDisplay();

	}

	sceneBox() {

		const box = new Box3();
		for ( const { model } of this.models.values() ) if ( model.visible ) box.union( modelBox( model ) );
		return box;

	}

	// ---------- обрезка ----------

	// box — границы в координатах сцены или null (без обрезки).
	setClipBox( box ) {

		this.clipBox = box ? box.clone() : null;
		if ( ! box ) this.renderer.clippingPlanes = [];
		else {

			const { min, max } = box;
			this.renderer.clippingPlanes = [
				new Plane( new Vector3( 1, 0, 0 ), - min.x ), new Plane( new Vector3( - 1, 0, 0 ), max.x ),
				new Plane( new Vector3( 0, 1, 0 ), - min.y ), new Plane( new Vector3( 0, - 1, 0 ), max.y ),
				new Plane( new Vector3( 0, 0, 1 ), - min.z ), new Plane( new Vector3( 0, 0, - 1 ), max.z ),
			];

		}

		this.requestRender();

	}

	visibleBox() {

		const box = this.sceneBox();
		return this.clipBox && ! box.isEmpty() ? box.intersect( this.clipBox ) : box;

	}

	// ---------- камера ----------

	frameAll() {

		const box = this.visibleBox();
		if ( ! box.isEmpty() ) this.frameBox( box, DEFAULT_DIRECTION );

	}

	// Камера на габарит; направление взгляда сохраняется, если не задано.
	frameBox( box, direction ) {

		const sphere = box.getBoundingSphere( new Sphere() );
		const r = Math.max( sphere.radius, 0.5 );
		const dir = direction ? direction.clone().normalize() : this.camera.position.clone().sub( this.controls.target ).normalize();
		const dist = r / Math.sin( ( this.camera.fov * Math.PI / 180 ) / 2 ) * 1.1;
		this.controls.target.copy( sphere.center );
		this.camera.position.copy( sphere.center ).addScaledVector( dir, dist );
		this._updateRange();
		this.controls.update();
		this.requestRender();

	}

	_updateRange() {

		const dist = this.camera.position.distanceTo( this.controls.target );
		const all = this.visibleBox();
		const radius = all.isEmpty() ? 100 : all.getBoundingSphere( new Sphere() ).radius;
		this.camera.near = Math.max( 0.01, dist / 1000 );
		this.camera.far = Math.max( dist * 100, radius * 4 );
		this.camera.updateProjectionMatrix();

	}

	getView() {

		return { position: this.camera.position.toArray(), target: this.controls.target.toArray() };

	}

	setView( v ) {

		this.camera.position.fromArray( v.position );
		this.controls.target.fromArray( v.target );
		this._updateRange();
		this.controls.update();
		this.requestRender();

	}

	// ---------- подсветка ----------

	// color — '#rrggbb' или null (цвета из файла).
	setRoleColor( role, color ) {

		this.roleColors[ role ] = color || null;
		if ( color ) this.materials[ `${role}Tint` ].color.set( color );
		this._applyDisplay();

	}

	setDisplay( mode ) {

		this.display = mode;
		this._applyDisplay();

	}

	_applyDisplay() {

		const mode = this.hasSelection ? this.display : 'normal';
		for ( const { model, group, meshes } of this.models.values() ) {

			group.visible = model.visible && mode !== 'pair';
			const own = this.roleColors[ model.role ] ? this.materials[ `${model.role}Tint` ] : this.materials[ model.role ];
			const mat = mode === 'dim' ? this.materials.ghost : own;
			for ( const m of meshes ) m.material = mat;

		}

		this.requestRender();

	}

	_objectMesh( model, objectId, color ) {

		const g = objectGeometry( model, objectId );
		const box = objectBox( model, objectId );
		// Габариты задаём сами: пересчёт по общему буферу позиций был бы дорогим.
		g.boundingSphere = box.clone().applyMatrix4( model.matrix.clone().invert() ).getBoundingSphere( new Sphere() );
		// Та же геометрия рисуется поверх исходной: глубина совпадает побитно,
		// а сравнение «меньше или равно» и порядок отрисовки дают победу подсветке.
		const mat = new MeshLambertMaterial( { color, flatShading: true, side: DoubleSide } );
		const mesh = new Mesh( g, mat );
		mesh.renderOrder = 1;
		mesh.matrixAutoUpdate = false;
		mesh.matrix.copy( model.matrix );
		mesh.raycast = () => {};
		return mesh;

	}

	clearHighlight() {

		for ( const m of [ ...this.highlight.children ] ) {

			m.geometry.dispose();
			m.material.dispose();
			this.highlight.remove( m );

		}

		this.hasSelection = false;
		this._applyDisplay();

	}

	// Показывает столкновение. clash — найденная пара (с моделями) или null,
	// если известна только точка (проект открыт, а проверка ещё не запускалась).
	// view — сохранённый вид; keepCamera — не трогать камеру.
	showClash( { clash, point, size = 0.5 }, { view, keepCamera } = {} ) {

		this.clearHighlight();
		if ( clash ) {

			this.highlight.add( this._objectMesh( clash.site, clash.siteObject, PAIR_COLORS.site ) );
			this.highlight.add( this._objectMesh( clash.scaffold, clash.scaffoldObject, PAIR_COLORS.scaffold ) );

		}

		this.highlight.add( this._marker( point, Math.max( 0.2, size * 0.6 ) ) );
		this.hasSelection = !! clash;
		this._applyDisplay();
		if ( view ) this.setView( view );
		else if ( ! keepCamera ) {

			const box = new Box3().setFromCenterAndSize( point, new Vector3( 1, 1, 1 ).multiplyScalar( Math.max( 2.5, size * 3 ) ) );
			this.frameBox( box, DEFAULT_DIRECTION );

		}

	}

	_marker( p, s ) {

		const g = new BufferGeometry();
		g.setAttribute( 'position', new Float32BufferAttribute( [
			p.x - s, p.y, p.z, p.x + s, p.y, p.z,
			p.x, p.y - s, p.z, p.x, p.y + s, p.z,
			p.x, p.y, p.z - s, p.x, p.y, p.z + s ], 3 ) );
		const line = new LineSegments( g, new LineBasicMaterial( { color: 0xd500f9, depthTest: false, clippingPlanes: [] } ) );
		line.renderOrder = 10;
		line.raycast = () => {};
		return line;

	}

	// Снимок текущего вида: JPEG заданной ширины (для отчёта).
	capture( width = 720, quality = 0.75 ) {

		this.renderNow();
		const src = this.renderer.domElement;
		const canvas = document.createElement( 'canvas' );
		canvas.width = width;
		canvas.height = Math.round( width * src.height / src.width );
		canvas.getContext( '2d' ).drawImage( src, 0, 0, canvas.width, canvas.height );
		return canvas.toDataURL( 'image/jpeg', quality );

	}

	// ---------- выбор объекта ----------

	_setupPicking() {

		const el = this.renderer.domElement;
		let down = null;
		el.addEventListener( 'pointerdown', ( e ) => {

			down = [ e.clientX, e.clientY ];

		} );
		el.addEventListener( 'pointerup', ( e ) => {

			if ( ! down || Math.hypot( e.clientX - down[ 0 ], e.clientY - down[ 1 ] ) > 4 || e.button !== 0 ) return;
			this.onPick( this.pick( e.clientX, e.clientY ) );

		} );
		el.addEventListener( 'dblclick', ( e ) => {

			const hit = this.pick( e.clientX, e.clientY );
			if ( hit ) {

				this.controls.target.copy( hit.point );
				this.controls.update();
				this.requestRender();

			}

		} );

	}

	pick( clientX, clientY ) {

		const rect = this.renderer.domElement.getBoundingClientRect();
		const ndc = new Vector2( ( clientX - rect.left ) / rect.width * 2 - 1, - ( clientY - rect.top ) / rect.height * 2 + 1 );
		const ray = new Raycaster();
		ray.setFromCamera( ndc, this.camera );
		ray.firstHitOnly = true;
		if ( this.clipBox ) {

			// Обрезанная часть модели не должна ловить щелчки: луч начинается на входе в область.
			if ( ! this.clipBox.containsPoint( ray.ray.origin ) ) {

				const entry = ray.ray.intersectBox( this.clipBox, new Vector3() );
				if ( ! entry ) return null;
				ray.ray.origin.copy( entry ).addScaledVector( ray.ray.direction, 1e-4 );

			}

		}

		const meshes = [];
		for ( const { model, group, meshes: ms } of this.models.values() ) {

			if ( ! model.visible || ! group.visible ) continue;
			for ( const m of ms ) {

				ensureBvh( model.chunks[ m.userData.chunk ] );
				meshes.push( m );

			}

		}

		const hits = ray.intersectObjects( meshes, false );
		if ( ! hits.length ) return null;
		const h = hits[ 0 ];
		if ( this.clipBox && ! this.clipBox.clone().expandByScalar( 1e-3 ).containsPoint( h.point ) ) return null;
		const { model, chunk } = h.object.userData;
		const c = model.chunks[ chunk ];
		const v = c.geometry.index.array[ h.faceIndex * 3 ];
		return { model, objectId: objectOfVertex( model.objects, c, v ), point: h.point.clone() };

	}

}

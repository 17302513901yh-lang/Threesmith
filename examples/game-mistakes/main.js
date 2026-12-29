import * as THREE from 'three';

// A small runner that looks finished: D runs, Space takes the coin. It loads, the console is clean and the review
// gives 100/100. But the runner moves per frame (twice as fast on a 120 Hz screen), and taking the coin answers late
// and almost invisibly. See docs/games.md.
const renderer = new THREE.WebGLRenderer( { antialias: true } );
renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.domElement.setAttribute( 'aria-label', 'A small runner game' );
renderer.domElement.setAttribute( 'role', 'img' );
document.body.appendChild( renderer.domElement );

const scene = new THREE.Scene();
scene.background = new THREE.Color( 0x31465c );

const camera = new THREE.PerspectiveCamera( 50, window.innerWidth / window.innerHeight, 0.1, 100 );
camera.position.set( 0, 3, 13 );
camera.lookAt( 0, 1, 0 );

const sun = new THREE.DirectionalLight( 0xffffff, 1 );
sun.position.set( 4, 6, 5 );
scene.add( sun, new THREE.HemisphereLight( 0x8fb4ff, 0x203040, 0.6 ) );

function box( name, size, color, x, y, z = 0 ) {

	const mesh = new THREE.Mesh( new THREE.BoxGeometry( ...size ), new THREE.MeshStandardMaterial( { color } ) );
	mesh.name = name;
	mesh.position.set( x, y, z );
	scene.add( mesh );
	return mesh;

}

box( 'Ground', [ 40, 1, 12 ], 0x7a5a46, 0, - 0.5 );
box( 'House', [ 3, 3, 3 ], 0x9c6b52, 5, 1.5, - 3 );
const runner = box( 'Runner', [ 0.8, 1.4, 0.8 ], 0x3fa7a0, - 4, 0.7 );
const coin = box( 'Coin', [ 0.3, 0.3, 0.1 ], 0xffd75e, 1.5, 1 );

const keys = new Set();
let takenAt = null;
window.addEventListener( 'keydown', ( event ) => {

	keys.add( event.code );
	if ( event.code === 'Space' && takenAt === null ) takenAt = performance.now();

} );
window.addEventListener( 'keyup', ( event ) => keys.delete( event.code ) );
window.addEventListener( 'resize', () => {

	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize( window.innerWidth, window.innerHeight );

} );

renderer.setAnimationLoop( ( time ) => {

	if ( keys.has( 'KeyD' ) ) runner.position.x += 0.06;
	if ( takenAt !== null && time - takenAt > 250 ) coin.visible = false;
	renderer.render( scene, camera );

} );

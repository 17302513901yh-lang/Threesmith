import * as THREE from 'three';

// examples/game-mistakes with its three mistakes fixed: the runner moves per second, the coin answers in the frame of
// the key with a burst and a sound, and the light, colours and camera follow reference.jpg. See docs/games.md.
const renderer = new THREE.WebGLRenderer( { antialias: true } );
renderer.setPixelRatio( Math.min( window.devicePixelRatio, 2 ) );
renderer.setSize( window.innerWidth, window.innerHeight );
renderer.domElement.setAttribute( 'aria-label', 'A small runner game' );
renderer.domElement.setAttribute( 'role', 'img' );
document.body.appendChild( renderer.domElement );

const scene = new THREE.Scene();
scene.background = new THREE.Color( 0xf2b27a );

const camera = new THREE.PerspectiveCamera( 50, window.innerWidth / window.innerHeight, 0.1, 100 );
camera.position.set( 0, 2.6, 9 );
camera.lookAt( 0, 1, 0 );

const sun = new THREE.DirectionalLight( 0xffd9a8, 3.5 );
sun.position.set( 4, 6, 5 );
scene.add( sun, new THREE.HemisphereLight( 0xffe2c4, 0x8a5a44, 1.6 ) );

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

const burst = new THREE.Mesh( new THREE.RingGeometry( 0.7, 1, 32 ), new THREE.MeshBasicMaterial( { color: 0xfff1b8, transparent: true } ) );
burst.name = 'Burst';
burst.position.copy( coin.position );
burst.visible = false;
scene.add( burst );

const audio = new AudioContext();
function chime() {

	const tone = audio.createOscillator();
	const volume = audio.createGain();
	tone.frequency.value = 880;
	volume.gain.setValueAtTime( 0.2, audio.currentTime );
	volume.gain.exponentialRampToValueAtTime( 0.001, audio.currentTime + 0.25 );
	tone.connect( volume ).connect( audio.destination );
	tone.start();
	tone.stop( audio.currentTime + 0.25 );

}

const timer = new THREE.Timer();
const keys = new Set();
let takenAt = null;
window.addEventListener( 'keydown', ( event ) => {

	keys.add( event.code );
	if ( event.code === 'Space' && takenAt === null ) {

		takenAt = performance.now();
		coin.visible = false;
		audio.resume();
		chime();

	}

} );
window.addEventListener( 'keyup', ( event ) => keys.delete( event.code ) );
window.addEventListener( 'resize', () => {

	camera.aspect = window.innerWidth / window.innerHeight;
	camera.updateProjectionMatrix();
	renderer.setSize( window.innerWidth, window.innerHeight );

} );

renderer.setAnimationLoop( ( time ) => {

	timer.update( time );
	if ( keys.has( 'KeyD' ) ) runner.position.x += 3.6 * timer.getDelta();
	const age = takenAt === null ? 1 : Math.max( 0, time - takenAt ) / 300;
	burst.visible = age < 1;
	burst.scale.setScalar( 0.6 + 1.4 * age );
	burst.material.opacity = Math.max( 0, 1 - age );
	renderer.render( scene, camera );

} );

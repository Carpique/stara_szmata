import GUI from 'lil-gui';
import {
  CanvasTexture, CircleGeometry, Color, DirectionalLight, HemisphereLight, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, SRGBColorSpace, WebGPURenderer,
} from 'three/webgpu';
import { Avatar } from './Avatar';
import { Fabric, FABRIC_MATERIALS, FIXED_DT, type FabricOptions } from './Fabric';
import { BODY } from './pose/body';
import { measureLimbs, measurePlacement, PoseSolver } from './pose/PoseSolver';
import { PoseClip } from './pose/recording';

const AVATAR_SCREEN_HEIGHT = 0.5; // of the window's height
const GROUND_SCREEN_HEIGHT = 0.2; // up from the window's bottom
const MAX_SUBSTEPS = 4; // per frame; beyond it the scene runs slower instead of piling up work

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const startButton = $<HTMLButtonElement>('start');

const settings: FabricOptions & { speed: number; stats: boolean } = {
  material: 'silk',
  color: '#c0304a',
  width: 1.4,
  length: 1.2,
  dropHeight: 2.35,
  spacing: 0.03,
  speed: 1,
  stats: false,
};

main().catch((e: unknown) => {
  console.error(e);
  startButton.hidden = true;
  $('overlay').hidden = false;
  $('message').textContent = `Can't start: ${e instanceof Error ? e.message : String(e)}`;
});

async function main() {
  if (!navigator.gpu) throw new Error('this browser has no WebGPU. Use a current Chrome, Edge or Safari.');

  const response = await fetch(`${import.meta.env.BASE_URL}pose/control-tutorial.json`);
  if (!response.ok) throw new Error(`the pose recording didn't load (${response.status})`);
  const clip = new PoseClip(await response.json());

  const renderer = new WebGPURenderer({ canvas: $<HTMLCanvasElement>('view'), antialias: true });
  await renderer.init();
  renderer.shadowMap.enabled = true;
  const scene = createScene();
  const camera = new PerspectiveCamera(30, 1, 0.1, 50);
  placeCamera(camera);
  const resize = () => {
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  resize();
  addEventListener('resize', resize);

  const solver = new PoseSolver(measureLimbs(clip), measurePlacement(clip));
  solver.update(clip.sample(0), 0);
  const fabric = await Fabric.create(renderer, scene);
  const avatar = new Avatar(fabric.world, solver);
  scene.add(avatar.object);

  let started = false;
  let paused = false;
  let clipTime = 0;
  let owed = 0; // s of simulation still to run
  let last = performance.now();

  const setPaused = (value: boolean) => {
    paused = value;
    $('paused').hidden = !paused;
  };
  const drop = () => {
    if (!started) return;
    fabric.drop(settings);
    setPaused(false);
  };

  createPanel(fabric, drop);
  setUpKeys({ drop, togglePause: () => started && setPaused(!paused) });
  startButton.addEventListener('click', () => {
    started = true;
    $('overlay').hidden = true;
    startButton.blur();
    drop();
  });

  const showStats = createStats(fabric);
  renderer.setAnimationLoop((now: number) => {
    const elapsed = Math.max(0, (now - last) / 1000);
    last = now;
    if (started && !paused) {
      owed += elapsed;
      const due = Math.floor(owed / FIXED_DT);
      const substeps = Math.min(due, MAX_SUBSTEPS);
      owed = due > MAX_SUBSTEPS ? 0 : owed - substeps * FIXED_DT;
      if (substeps > 0) {
        const dt = substeps * FIXED_DT;
        clipTime += dt * settings.speed;
        solver.update(clip.sample(clipTime), dt);
        avatar.sync();
        fabric.step(substeps);
      }
    }
    renderer.render(scene, camera);
    showStats(elapsed);
  });

  startButton.textContent = 'Start';
  startButton.disabled = false;
  startButton.focus();
  $('message').textContent = 'Space: pause · Enter: drop a new fabric';

  if (import.meta.env.DEV) {
    Object.assign(window, { __fabrics: { fabric, solver, clip, camera, settings, get clipTime() { return clipTime; }, get paused() { return paused; } } });
  }
}

function createScene() {
  const scene = new Scene();
  scene.background = new Color(0x000000);
  scene.add(new HemisphereLight(0xffffff, 0x303038, 1.6));
  const sun = new DirectionalLight(0xffffff, 2.6);
  sun.position.set(2, 4.5, 3.5);
  sun.target.position.set(0, 0.9, 0);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.normalBias = 0.02;
  Object.assign(sun.shadow.camera, { left: -2, right: 2, top: 2, bottom: -2, near: 1, far: 10 });
  scene.add(sun, sun.target);

  // a faint pool of light, so that the ground can be told from the void
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const glow = ctx.createRadialGradient(128, 128, 0, 128, 128, 128);
  glow.addColorStop(0, '#262626');
  glow.addColorStop(1, '#000');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 256, 256);
  const texture = new CanvasTexture(canvas);
  texture.colorSpace = SRGBColorSpace;
  const ground = new Mesh(new CircleGeometry(1.8, 64), new MeshBasicMaterial({ map: texture }));
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.002;
  scene.add(ground);
  return scene;
}

/** Level, looking straight ahead, so that heights in the avatar's plane (z = 0) map linearly to the window's height. */
function placeCamera(camera: PerspectiveCamera) {
  const visible = BODY.height / AVATAR_SCREEN_HEIGHT;
  camera.position.set(0, visible * (0.5 - GROUND_SCREEN_HEIGHT), visible / 2 / Math.tan((camera.fov * Math.PI) / 360));
}

function createPanel(fabric: Fabric, drop: () => void) {
  const gui = new GUI({ container: $('settings'), title: 'Settings' });
  gui.add(settings, 'material', FABRIC_MATERIALS).name('Fabric').onChange(() => fabric.setMaterial(settings.material));
  gui.addColor(settings, 'color').name('Colour').onChange(() => fabric.setColor(settings.color));
  gui.add(settings, 'width', 0.6, 2, 0.1).name('Width (m)').onFinishChange(drop);
  gui.add(settings, 'length', 0.6, 2, 0.1).name('Length (m)').onFinishChange(drop);
  gui.add(settings, 'spacing', { 'Coarse (4 cm)': 0.04, 'Medium (3 cm)': 0.03, 'Fine (2.2 cm)': 0.022 }).name('Detail').onChange(drop);
  gui.add(settings, 'dropHeight', 2.2, 2.7, 0.05).name('Drop height (m)').onFinishChange(drop);
  gui.add(settings, 'speed', 0, 1.5, 0.05).name('Motion speed');
  gui.add(settings, 'stats').name('Show stats').onChange((on: boolean) => { $('stats').hidden = !on; });
  gui.add({ drop }, 'drop').name('Drop new fabric (Enter)');
  gui.close();

  const button = $<HTMLButtonElement>('fullscreen');
  button.addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch((e: unknown) => console.warn('No full screen:', e));
  });
}

/** Space and Enter belong to the scene wherever the focus is, except on the start button and in text fields. */
function setUpKeys(on: { drop: () => void; togglePause: () => void }) {
  const isOurs = (e: KeyboardEvent) => {
    if (e.code !== 'Space' && e.code !== 'Enter' && e.code !== 'NumpadEnter') return false;
    const target = e.target;
    if (target === startButton) return false;
    return !(target instanceof HTMLInputElement && target.type !== 'checkbox' && target.type !== 'range');
  };
  addEventListener('keydown', (e) => {
    if (!isOurs(e)) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;
    if (e.code === 'Space') on.togglePause();
    else on.drop();
  }, true);
  // a focused button is pressed when Space is released
  addEventListener('keyup', (e) => { if (isOurs(e)) e.preventDefault(); }, true);
}

function createStats(fabric: Fabric) {
  let frames = 0;
  let time = 0;
  return (elapsed: number) => {
    frames++;
    time += elapsed;
    if (time < 0.5) return;
    if (settings.stats) $('stats').textContent = `${Math.round(frames / time)} fps · ${fabric.vertexCount.toLocaleString('en')} points`;
    frames = time = 0;
  };
}

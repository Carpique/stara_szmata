import GUI from 'lil-gui';
import {
  CanvasTexture, CircleGeometry, Color, DirectionalLight, HemisphereLight, Mesh, MeshBasicMaterial, PerspectiveCamera, Scene, SRGBColorSpace, WebGPURenderer,
} from 'three/webgpu';
import { Avatar, type Character } from './Avatar';
import { AvatarPicker, loadMiniatures } from './AvatarPicker';
import type { AvatarId } from './avatars';
import { CameraPose } from './camera/CameraPose';
import { Fabric, FABRIC_MATERIALS, SEARCH_DISTANCE, SELF_COLLISION, STEP_RATES, type FabricOptions, type SimulationOptions } from './Fabric';
import { BODY } from './pose/body';
import { GpuShare } from './GpuShare';
import { ClipPose } from './pose/ClipPose';
import { SessionLog } from './SessionLog';
import { PoseSolver } from './pose/PoseSolver';
import { PoseClip } from './pose/recording';
import { loadVrm } from './vrm/loadVrm';
import { VrmAvatar } from './vrm/VrmAvatar';

const AVATAR_SCREEN_HEIGHT = 0.5; // of the window's height
const GROUND_SCREEN_HEIGHT = 0.2; // up from the window's bottom
const HINT = 'Space: pause · Enter: drop a new fabric';
const STEP_BACK = 'Step back until the camera sees you';
const MOVES = { Camera: 'camera', Recorded: 'recording' } as const;
const MAX_BATCH = 1 / 30; // s of simulation to run at a time

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const CLIP_SMOOTHING = 0.06; // s
const CAMERA_SMOOTHING = 0.015; // the poses are smoothed already, and lag shows

const settings: FabricOptions & SimulationOptions & { avatar: AvatarId; moves: (typeof MOVES)[keyof typeof MOVES]; showCapsules: boolean; speed: number; mirror: boolean; showCamera: boolean; stats: boolean } = {
  avatar: 'plain',
  moves: 'camera',
  showCapsules: false,
  material: 'denim',
  color: '#c0304a',
  width: 2.8,
  length: 2.4,
  dropHeight: 2.35,
  spacing: 0.05,
  selfCollision: 'off',
  searchDistance: SEARCH_DISTANCE.max,
  stepRate: 120,
  speed: 1,
  mirror: true,
  showCamera: true,
  stats: false,
};

main().catch((e: unknown) => {
  console.error(e);
  $('choice').hidden = $('wait').hidden = $('tools').hidden = true;
  $('title-page').hidden = false;
  $('message').textContent = `Can't start: ${e instanceof Error ? e.message : String(e)}`;
});

async function main() {
  if (!navigator.gpu) throw new Error('this browser has no WebGPU. Use a current Chrome, Edge or Safari.');

  const miniatures = loadMiniatures(); // meanwhile
  const response = await fetch(`${import.meta.env.BASE_URL}pose/control-tutorial.json`);
  if (!response.ok) throw new Error(`the pose recording didn't load (${response.status})`);
  const clip = new PoseClip(await response.json());

  const renderer = new WebGPURenderer({ canvas: $<HTMLCanvasElement>('view'), antialias: true });
  await renderer.init();
  renderer.shadowMap.enabled = true;
  const scene = createScene();
  const camera = new PerspectiveCamera(30, 1, 0.1, 50);
  placeCamera(camera);
  let redraw = false; // paused, the scene is only drawn when something about it changes
  const resize = () => {
    redraw = true;
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setSize(innerWidth, innerHeight, false);
    camera.aspect = innerWidth / innerHeight;
    camera.updateProjectionMatrix();
  };
  resize();
  addEventListener('resize', resize);

  const moves = new ClipPose(clip);
  const fabric = await Fabric.create(renderer, scene, settings);
  const avatars = new Map<string, Character>(); // those that were used already
  const getAvatar = async (name: AvatarId) => {
    let found = avatars.get(name);
    if (!found) {
      found = name === 'plain'
        ? new Avatar(new PoseSolver(moves.at(0)))
        : new VrmAvatar(await loadVrm(`${import.meta.env.BASE_URL}avatars/${name}.vrm`), moves.at(0));
      avatars.set(name, found);
    }
    return found;
  };
  let avatar = await getAvatar(settings.avatar); // the plain body needs no loading; it isn't seen on the title page
  avatar.moveTo(fabric.world);
  scene.add(avatar.object);

  let mode: 'recording' | 'camera' | null = null; // null: the title page is on the screen
  let cam: CameraPose | null = null;
  let cameraRequest = 0; // counts them: a camera that starts after the next one isn't wanted any more
  let cameraStarting = false;
  let trouble = ''; // why there is no camera
  let paused = false;
  let clipTime = 0;
  let owed = 0; // s of simulation still to run
  let last = performance.now();
  const gpu = new GpuShare(fabric.world.device!.queue);
  const setUpShare = () => gpu.setStep(fabric.dt * 1000, Math.max(1, Math.round(MAX_BATCH / fabric.dt)));
  setUpShare();
  const log = new SessionLog();
  const done = { substeps: 0, ms: 0 }; // by the GPU since the stats were last shown
  gpu.onDone = (substeps, ms) => {
    log.batch(substeps, ms);
    done.substeps += substeps;
    done.ms += ms;
  };
  setInterval(() => { if (log.active && !paused) fabric.state().then((s) => log.second(s), console.warn); }, 1000);
  const video = $<HTMLVideoElement>('camera');

  const setPaused = (value: boolean) => {
    if (value === paused) return;
    paused = value;
    redraw = true;
    log.event(paused ? 'pause' : 'continue');
    cam?.setPaused(paused).catch((e: unknown) => {
      console.error(e);
      useRecording(e instanceof Error ? e.message : String(e));
    });
    $('paused').hidden = !paused;
  };
  const drop = () => {
    if (!mode) return;
    log.event(`drop ${JSON.stringify(settings)}`);
    fabric.drop(settings, avatar.solver.joints.headHigh); // the head leans out over the hips, and is what the fabric lands on
    setPaused(false);
  };
  const restart = async () => {
    try {
      if (!(await fabric.restart(settings))) return;
      avatar.moveTo(fabric.world);
      setUpShare();
      owed = 0;
      drop();
    } catch (e) {
      console.error(e);
      showTitle(e instanceof Error ? e.message : String(e));
    }
  };
  const showCapsules = () => { if (avatar instanceof VrmAvatar) avatar.showCapsules(settings.showCapsules); };
  /** Swaps the avatar, and starts if the title page is on the screen. */
  const chooseAvatar = async (name: AvatarId) => {
    if (!mode) $('wait').hidden = false;
    const before = settings.avatar;
    settings.avatar = name;
    let next: Character;
    try {
      next = await getAvatar(name);
    } catch (e) {
      console.error(e);
      if (name !== settings.avatar) return;
      settings.avatar = before;
      showTitle(`The avatar didn't load: ${e instanceof Error ? e.message : String(e)}`);
      return;
    }
    if (name !== settings.avatar) return; // another one was chosen in the meantime
    if (next !== avatar) {
      avatar.leave(fabric.world);
      scene.remove(avatar.object);
      const { smoothing } = avatar.solver;
      avatar = next;
      showCapsules();
      avatar.solver.smoothing = smoothing;
      avatar.solver.update(cam ? cam.pose.at(performance.now() / 1000) : moves.at(clipTime), 1); // long enough to get there
      avatar.draw();
      avatar.moveTo(fabric.world);
      scene.add(avatar.object);
      redraw = true;
    }
    picker.setCurrent(name);
    if (!mode) begin();
    else drop();
  };
  const picker = new AvatarPicker(chooseAvatar);

  /** Starts with the recorded moves, at once; the camera takes over when it is ready. */
  const begin = () => {
    clipTime = 0;
    owed = 0;
    avatar.object.visible = true;
    $('title-page').hidden = true;
    $('tools').hidden = false;
    useRecording();
    drop();
    if (settings.moves === 'camera') void useCamera();
  };
  const stopCamera = () => {
    cameraRequest++;
    cameraStarting = false;
    cam?.stop();
    cam = null;
  };
  /** `why`: the camera was wanted, but there is none. */
  const useRecording = (why = '') => {
    stopCamera();
    mode = 'recording';
    trouble = why;
    avatar.solver.smoothing = CLIP_SMOOTHING;
  };
  const useCamera = async () => {
    stopCamera();
    trouble = '';
    const request = cameraRequest;
    cameraStarting = true;
    try {
      const started = await CameraPose.start(video, () => useRecording('The camera stopped.'));
      if (request !== cameraRequest) {
        started.stop();
        return;
      }
      cameraStarting = false;
      cam = started;
      mode = 'camera';
      avatar.solver.smoothing = CAMERA_SMOOTHING;
      if (paused) await cam.setPaused(true);
    } catch (e) {
      if (request !== cameraRequest) return;
      console.error(e);
      useRecording(e instanceof Error ? e.message : String(e));
    }
  };
  const changeMoves = () => {
    if (!mode) return;
    if (settings.moves === 'camera') void useCamera();
    else useRecording();
  };
  const showTitle = (message = HINT) => {
    stopCamera();
    mode = null;
    trouble = '';
    setPaused(false);
    fabric.destroy();
    avatar.object.visible = false;
    $('message').textContent = message;
    $('title-page').hidden = false;
    $('tools').hidden = true;
    $('wait').hidden = true;
    picker.reset();
  };

  createPanel(fabric, { drop, restart, showTitle, changeMoves, showCapsules, changed: () => { redraw = true; } }, {
    start: () => log.begin({
      mode, settings: { ...settings }, canvas: [renderer.domElement.width, renderer.domElement.height], pixelRatio: devicePixelRatio, fixedDt: fabric.dt, browser: navigator.userAgent,
    }),
    save: () => log.save(),
  });
  $('drop').addEventListener('click', (e) => {
    drop();
    if (e.detail) $('drop').blur(); // clicked, not pressed with a key
  });
  setUpKeys({ drop, togglePause: () => mode && setPaused(!paused) });
  // another app or window, or another tab; it stays paused until Space is pressed
  const pauseWhenAway = () => { if (mode) setPaused(true); };
  addEventListener('blur', () => { if (!cameraStarting) pauseWhenAway(); }); // the browser asking for the camera isn't away
  document.addEventListener('visibilitychange', () => { if (document.hidden) pauseWhenAway(); });

  const showStats = createStats(fabric, () => cam, done);
  renderer.setAnimationLoop((now: number) => {
    const elapsed = Math.max(0, (now - last) / 1000);
    last = now;
    if (paused && !redraw) return;
    redraw = false;
    if (mode && !paused) {
      let target = moves.at(clipTime);
      if (cam) {
        // in every frame: the avatar keeps up with the player even when the fabric can't
        cam.pose.mirror = settings.mirror;
        target = cam.pose.at(now / 1000);
        avatar.solver.update(target, Math.min(0.1, elapsed));
      }
      owed += elapsed;
      const due = Math.floor(owed / fabric.dt);
      const substeps = gpu.allow(due);
      if (substeps > 0) {
        // what can't be done now is dropped: the fabric slows down instead of piling up work
        owed = due > substeps ? 0 : owed - substeps * fabric.dt;
        if (!cam) {
          const dt = substeps * fabric.dt;
          clipTime += dt * settings.speed;
          target = moves.at(clipTime);
          avatar.solver.update(target, dt);
        }
      }
      if (log.active) log.frame([due, substeps, gpu.most, gpu.load, cam?.inferenceMs ?? 0, cam?.rate ?? 0, Number(cam?.tracking ?? false)], target);
      avatar.draw();
      if (substeps > 0) {
        avatar.collide();
        fabric.step(substeps);
        gpu.started(substeps);
      }
    }
    const notice = !mode ? '' : cam ? (cam.tracking ? '' : STEP_BACK) : cameraStarting ? 'Starting the camera…' : trouble;
    $('notice').hidden = !notice;
    if ($('notice').textContent !== notice) $('notice').textContent = notice;
    // the picture helps to find one's place; after that it is only in the way
    video.hidden = !cam || !mode || paused || (cam.tracking && !settings.showCamera);
    video.classList.toggle('mirrored', settings.mirror);
    renderer.render(scene, camera);
    showStats(elapsed);
  });
  await miniatures;
  showTitle();

  if (import.meta.env.DEV) {
    Object.assign(window, {
      __fabrics: {
        fabric, camera, get avatar() { return avatar; }, get solver() { return avatar.solver; }, settings, gpu,
        get cam() { return cam; }, get mode() { return mode; }, get clipTime() { return clipTime; }, get paused() { return paused; },
      },
    });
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

/** The button that drops a fabric looks like the fabric. */
function showColor() {
  $('cloth').style.fill = settings.color;
}

function createPanel(fabric: Fabric, { drop, restart, changeMoves, showCapsules, showTitle, changed }: { drop: () => void; restart: () => void; changeMoves: () => void; showCapsules: () => void; showTitle: () => void; changed: () => void }, log: { start: () => void; save: () => void }) {
  const gui = new GUI({ container: $('settings'), title: 'Settings' });
  gui.onChange(changed);
  gui.add(settings, 'moves', MOVES).name('Moves').onChange(changeMoves);
  gui.add(settings, 'showCapsules').name('Show what the fabric feels').onChange(showCapsules);
  gui.add(settings, 'material', FABRIC_MATERIALS).name('Fabric').onChange(() => fabric.setMaterial(settings.material));
  gui.addColor(settings, 'color').name('Colour').onChange(() => {
    fabric.setColor(settings.color);
    showColor();
  });
  showColor();
  gui.add(settings, 'width', 0.6, 3.6, 0.1).name('Width (m)').onFinishChange(drop);
  gui.add(settings, 'length', 0.6, 3.6, 0.1).name('Length (m)').onFinishChange(drop);
  const detail = {
    get cm() { return Math.round(settings.spacing * 100); },
    set cm(value) { settings.spacing = value / 100; },
  };
  gui.add(detail, 'cm', 3, 15, 1).name('Detail (cm, less is finer)').onFinishChange(drop);
  gui.add(settings, 'selfCollision', [...SELF_COLLISION]).name('Self-collision').onChange(restart);
  const search = {
    get mm() { return Math.round(settings.searchDistance * 10000) / 10; },
    set mm(value) { settings.searchDistance = value / 1000; },
  };
  gui.add(search, 'mm', SEARCH_DISTANCE.min * 1000, SEARCH_DISTANCE.max * 1000, 0.5).name('Collision distance (mm)').onFinishChange(restart);
  gui.add(settings, 'stepRate', STEP_RATES).name('Steps per second').onChange(restart);
  gui.add(settings, 'dropHeight', 2.2, 2.7, 0.05).name('Drop height (m)').onFinishChange(drop);
  gui.add(settings, 'speed', 0, 1.5, 0.05).name('Recording speed');
  gui.add(settings, 'mirror').name('Mirror the camera');
  gui.add(settings, 'showCamera').name('Show the camera');
  gui.add(settings, 'stats').name('Show stats').onChange((on: boolean) => { $('stats').hidden = !on; });
  gui.add({ drop }, 'drop').name('Drop new fabric (Enter)');
  gui.add({ showTitle: () => showTitle() }, 'showTitle').name('Title page');
  const logButton = gui.add({ log: () => {
    logging = !logging;
    logButton.name(logging ? '● Stop and save the log' : 'Record a log');
    if (logging) log.start();
    else log.save();
  } }, 'log').name('Record a log');
  let logging = false;
  gui.close();

  const button = $<HTMLButtonElement>('fullscreen');
  button.addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else document.documentElement.requestFullscreen().catch((e: unknown) => console.warn('No full screen:', e));
  });
}

/** Space and Enter belong to the scene wherever the focus is, except on the avatars' buttons and in text fields. */
function setUpKeys(on: { drop: () => void; togglePause: () => void }) {
  const isOurs = (e: KeyboardEvent) => {
    if (e.code !== 'Space' && e.code !== 'Enter' && e.code !== 'NumpadEnter') return false;
    const target = e.target;
    if (target instanceof Element && target.closest('.avatars')) return false;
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

function createStats(fabric: Fabric, cam: () => CameraPose | null, done: { substeps: number; ms: number }) {
  let frames = 0;
  let time = 0;
  return (elapsed: number) => {
    frames++;
    time += elapsed;
    if (time < 0.5) return;
    if (settings.stats) {
      const c = cam();
      const pose = c ? ` · ${c.rate} poses/s, ${Math.round(c.inferenceMs)} ms each` : '';
      // how fast time passes for the fabric: below 100% it can't keep up
      const steps = done.substeps ? ` · ${(done.ms / done.substeps).toFixed(1)} ms per step, ${Math.round((done.substeps * fabric.dt * 100) / time)}% speed` : '';
      $('stats').textContent = `${Math.round(frames / time)} fps · ${fabric.vertexCount.toLocaleString('en')} points${steps}${pose}`;
    }
    done.substeps = done.ms = 0;
    frames = time = 0;
  };
}

import { mkdirSync, writeFileSync } from 'node:fs';
import { Color, Euler, Mesh, SkinnedMesh, SRGBColorSpace, Vector3, type MeshStandardMaterial, type Object3D } from 'three';
import { Avatar } from '../src/Avatar';
import { AVATARS } from '../src/avatars';
import { restingPose } from '../src/pose/directions';
import { PoseSolver } from '../src/pose/PoseSolver';
import { VrmAvatar } from '../src/vrm/VrmAvatar';
import { decodePng, encodePng, type Picture } from './png';
import { readVrm } from './readVrm';

/**
 * The miniature's circle, px, and the picture around it, in circles: the page (style.css, .miniature) has the same
 * numbers. The circle touches the picture's bottom; the head may stick out of its upper half.
 */
const CIRCLE = 280;
const WIDTH = 1.2;
const HEIGHT = 1.3;
/** the page draws the border over this: the picture ends in the middle of it */
const INNER_RADIUS = 0.475;
/** how much of the head is above the circle, and the most room it takes, in circles */
const STICKS_OUT = 0.2;
const MOST = { width: 0.95, height: 1.0 };
const SAMPLES = 3; // per pixel, each way
const TURN = new Euler(0.06, 0.3, 0); // rad: seen a little from the side
const LIGHT = new Vector3(-0.4, 0.7, 0.75).normalize();

interface Corner {
  position: Vector3;
  normal: Vector3;
  u: number;
  v: number;
  head: boolean;
}
type Look = (u: number, v: number) => [number, number, number];

export async function makeMiniatures() {
  mkdirSync('public/miniatures', { recursive: true });
  for (const { id } of AVATARS) {
    let corners: Corner[];
    let look: Look;
    if (id === 'plain') {
      const avatar = new Avatar(new PoseSolver(restingPose()));
      corners = cornersOf(avatar.object, avatar.solver.joints.neck.y + 0.05);
      const { r, g, b } = ((avatar.object.children[0] as Mesh).material as MeshStandardMaterial).color.getRGB(new Color(), SRGBColorSpace);
      look = () => [r * 255, g * 255, b * 255];
    } else {
      const { model, picture } = await readVrm(`public/avatars/${id}.vrm`);
      new VrmAvatar(model, restingPose()); // takes the model out of its T-pose
      corners = cornersOf(model.scene, null);
      look = lookUp(decodePng(picture));
    }
    const png = encodePng(draw(corners, look));
    writeFileSync(`public/miniatures/${id}.png`, png);
    console.log(`${id}.png: ${Math.round(png.length / 1000)} kB`);
  }
}

/** The corners of all triangles, three by three; the head is what its bone moves or, without bones, what is above `headAbove`. */
function cornersOf(object: Object3D, headAbove: number | null) {
  object.updateMatrixWorld(true);
  const corners: Corner[] = [];
  object.traverse((mesh) => {
    // the capsules that show what the fabric feels are meshes too
    if (!(mesh instanceof Mesh) || (headAbove === null && !(mesh instanceof SkinnedMesh))) return;
    const { index, attributes: { position, normal, uv, skinIndex, skinWeight } } = mesh.geometry;
    const place = (i: number, off: number) => {
      const p = new Vector3().fromBufferAttribute(position, i).addScaledVector(new Vector3().fromBufferAttribute(normal, i), off);
      if (mesh instanceof SkinnedMesh) mesh.applyBoneTransform(i, p);
      return mesh.localToWorld(p);
    };
    const all = Array.from({ length: position.count }, (_, i): Corner => {
      const p = place(i, 0);
      let head = headAbove !== null && p.y > headAbove;
      if (mesh instanceof SkinnedMesh) {
        for (let k = 0; k < 4; k++) if (skinWeight.getComponent(i, k) > 0.5) head = /head/i.test(mesh.skeleton.bones[skinIndex.getComponent(i, k)].name);
      }
      return { position: p.clone(), normal: place(i, 0.001).sub(p).normalize(), u: uv.getX(i), v: uv.getY(i), head };
    });
    for (let i = 0; i < (index?.count ?? position.count); i++) corners.push(all[index ? index.getX(i) : i]);
  });
  return corners;
}

function draw(corners: Corner[], look: Look): Picture {
  const turned = new Map<Corner, Corner>();
  const seen = corners.map((c) => {
    if (!turned.has(c)) turned.set(c, { ...c, position: c.position.clone().applyEuler(TURN), normal: c.normal.clone().applyEuler(TURN) });
    return turned.get(c)!;
  });
  const head = [...turned.values()].filter((c) => c.head).map((c) => c.position);
  if (!head.length) throw new Error('the avatar has no head');
  const range = (axis: 'x' | 'y') => [Math.min(...head.map((p) => p[axis])), Math.max(...head.map((p) => p[axis]))];
  const [left, right] = range('x');
  const [bottom, top] = range('y');
  const scale = Math.min(MOST.width / (right - left), MOST.height / (top - bottom)); // circles per m
  const width = Math.round(WIDTH * CIRCLE);
  const height = Math.round(HEIGHT * CIRCLE);
  const [w, h, k] = [width * SAMPLES, height * SAMPLES, CIRCLE * SAMPLES];
  const toX = (x: number) => w / 2 + (x - (left + right) / 2) * scale * k;
  const toY = (y: number) => (HEIGHT - 1 - STICKS_OUT) * k + (top - y) * scale * k;

  const depth = new Float32Array(w * h).fill(-Infinity);
  const colors = new Uint8Array(w * h * 3);
  for (let t = 0; t < seen.length; t += 3) {
    const [a, b, c] = seen.slice(t, t + 3);
    const [ax, ay, bx, by, cx, cy] = [a, b, c].flatMap((p) => [toX(p.position.x), toY(p.position.y)]);
    const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if (area >= 0) continue; // seen from behind (y goes down here)
    for (let y = Math.max(0, Math.floor(Math.min(ay, by, cy))); y <= Math.min(h - 1, Math.max(ay, by, cy)); y++) {
      for (let x = Math.max(0, Math.floor(Math.min(ax, bx, cx))); x <= Math.min(w - 1, Math.max(ax, bx, cx)); x++) {
        const [px, py] = [x + 0.5, y + 0.5];
        const wb = ((px - ax) * (cy - ay) - (py - ay) * (cx - ax)) / area;
        const wc = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / area;
        const wa = 1 - wb - wc;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const z = wa * a.position.z + wb * b.position.z + wc * c.position.z;
        const at = y * w + x;
        if (z <= depth[at]) continue;
        depth[at] = z;
        _n.set(0, 0, 0).addScaledVector(a.normal, wa).addScaledVector(b.normal, wb).addScaledVector(c.normal, wc).normalize();
        const light = 0.62 + 0.45 * Math.max(0, _n.dot(LIGHT));
        look(wa * a.u + wb * b.u + wc * c.u, wa * a.v + wb * b.v + wc * c.v).forEach((v, i) => { colors[at * 3 + i] = Math.min(255, v * light); });
      }
    }
  }

  // below its middle, the circle cuts the picture off
  const inside = (x: number, y: number) => {
    const [dx, dy] = [(x + 0.5 - w / 2) / k, (y + 0.5) / k - (HEIGHT - 0.5)];
    return dy <= 0 ? Math.abs(dx) <= INNER_RADIUS || dy < -0.02 : Math.hypot(dx, dy) <= INNER_RADIUS;
  };
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const sum = [0, 0, 0];
      let n = 0;
      for (let s = 0; s < SAMPLES ** 2; s++) {
        const [sx, sy] = [x * SAMPLES + (s % SAMPLES), y * SAMPLES + Math.floor(s / SAMPLES)];
        const at = sy * w + sx;
        if (depth[at] === -Infinity || !inside(sx, sy)) continue;
        n++;
        for (let i = 0; i < 3; i++) sum[i] += colors[at * 3 + i];
      }
      if (n) data.set([...sum.map((v) => Math.round(v / n)), Math.round((255 * n) / SAMPLES ** 2)], (y * width + x) * 4);
    }
  }
  return { width, height, data };
}

const lookUp = ({ width, height, data }: Picture): Look => (u, v) => {
  const x = Math.min(width - 1, Math.floor((u - Math.floor(u)) * width));
  const y = Math.min(height - 1, Math.floor((v - Math.floor(v)) * height));
  const at = (y * width + x) * 4;
  return [data[at], data[at + 1], data[at + 2]];
};

const _n = new Vector3();

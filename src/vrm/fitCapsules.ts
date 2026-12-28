import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { Line3, SkinnedMesh, Vector3, type Object3D } from 'three';
import type { Body } from '../pose/body';
import { clamp } from '../pose/directions';
import type { VrmModel } from './loadVrm';

/** Fixed to a bone; `a` and `b` are where it is in the T-pose. A ball if they are the same. */
export interface FittedCapsule {
  bone: VRMHumanBoneName;
  a: Vector3;
  b: Vector3;
  radius: number;
}

export interface SurfacePoint {
  bone: VRMHumanBoneName;
  position: Vector3;
  /** outwards */
  normal: Vector3;
}

const SAMPLE_DISTANCE = 0.015; // m
const BALL = { least: 0.012, most: 20, radius: 0.25, tolerance: 0.01, sink: 0.004, enough: 0.995 };
/**
 * The fabric falls on the head, so nothing of it may stick out, such as eyes: its balls may bulge out more, which lets them
 * be large in spite of the creases, and are enlarged by `extra`.
 */
const HEAD_BALLS = { most: 30, sink: 0.02, extra: 0.008 };
const MOST_LIMB_BALLS = 3; // to fill what a limb's capsules leave out
/** A limb's capsule that sticks out more than this (m), such as one around a leg and a coat's tail, is replaced by up to `balls`. */
const BAD_LIMB = { excess: 0.045, balls: 10, sink: 0.025 };
const SLICE_HEIGHT = 0.1; // m, of the torso
const FLAT = 1.3; // wider than this many times its thickness, a limb gets two capsules side by side
const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);
const SIDES = ['left', 'right'] as const;

/** Points all over the model's outer surface in the T-pose, each with the bone that moves it the most. */
export function sampleSurface({ scene, humanoid }: VrmModel): SurfacePoint[] {
  const names = new Map<Object3D, VRMHumanBoneName>();
  for (const [name, bone] of Object.entries(humanoid.rawHumanBones)) if (bone) names.set(bone.node, name as VRMHumanBoneName);
  const nameOf = (node: Object3D | null): VRMHumanBoneName => {
    for (let n = node; n; n = n.parent) if (names.has(n)) return names.get(n)!;
    return 'hips';
  };
  const points: SurfacePoint[] = [];
  scene.traverse((mesh) => {
    if (!(mesh instanceof SkinnedMesh)) return;
    const { index, attributes: { position, skinIndex, skinWeight } } = mesh.geometry;
    const boneNames = mesh.skeleton.bones.map(nameOf);
    const corner = (i: number) => {
      let most = 0;
      for (let k = 1; k < 4; k++) if (skinWeight.getComponent(i, k) > skinWeight.getComponent(i, most)) most = k;
      return { bone: boneNames[skinIndex.getComponent(i, most)], position: mesh.localToWorld(mesh.getVertexPosition(i, new Vector3())) };
    };
    const count = index?.count ?? position.count;
    for (let t = 0; t < count; t += 3) {
      const c = [0, 1, 2].map((k) => corner(index ? index.getX(t + k) : t + k));
      const normal = c[1].position.clone().sub(c[0].position).cross(c[2].position.clone().sub(c[0].position)).normalize();
      if (normal.lengthSq() < 0.5) continue; // no area
      const longest = Math.max(...c.map((p, k) => p.position.distanceTo(c[(k + 1) % 3].position)));
      const n = Math.max(1, Math.ceil(longest / SAMPLE_DISTANCE));
      for (let i = 0; i <= n; i++) {
        for (let j = 0; i + j <= n; j++) {
          const w = [i / n, j / n, (n - i - j) / n];
          const at = new Vector3();
          c.forEach((p, k) => at.addScaledVector(p.position, w[k]));
          points.push({ bone: c[w.indexOf(Math.max(...w))].bone, position: at, normal });
        }
      }
    }
  });
  return visible(thin(points));
}

/** The model's triangles in the pose it is in, 9 numbers each. */
function trianglesOf({ scene }: VrmModel) {
  const numbers: number[] = [];
  scene.traverse((mesh) => {
    if (!(mesh instanceof SkinnedMesh)) return;
    const { index, attributes: { position } } = mesh.geometry;
    const places = Array.from({ length: position.count }, (_, i) => mesh.localToWorld(mesh.getVertexPosition(i, new Vector3())).toArray());
    for (let i = 0; i < (index?.count ?? position.count); i++) numbers.push(...places[index ? index.getX(i) : i]);
  });
  return Float32Array.from(numbers);
}

/** Leaves out points that are next to another with the same bone, facing the same way: small triangles have too many. */
function thin(points: SurfacePoint[]) {
  const CELL = 0.01; // m
  const key = ({ bone, position: p, normal: n }: SurfacePoint) =>
    [bone, ...[p.x, p.y, p.z].map((v) => Math.round(v / CELL)), ...[n.x, n.y, n.z].map((v) => Math.round(v * 2))].join();
  return [...new Map(points.map((p) => [key(p), p])).values()];
}

/** The points that can be seen from some side: a model may have more inside, such as the backs of its eyes. */
function visible(points: SurfacePoint[]) {
  const CELL = 0.02; // m
  const seen = new Set<SurfacePoint>();
  const [u, v] = [new Vector3(), new Vector3()];
  for (const direction of DIRECTIONS) {
    u.crossVectors(direction, Math.abs(direction.y) < 0.9 ? Y : X).normalize();
    v.crossVectors(direction, u);
    const nearest = new Map<string, number>();
    const seenAt = points.map(({ position: p }) => {
      const cell = `${Math.round(p.dot(u) / CELL)},${Math.round(p.dot(v) / CELL)}`;
      const depth = p.dot(direction);
      nearest.set(cell, Math.max(nearest.get(cell) ?? -Infinity, depth));
      return { cell, depth };
    });
    points.forEach((p, k) => {
      if (p.normal.dot(direction) > 0.2 && seenAt[k].depth > nearest.get(seenAt[k].cell)! - CELL) seen.add(p);
    });
  }
  return points.filter((p) => seen.has(p));
}

/** Capsules that fill the model, and its proportions for the solver. */
export function fitCapsules(model: VrmModel, surface = sampleSurface(model)): { capsules: FittedCapsule[]; body: Body; outline: Outline } {
  const joint = (name: VRMHumanBoneName) => {
    const node = model.humanoid.getNormalizedBoneNode(name);
    if (!node) throw new Error(`the avatar has no ${name}`);
    return node.getWorldPosition(new Vector3());
  };
  const has = (name: VRMHumanBoneName) => model.humanoid.getNormalizedBoneNode(name) !== null;
  const of = (wanted: (bone: VRMHumanBoneName) => boolean) => surface.filter((p) => wanted(p.bone));
  const outline = new Outline(surface, trianglesOf(model));
  const capsules: FittedCapsule[] = [];

  /** Along the unit vector `u` from `from`, the capsules' ends `to` away or, if not given, where the points end. */
  const fitLimb = (bone: VRMHumanBoneName, points: SurfacePoint[], from: Vector3, u: Vector3, side: Vector3, to?: number) => {
    if (!points.length) return 0; // its neighbours move the surface around it
    const v = side.clone().addScaledVector(u, -side.dot(u)).normalize();
    const w = new Vector3().crossVectors(u, v);
    const range = (axis: Vector3, cut: number) => spread(points.map((p) => p.position.clone().sub(from).dot(axis)), cut);
    const [sv, sw] = [range(v, 0.05), range(w, 0.05)];
    const radius = Math.min(sv.half, sw.half);
    const [wide, wider] = sv.half > sw.half ? [v, sv.half] : [w, sw.half];
    const ends = to === undefined ? range(u, 0.01) : null;
    const start = ends ? Math.min(ends.middle, ends.middle - ends.half + radius) : 0;
    const end = ends ? Math.max(ends.middle, ends.middle + ends.half - radius) : to!;
    const middle = from.clone().addScaledVector(v, sv.middle).addScaledVector(w, sw.middle);
    const limb: FittedCapsule[] = [];
    for (const o of wider > radius * FLAT ? [radius - wider, wider - radius] : [0]) {
      const a = middle.clone().addScaledVector(wide, o);
      limb.push({ bone, a: a.clone().addScaledVector(u, start), b: a.addScaledVector(u, end), radius });
    }
    const good = limb.filter((c) => !outline.excess(c, BAD_LIMB.excess, true));
    const left = good.length ? points.filter((p) => gap(p.position, good) > BALL.tolerance) : points;
    const bad = good.length < limb.length;
    capsules.push(...good, ...fitBalls(points, outline, left, bad ? BAD_LIMB.balls : MOST_LIMB_BALLS, bad ? BAD_LIMB.sink : BALL.sink).map((c) => ({ ...c, bone })));
    return radius;
  };

  const limbRadius = { upperArm: 0, forearm: 0, foot: 0 };
  for (const s of SIDES) {
    const fitBone = (bone: VRMHumanBoneName, next: VRMHumanBoneName) => {
      const from = joint(bone);
      const u = joint(next).sub(from);
      const length = u.length();
      return fitLimb(bone, of((b) => b === bone), from, u.normalize(), Z, length);
    };
    limbRadius.upperArm = Math.max(limbRadius.upperArm, fitBone(`${s}UpperArm`, `${s}LowerArm`));
    limbRadius.forearm = Math.max(limbRadius.forearm, fitBone(`${s}LowerArm`, `${s}Hand`));
    fitBone(`${s}UpperLeg`, `${s}LowerLeg`);
    fitBone(`${s}LowerLeg`, `${s}Foot`);
    const hand = joint(`${s}Hand`);
    fitLimb(`${s}Hand`, of((b) => b.startsWith(s) && /Hand|Index|Middle|Ring|Little/.test(b)), hand, hand.clone().sub(joint(`${s}LowerArm`)).normalize(), Z);
    if (has(`${s}ThumbMetacarpal`) && has(`${s}ThumbDistal`)) {
      const from = joint(`${s}ThumbMetacarpal`);
      fitLimb(`${s}Hand`, of((b) => b.startsWith(`${s}Thumb`)), from, joint(`${s}ThumbDistal`).sub(from).normalize(), Y);
    }
    limbRadius.foot = Math.max(limbRadius.foot, fitLimb(`${s}Foot`, of((b) => b === `${s}Foot` || b === `${s}Toes`), joint(`${s}Foot`), Z, X));
  }

  const hips = middleOf(joint('leftUpperLeg'), joint('rightUpperLeg'));
  const shoulders = middleOf(joint('leftUpperArm'), joint('rightUpperArm'));

  // the torso; for the solver, it is sideways capsules, stacked
  const spineBones = (['hips', 'spine', 'chest', 'upperChest'] as const).filter(has);
  const top = spineBones[spineBones.length - 1];
  const torsoPoints = of((b) => (spineBones as VRMHumanBoneName[]).includes(b) || b === 'neck' || b.endsWith('Shoulder'));
  const height = spread(torsoPoints.map((p) => p.position.y), 0.01);
  const slices = Math.max(2, Math.round((2 * height.half) / SLICE_HEIGHT));
  const torso: Body['torso'][number][] = [];
  for (let i = 0; i < slices; i++) {
    const bottom = height.middle - height.half + (2 * height.half * i) / slices;
    const points = torsoPoints.filter(({ position: { y } }) => y >= bottom && y <= bottom + (2 * height.half) / slices);
    if (!points.length) continue;
    const x = spread(points.map((p) => p.position.x), 0.03);
    const z = spread(points.map((p) => p.position.z), 0.03);
    const radius = Math.min(z.half, x.half, height.half);
    const y = height.middle + clamp(bottom + height.half / slices - height.middle, height.half - radius);
    const half = x.half - radius;
    torso.push({ at: (y - hips.y) / (shoulders.y - hips.y), half, radius });
  }

  // the solver only needs to know roughly where the head is
  const headPoints = of((b) => b === 'head' || b === 'jaw' || b.endsWith('Eye'));
  const [hx, hy, hz] = [X, Y, Z].map((axis) => spread(headPoints.map((p) => p.position.dot(axis)), 0.02));
  const headRadius = Math.min(hx.half, hy.half, hz.half);
  const headHalf = hx.half - headRadius;

  capsules.push(...fitBalls(headPoints, outline, headPoints, HEAD_BALLS.most, HEAD_BALLS.sink).map((c) => ({ ...c, radius: c.radius + HEAD_BALLS.extra, bone: 'head' as const })));
  capsules.push(...fitBalls(torsoPoints, outline).map((c) => ({ ...c, bone: c.bone === 'neck' || c.bone.endsWith('Shoulder') ? top : c.bone })));

  const between = (a: VRMHumanBoneName, b: VRMHumanBoneName) => joint(a).distanceTo(joint(b));
  const size = {
    height: hy.middle + hy.half,
    ankleHeight: joint('leftFoot').y,
    shin: between('leftLowerLeg', 'leftFoot'),
    thigh: between('leftUpperLeg', 'leftLowerLeg'),
    hipHalfWidth: between('leftUpperLeg', 'rightUpperLeg') / 2,
    spine: hips.distanceTo(shoulders),
    shoulderHalfWidth: between('leftUpperArm', 'rightUpperArm') / 2,
    upperArm: between('leftUpperArm', 'leftLowerArm'),
    forearm: between('leftLowerArm', 'leftHand'),
    hand: Math.max(...capsules.filter((c) => c.bone === 'leftHand').map((c) => c.b.distanceTo(joint('leftHand')))),
    foot: Math.max(0.05, ...capsules.filter((c) => c.bone === 'leftFoot').map((c) => c.b.z - joint('leftFoot').z)),
  };
  const bigHead = { up: hy.middle - shoulders.y, half: headHalf, radius: headRadius };
  return { capsules, body: { size, radius: { head: headRadius, ...limbRadius }, torso, bigHead }, outline };
}

/**
 * Balls that fill a round part. Each point of the surface has a largest ball that touches it from inside and goes through
 * the surface nowhere else (by more than `sink`, m); of those, the ones that cover the most of the surface are taken. Where
 * a part is thinner than `sink`, such as glasses, some reach far out on its other side: those are made smaller.
 */
function fitBalls(points: SurfacePoint[], outline: Outline, toCover = points, max = BALL.most, sink = BALL.sink): FittedCapsule[] {
  const off = new Vector3();
  const touching = (at: SurfacePoint, radius: number) => {
    const centre = at.position.clone().addScaledVector(at.normal, -radius);
    const covers = toCover.flatMap(({ position }, i) => (position.distanceTo(centre) - radius < BALL.tolerance ? [i] : []));
    return { centre, radius, covers, at };
  };
  const candidates = toCover.filter((_, i) => i % Math.ceil(toCover.length / 300) === 0).map((at) => {
    let radius = BALL.radius;
    for (const { position: q } of points) {
      // |q - (p - n r)| >= r - sink, solved for r
      off.subVectors(q, at.position);
      const inwards = -off.dot(at.normal) - sink;
      if (inwards > 0) radius = Math.min(radius, (off.lengthSq() - sink ** 2) / (2 * inwards));
    }
    return { at, radius };
  }).filter((c) => c.radius > BALL.least).map(({ at, radius }) => touching(at, radius));

  const balls: FittedCapsule[] = [];
  const open = new Set(toCover.keys());
  while (balls.length < max && open.size > (1 - BALL.enough) * toCover.length) {
    let best = candidates[0];
    let most = 0;
    for (const c of candidates) {
      let n = 0;
      for (const i of c.covers) if (open.has(i)) n++;
      if (n > most) [best, most] = [c, n];
    }
    if (!most) break;
    const ball: FittedCapsule = { bone: mostFrequent(best.covers.map((i) => toCover[i].bone)), a: best.centre, b: best.centre, radius: best.radius };
    if (outline.excess(ball, sink + BALL.tolerance, true)) {
      const index = candidates.indexOf(best);
      if (best.radius * 0.6 > BALL.least) candidates[index] = touching(best.at, best.radius * 0.6);
      else candidates.splice(index, 1);
      continue;
    }
    balls.push(ball);
    for (const i of best.covers) open.delete(i);
  }
  return balls;
}

/** How far (m) the point is outside the capsules; negative inside. */
export const gap = (point: Vector3, capsules: FittedCapsule[]) => Math.min(...capsules.map(({ a, b, radius }) => {
  _line.set(a, b);
  return _line.closestPointToPoint(point, true, _closest).distanceTo(point) - radius;
}));

/** The model's shape in the T-pose, to tell how far capsules stick out of it. */
export class Outline {
  /** points of the surface, x y z after each other, none within about `CELL` of each other */
  private readonly points: Float32Array;
  /** how far the surface reaches in each of `DIRECTIONS` */
  private readonly reach: number[];

  /** `triangles`: all of them, 9 numbers each. */
  constructor(surface: SurfacePoint[], private readonly triangles: Float32Array) {
    const CELL = 0.012; // m
    const cells = new Map(surface.map(({ position: p }) => [`${Math.round(p.x / CELL)},${Math.round(p.y / CELL)},${Math.round(p.z / CELL)}`, p]));
    this.points = Float32Array.from([...cells.values()].flatMap((p) => p.toArray()));
    this.reach = DIRECTIONS.map((d) => surface.reduce((most, p) => Math.max(most, p.position.dot(d)), -Infinity));
  }

  /**
   * How far (m) the capsule sticks out, looked at in some directions; less than `ignore` counts as nothing. Stops as soon
   * as it is over `ignore` if `firstOnly`.
   */
  excess({ a, b, radius }: FittedCapsule, ignore = 0, firstOnly = false) {
    const ends = a.equals(b) ? [a] : [a, _middle.addVectors(a, b).multiplyScalar(0.5), b];
    let most = 0;
    // out of everything: quick to see
    for (const end of ends) DIRECTIONS.forEach((d, i) => { most = Math.max(most, end.dot(d) + radius - this.reach[i]); });
    if (most <= ignore) most = 0;
    for (const end of ends) {
      for (const direction of DIRECTIONS) {
        if (firstOnly && most) return most;
        _probe.copy(end).addScaledVector(direction, radius);
        if (ends.length > 1 && gap(_probe, [{ bone: 'hips', a, b, radius }]) < -1e-4) continue; // inside the capsule
        const distance = this.distance(_probe);
        if (distance > Math.max(most, ignore) && !this.contains(_probe)) most = distance;
      }
    }
    return most;
  }

  private distance({ x, y, z }: Vector3) {
    const { points: p } = this;
    let nearest = Infinity;
    for (let i = 0; i < p.length; i += 3) {
      const d = (p[i] - x) ** 2 + (p[i + 1] - y) ** 2 + (p[i + 2] - z) ** 2;
      if (d < nearest) nearest = d;
    }
    return Math.sqrt(nearest);
  }

  /** By the winding number, which copes with parts that overlap and with small holes. */
  private contains({ x, y, z }: Vector3) {
    const { triangles: t } = this;
    let angle = 0;
    for (let i = 0; i < t.length; i += 9) {
      const ax = t[i] - x, ay = t[i + 1] - y, az = t[i + 2] - z;
      const bx = t[i + 3] - x, by = t[i + 4] - y, bz = t[i + 5] - z;
      const cx = t[i + 6] - x, cy = t[i + 7] - y, cz = t[i + 8] - z;
      const a = Math.sqrt(ax * ax + ay * ay + az * az);
      const b = Math.sqrt(bx * bx + by * by + bz * bz);
      const c = Math.sqrt(cx * cx + cy * cy + cz * cz);
      const volume = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
      angle += Math.atan2(volume, a * b * c + (ax * bx + ay * by + az * bz) * c + (bx * cx + by * cy + bz * cz) * a + (cx * ax + cy * ay + cz * az) * b);
    }
    return angle > Math.PI; // the solid angles are twice these: more than half of all around
  }
}

const DIRECTIONS = Array.from({ length: 27 }, (_, i) => new Vector3((i % 3) - 1, (Math.floor(i / 3) % 3) - 1, Math.floor(i / 9) - 1))
  .filter((d) => d.lengthSq() > 0).map((d) => d.normalize());
const _middle = new Vector3();
const _probe = new Vector3();
const _line = new Line3();
const _closest = new Vector3();

/** The middle and half the width of the values, without the share `cut` at each end. */
function spread(values: number[], cut: number) {
  if (!values.length) throw new Error('a part of the avatar has no surface');
  const sorted = Float64Array.from(values).sort();
  const low = sorted[Math.floor(cut * (sorted.length - 1))];
  const high = sorted[Math.ceil((1 - cut) * (sorted.length - 1))];
  return { middle: (low + high) / 2, half: (high - low) / 2 };
}

const middleOf = (a: Vector3, b: Vector3) => a.add(b).multiplyScalar(0.5);

function mostFrequent<T>(values: T[]) {
  const counts = new Map<T, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
}

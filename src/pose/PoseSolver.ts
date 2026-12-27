import { Quaternion, Vector3 } from 'three';
import { ARM_CLEARANCE, BODY, RADIUS, TORSO } from './body';
import { LM, type Point, type PoseClip } from './recording';

type Bone =
  | 'spine' | 'head' | 'hips' | 'shoulders'
  | 'leftUpperArm' | 'rightUpperArm' | 'leftForearm' | 'rightForearm'
  | 'leftThigh' | 'rightThigh' | 'leftShin' | 'rightShin';

type Limb = Exclude<Bone, 'spine' | 'head' | 'hips' | 'shoulders'>;

/** Each limb's landmarks, and which way it leans in depth when foreshortened (+1: towards the camera). */
const LIMBS: Record<Limb, { from: number; to: number; depth: 1 | -1 }> = {
  leftUpperArm: { from: LM.leftShoulder, to: LM.leftElbow, depth: 1 },
  rightUpperArm: { from: LM.rightShoulder, to: LM.rightElbow, depth: 1 },
  leftForearm: { from: LM.leftElbow, to: LM.leftWrist, depth: 1 },
  rightForearm: { from: LM.rightElbow, to: LM.rightWrist, depth: 1 },
  // knees bend forwards only: the thigh comes to the front, the shin goes to the back
  leftThigh: { from: LM.leftHip, to: LM.leftKnee, depth: 1 },
  rightThigh: { from: LM.rightHip, to: LM.rightKnee, depth: 1 },
  leftShin: { from: LM.leftKnee, to: LM.leftAnkle, depth: -1 },
  rightShin: { from: LM.rightKnee, to: LM.rightAnkle, depth: -1 },
};
const LIMB_NAMES = Object.keys(LIMBS) as Limb[];

/** How long each limb looks (in image heights) when it lies flat in the image plane. */
export type LimbLengths = Record<Limb, number>;

const JOINTS = [
  'pelvis', 'neck', 'headLow', 'headHigh',
  'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle', 'leftToe', 'rightToe',
  'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHand', 'rightHand',
] as const;
export type Joint = (typeof JOINTS)[number];

const SMOOTHING = 0.06; // s
const MAX_ANGULAR_SPEED = 12; // rad/s; also what carries the avatar over the loop's seam
/** A limb this close to its full length counts as flat: near it, depth would be mostly landmark noise. */
const FLAT = 0.95;
const MAX_SPINE_LEAN = 0.6;
const MAX_HEAD_LEAN = 0.5;
const MAX_HIP_TILT = 0.25;
const MAX_SHOULDER_TILT = 0.4;
const MAX_SWAY = 0.35; // m

const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(0, 0, 1);

/** The 90th percentile over the clip: the limb seen flat, without the odd stray landmark. */
export function measureLimbs(clip: PoseClip): LimbLengths {
  const lengths = {} as LimbLengths;
  for (const name of LIMB_NAMES) {
    const { from, to } = LIMBS[name];
    const seen = clip.frames
      .map(({ points: p }) => Math.hypot(p[to].x - p[from].x, p[to].y - p[from].y))
      .sort((a, b) => a - b);
    lengths[name] = seen[Math.floor(seen.length * 0.9)];
  }
  return lengths;
}

/** The hips' usual place across the image, and image heights per metre of the avatar. */
export function measurePlacement(clip: PoseClip) {
  const median = (v: number[]) => v.sort((a, b) => a - b)[v.length >> 1];
  const hipX = median(clip.frames.map(({ points: p }) => (p[LM.leftHip].x + p[LM.rightHip].x) / 2));
  const torso = median(clip.frames.map(({ points: p }) => Math.hypot(
    (p[LM.leftShoulder].x + p[LM.rightShoulder].x - p[LM.leftHip].x - p[LM.rightHip].x) / 2,
    (p[LM.leftShoulder].y + p[LM.rightShoulder].y - p[LM.leftHip].y - p[LM.rightHip].y) / 2,
  )));
  return { hipX, perMetre: torso / BODY.spine };
}

/**
 * Turns 2D pose landmarks into joints of a 3D body with fixed proportions. The landmarks give the bones' directions;
 * depth comes from how much shorter than its real length a limb looks. The body faces the camera (+z), its left at +x.
 */
export class PoseSolver {
  /** joint positions in metres, the ground at y = 0 */
  readonly joints = Object.fromEntries(JOINTS.map((j) => [j, new Vector3()])) as Record<Joint, Vector3>;
  private readonly dirs: Record<Bone, Vector3>;
  private readonly targets: Record<Bone, Vector3>;
  private sway = 0;
  private started = false;
  private readonly lengths: LimbLengths;
  private readonly placement: { hipX: number; perMetre: number };

  constructor(lengths: LimbLengths, placement: { hipX: number; perMetre: number }) {
    this.lengths = lengths;
    this.placement = placement;
    const bones = ['spine', 'head', 'hips', 'shoulders', ...LIMB_NAMES] as Bone[];
    this.dirs = Object.fromEntries(bones.map((b) => [b, new Vector3()])) as Record<Bone, Vector3>;
    this.targets = Object.fromEntries(bones.map((b) => [b, new Vector3()])) as Record<Bone, Vector3>;
  }

  /** Moves the body towards the pose `p`, `dt` seconds after the previous call. The first call snaps to it. */
  update(p: Point[], dt: number) {
    this.readTargets(p);
    const sway = clamp(((p[LM.leftHip].x + p[LM.rightHip].x) / 2 - this.placement.hipX) / this.placement.perMetre, MAX_SWAY);
    if (!this.started) {
      this.started = true;
      this.sway = sway;
      for (const b in this.dirs) this.dirs[b as Bone].copy(this.targets[b as Bone]);
    } else {
      const k = 1 - Math.exp(-dt / SMOOTHING);
      this.sway += (sway - this.sway) * k;
      for (const b in this.dirs) turnTowards(this.dirs[b as Bone], this.targets[b as Bone], k, MAX_ANGULAR_SPEED * dt);
    }
    this.placeJoints();
  }

  private readTargets(p: Point[]) {
    const t = this.targets;
    const midX = (a: number, b: number) => (p[a].x + p[b].x) / 2;
    const midY = (a: number, b: number) => (p[a].y + p[b].y) / 2;
    const shX = midX(LM.leftShoulder, LM.rightShoulder);
    const shY = midY(LM.leftShoulder, LM.rightShoulder);

    lean(t.spine, shX - midX(LM.leftHip, LM.rightHip), shY - midY(LM.leftHip, LM.rightHip), MAX_SPINE_LEAN);
    lean(t.head, midX(LM.leftEar, LM.rightEar) - shX, midY(LM.leftEar, LM.rightEar) - shY, MAX_HEAD_LEAN);
    tilt(t.hips, p[LM.rightHip], p[LM.leftHip], MAX_HIP_TILT);
    tilt(t.shoulders, p[LM.rightShoulder], p[LM.leftShoulder], MAX_SHOULDER_TILT);

    for (const name of LIMB_NAMES) {
      const { from, to, depth } = LIMBS[name];
      const x = p[to].x - p[from].x;
      const y = p[to].y - p[from].y;
      const z = Math.sqrt(Math.max(0, (this.lengths[name] * FLAT) ** 2 - x * x - y * y));
      const d = t[name].set(x, y, depth * z);
      if (d.lengthSq() < 1e-10) d.set(0, -1, 0);
      d.normalize();
    }
    // the legs never cross: their capsules would pinch the fabric
    t.leftThigh.x = Math.max(0, t.leftThigh.x);
    t.rightThigh.x = Math.min(0, t.rightThigh.x);
    t.leftShin.x = Math.max(-0.03, t.leftShin.x);
    t.rightShin.x = Math.min(0.03, t.rightShin.x);
    for (const b of ['leftThigh', 'rightThigh', 'leftShin', 'rightShin'] as const) t[b].normalize();
  }

  private placeJoints() {
    const { joints: j, dirs: d } = this;
    j.pelvis.set(this.sway, 0, 0);
    along(j.leftHip, j.pelvis, d.hips, BODY.hipHalfWidth);
    along(j.rightHip, j.pelvis, d.hips, -BODY.hipHalfWidth);
    along(j.leftKnee, j.leftHip, d.leftThigh, BODY.thigh);
    along(j.rightKnee, j.rightHip, d.rightThigh, BODY.thigh);
    along(j.leftAnkle, j.leftKnee, d.leftShin, BODY.shin);
    along(j.rightAnkle, j.rightKnee, d.rightShin, BODY.shin);

    // stand on the lower foot
    const lift = BODY.ankleHeight - Math.min(j.leftAnkle.y, j.rightAnkle.y);
    for (const n of ['pelvis', 'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle'] as const) j[n].y += lift;
    for (const side of ['left', 'right'] as const) {
      const toe = along(j[`${side}Toe`], j[`${side}Ankle`], FORWARD, BODY.foot);
      toe.y -= BODY.ankleHeight - RADIUS.foot;
    }

    along(j.neck, j.pelvis, d.spine, BODY.spine);
    along(j.headLow, j.neck, d.head, BODY.height - BODY.ankleHeight - BODY.shin - BODY.thigh - BODY.spine - RADIUS.head - 0.06);
    along(j.headHigh, j.headLow, d.head, 0.06);
    along(j.leftShoulder, j.neck, d.shoulders, BODY.shoulderHalfWidth);
    along(j.rightShoulder, j.neck, d.shoulders, -BODY.shoulderHalfWidth);
    for (const side of ['left', 'right'] as const) {
      this.placeArm(j[`${side}Shoulder`], d[`${side}UpperArm`], BODY.upperArm, RADIUS.upperArm, [1, 0.6], j[`${side}Elbow`]);
      this.placeArm(j[`${side}Elbow`], d[`${side}Forearm`], BODY.forearm, RADIUS.forearm, [1 + BODY.hand / BODY.forearm, 1, 0.5], j[`${side}Wrist`]);
      along(j[`${side}Hand`], j[`${side}Wrist`], _dir.subVectors(j[`${side}Wrist`], j[`${side}Elbow`]).normalize(), BODY.hand);
    }
  }

  /** Puts `end` one bone away from `start`, turning the bone as needed for its points `at` to clear the torso. */
  private placeArm(start: Vector3, dir: Vector3, length: number, radius: number, at: number[], end: Vector3) {
    _bone.copy(dir);
    for (let pass = 0; pass < 8; pass++) {
      let moved = false;
      for (const f of at) {
        along(_point, start, _bone, length * f);
        if (!this.pushOutOfTorso(_point, radius + ARM_CLEARANCE)) continue;
        _bone.subVectors(_point, start).normalize();
        moved = true;
      }
      if (!moved) break;
    }
    along(end, start, _bone, length);
  }

  private pushOutOfTorso(point: Vector3, margin: number) {
    let moved = false;
    for (const part of TORSO) {
      this.torsoPart(part.at, _centre, _axis);
      const s = clamp(_off.subVectors(point, _centre).dot(_axis), part.half);
      _off.addScaledVector(_axis, -s);
      const gap = part.radius + margin - _off.length();
      if (gap <= 1e-5) continue;
      if (_off.lengthSq() < 1e-8) _off.copy(FORWARD);
      point.addScaledVector(_off.normalize(), gap);
      moved = true;
    }
    return moved;
  }

  /** The centre and the sideways axis of the torso `at` (0..1) up the spine. */
  torsoPart(at: number, centre: Vector3, axis: Vector3) {
    centre.lerpVectors(this.joints.pelvis, this.joints.neck, at);
    axis.lerpVectors(this.dirs.hips, this.dirs.shoulders, at).normalize();
  }
}

const _dir = new Vector3();
const _bone = new Vector3();
const _point = new Vector3();
const _centre = new Vector3();
const _axis = new Vector3();
const _off = new Vector3();
const _turnAxis = new Vector3();
const _turn = new Quaternion();

const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v));
const along = (out: Vector3, from: Vector3, dir: Vector3, length: number) => out.copy(from).addScaledVector(dir, length);

/** `out`: up, leaning sideways like (x, y), at most `max` radians. */
function lean(out: Vector3, x: number, y: number, max: number) {
  const a = clamp(Math.atan2(x, Math.max(y, 1e-6)), max);
  out.set(Math.sin(a), Math.cos(a), 0);
}

/** `out`: from the body's right to its left, tilted like the line between the two points, at most `max` radians. */
function tilt(out: Vector3, right: Point, left: Point, max: number) {
  const a = clamp(Math.atan2(left.y - right.y, Math.max(left.x - right.x, 1e-6)), max);
  out.set(Math.cos(a), Math.sin(a), 0);
}

/** Turns the unit vector `dir` the fraction `k` of the way to `target`, by at most `maxAngle`. */
function turnTowards(dir: Vector3, target: Vector3, k: number, maxAngle: number) {
  const angle = dir.angleTo(target);
  if (angle < 1e-6) return;
  _turnAxis.crossVectors(dir, target);
  // opposite directions: swing round through the front
  if (_turnAxis.lengthSq() < 1e-10) _turnAxis.crossVectors(dir, Math.abs(dir.z) < 0.9 ? FORWARD : UP);
  dir.applyQuaternion(_turn.setFromAxisAngle(_turnAxis.normalize(), Math.min(angle * k, maxAngle))).normalize();
}

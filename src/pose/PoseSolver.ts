import { Quaternion, Vector3 } from 'three';
import { ARM_CLEARANCE, BODY, RADIUS, TORSO } from './body';
import { BONES, clamp, restingPose, type Directions } from './directions';

const JOINTS = [
  'pelvis', 'neck', 'headLow', 'headHigh',
  'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle', 'leftToe', 'rightToe',
  'leftShoulder', 'rightShoulder', 'leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHand', 'rightHand',
] as const;
export type Joint = (typeof JOINTS)[number];

const MAX_ANGULAR_SPEED = 12; // rad/s; also what carries the avatar over the loop's seam
const UP = new Vector3(0, 1, 0);
const FORWARD = new Vector3(0, 0, 1);

/**
 * Moves a 3D body with fixed proportions towards the poses it is given. Those say only where the bones point; the
 * lengths, the joints' limits and speeds, the room between arms and torso and the feet on the ground are up to here.
 */
export class PoseSolver {
  /** joint positions in metres, the ground at y = 0, the hips always at the middle (x = z = 0) */
  readonly joints = Object.fromEntries(JOINTS.map((j) => [j, new Vector3()])) as Record<Joint, Vector3>;
  /** the time constant (s) the body follows the pose with */
  smoothing = 0.06;
  private readonly dirs: Directions;
  private readonly wanted = restingPose();
  /** the pose `mark` was called in */
  private readonly marked = { dirs: restingPose(), joints: JOINTS.map(() => new Vector3()) };

  /** Starts in the pose `target`. */
  constructor(target: Directions) {
    this.want(target);
    this.dirs = Object.fromEntries(BONES.map((b) => [b, this.wanted[b].clone()])) as Directions;
    this.placeJoints();
    this.mark();
  }

  /** Remembers this pose, for `hold` to measure from. */
  mark() {
    for (const b of BONES) this.marked.dirs[b].copy(this.dirs[b]);
    JOINTS.forEach((j, i) => this.marked.joints[i].copy(this.joints[j]));
  }

  /** Turns the body back as far as needed for no joint to be further than `distance` (m) from the marked pose. */
  hold(distance: number) {
    let moved = this.moved();
    // turning back by a share brings the joints back by about that share, so it takes a few passes
    for (let pass = 0; pass < 6 && moved > distance; pass++) {
      const k = (distance / moved) * 0.98;
      for (const b of BONES) {
        const from = this.marked.dirs[b];
        turnTowards(_dir.copy(from), this.dirs[b], k, Math.PI);
        this.dirs[b].copy(_dir);
      }
      this.placeJoints();
      moved = this.moved();
    }
  }

  private moved() {
    return Math.max(...JOINTS.map((j, i) => this.joints[j].distanceTo(this.marked.joints[i])));
  }

  /** Moves the body towards `target`, `dt` seconds after the previous call. */
  update(target: Directions, dt: number) {
    this.want(target);
    const k = 1 - Math.exp(-dt / this.smoothing);
    for (const b of BONES) turnTowards(this.dirs[b], this.wanted[b], k, MAX_ANGULAR_SPEED * dt);
    this.placeJoints();
  }

  /** Copies the target, held to what legs can do. */
  private want(dirs: Directions) {
    const w = this.wanted;
    for (const b of BONES) w[b].copy(dirs[b]);
    bodyAxes(w.hips, _side, _front);
    for (const [name, sign] of [['left', 1], ['right', -1]] as const) {
      const thigh = w[`${name}Thigh`];
      const shin = w[`${name}Shin`];
      // the legs never cross: their capsules would pinch the fabric
      keepAbove(thigh, _side, 0, sign);
      keepAbove(shin, _side, -0.03, sign);
      // a knee bends backwards only
      _bone.copy(_front).addScaledVector(thigh, -_front.dot(thigh));
      if (_bone.lengthSq() > 1e-4) keepAbove(shin, _bone.normalize(), 0, -1);
    }
  }

  private placeJoints() {
    const { joints: j, dirs: d } = this;
    j.pelvis.set(0, 0, 0);
    along(j.leftHip, j.pelvis, d.hips, BODY.hipHalfWidth);
    along(j.rightHip, j.pelvis, d.hips, -BODY.hipHalfWidth);
    along(j.leftKnee, j.leftHip, d.leftThigh, BODY.thigh);
    along(j.rightKnee, j.rightHip, d.rightThigh, BODY.thigh);
    along(j.leftAnkle, j.leftKnee, d.leftShin, BODY.shin);
    along(j.rightAnkle, j.rightKnee, d.rightShin, BODY.shin);

    // stand on the lower foot
    const lift = BODY.ankleHeight - Math.min(j.leftAnkle.y, j.rightAnkle.y);
    for (const n of ['pelvis', 'leftHip', 'rightHip', 'leftKnee', 'rightKnee', 'leftAnkle', 'rightAnkle'] as const) j[n].y += lift;
    bodyAxes(d.hips, _side, _front);
    for (const side of ['left', 'right'] as const) {
      const toe = along(j[`${side}Toe`], j[`${side}Ankle`], _front, BODY.foot);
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
const _side = new Vector3();
const _front = new Vector3();
const _turnAxis = new Vector3();
const _turn = new Quaternion();

const along = (out: Vector3, from: Vector3, dir: Vector3, length: number) => out.copy(from).addScaledVector(dir, length);

/** The body's level left (`side`) and front, from its hips' line. */
function bodyAxes(hips: Vector3, side: Vector3, front: Vector3) {
  side.set(hips.x, 0, hips.z).normalize();
  front.crossVectors(side, UP);
}

/** Turns the unit vector `v` so that its part along `sign * axis` is at least `min`. */
function keepAbove(v: Vector3, axis: Vector3, min: number, sign: 1 | -1) {
  const part = v.dot(axis) * sign;
  if (part < min) v.addScaledVector(axis, (min - part) * sign).normalize();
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

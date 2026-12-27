import { Vector3 } from 'three';
import {
  BONES, LIMB_NAMES, limitLean, limitTilt, MAX_HEAD_LEAN, MAX_HIP_TILT, MAX_SHOULDER_TILT, MAX_SPINE_LEAN, restingPose, type Directions, type Limb,
} from './directions';
import { OneEuro } from './OneEuro';
import { LM } from './recording';

/** One frame from MediaPipe, for its 33 landmarks. */
export interface Detection {
  /** x, y, z per landmark, m: x to the image's right, y down, z away from the camera, the middle of the hips at 0 */
  world: ArrayLike<number>;
  visibility: ArrayLike<number>;
}

const LANDMARKS = 33;
const LIMB_ENDS: Record<Limb, [number, number]> = {
  leftUpperArm: [LM.leftShoulder, LM.leftElbow], rightUpperArm: [LM.rightShoulder, LM.rightElbow],
  leftForearm: [LM.leftElbow, LM.leftWrist], rightForearm: [LM.rightElbow, LM.rightWrist],
  leftThigh: [LM.leftHip, LM.leftKnee], rightThigh: [LM.rightHip, LM.rightKnee],
  leftShin: [LM.leftKnee, LM.leftAnkle], rightShin: [LM.rightKnee, LM.rightAnkle],
};
/** A limb is followed once its end is seen this surely, until it drops below the second number. */
const SEEN_FROM = 0.6;
const SEEN_UNTIL = 0.35;
/** The player's joints, smoothed: about 80 ms behind when still, next to nothing in quick moves. */
const MIN_CUTOFF = 2; // Hz
const BETA = 5; // Hz per m/s
/** How far behind (s) the avatar may play the poses back to move evenly between them. */
const MAX_DELAY = 0.15;

/** Turns MediaPipe's 3D landmarks from the camera into directions, turning of the body included. */
export class LivePose {
  private readonly latest = restingPose();
  /** the last poses, oldest first, and one to play back into */
  private readonly history: { time: number; dirs: Directions }[] = [];
  private readonly played = restingPose();
  private delay = 0.05;
  /** as in a mirror: the player's right hand moves the hand on the screen's right */
  mirror = true;
  private readonly smoothWorld = new OneEuro(LANDMARKS * 3, MIN_CUTOFF, BETA);
  private readonly points = Array.from({ length: LANDMARKS }, () => new Vector3());
  private readonly seen = new Set<Limb>();

  /** Forgets the smoothing's past: the person was gone. */
  reset() {
    this.smoothWorld.reset();
    this.seen.clear();
  }

  /** Takes the pose the camera saw at `time` (s), known since `now` (s). */
  accept(d: Detection, time: number, now: number) {
    const w = this.smoothWorld.filter(d.world, time);
    const p = this.points;
    const flip = this.mirror ? -1 : 1;
    const source = (i: number) => (this.mirror ? mirrored(i) : i);
    for (let i = 0; i < LANDMARKS; i++) {
      const s = source(i) * 3;
      p[i].set(flip * w[s], -w[s + 1], -w[s + 2]);
    }
    const t = this.latest;

    _shoulders.addVectors(p[LM.leftShoulder], p[LM.rightShoulder]).multiplyScalar(0.5);
    _hips.addVectors(p[LM.leftHip], p[LM.rightHip]).multiplyScalar(0.5);
    _ears.addVectors(p[LM.leftEar], p[LM.rightEar]).multiplyScalar(0.5);
    direction(t.spine, _hips, _shoulders);
    limitLean(t.spine, MAX_SPINE_LEAN);
    direction(t.head, _shoulders, _ears);
    limitLean(t.head, MAX_HEAD_LEAN);
    direction(t.shoulders, p[LM.rightShoulder], p[LM.leftShoulder]);
    limitTilt(t.shoulders, MAX_SHOULDER_TILT);
    // the hips are close together, so their depth is unsure: they turn halfway with the shoulders
    direction(t.hips, p[LM.rightHip], p[LM.leftHip]);
    limitTilt(t.hips, MAX_HIP_TILT);
    const tilt = t.hips.y;
    t.hips.add(t.shoulders);
    if (Math.hypot(t.hips.x, t.hips.z) < 0.3) t.hips.copy(t.shoulders);
    t.hips.y = 0;
    t.hips.normalize().multiplyScalar(Math.sqrt(1 - tilt * tilt));
    t.hips.y = tilt;

    for (const name of LIMB_NAMES) {
      const [from, to] = LIMB_ENDS[name];
      const sure = d.visibility[source(to)];
      if (sure >= SEEN_FROM) this.seen.add(name);
      else if (sure < SEEN_UNTIL) this.seen.delete(name);
      if (this.seen.has(name)) direction(t[name], p[from], p[to]);
      // out of the picture: a leg stands, an arm stays as it was
      else if (name.endsWith('Thigh') || name.endsWith('Shin')) t[name].set(0, -1, 0);
    }

    this.remember(time, now);
  }

  /**
   * The pose to show at `now` (s): between the poses of just before, played back a little late, so that the avatar
   * moves evenly however unevenly the poses arrive. The returned object is reused by the next call.
   */
  at(now: number): Directions {
    const h = this.history;
    if (!h.length) return this.latest;
    const time = now - this.delay;
    let i = h.length - 1;
    while (i > 0 && h[i].time > time) i--;
    const a = h[i];
    const b = h[Math.min(i + 1, h.length - 1)];
    const k = b.time > a.time ? Math.min(1, Math.max(0, (time - a.time) / (b.time - a.time))) : 0;
    for (const bone of BONES) {
      const v = this.played[bone].lerpVectors(a.dirs[bone], b.dirs[bone], k);
      if (v.lengthSq() < 1e-6) v.copy(b.dirs[bone]);
      v.normalize();
    }
    return this.played;
  }

  private remember(time: number, now: number) {
    const h = this.history;
    const previous = h[h.length - 1];
    if (previous) {
      // the previous pose had to last until this one was here: that much delay leaves no gap. Longer at once, shorter slowly
      const needed = Math.min(MAX_DELAY, now - previous.time);
      this.delay += (needed - this.delay) * (needed > this.delay ? 0.3 : 0.03);
    }
    const slot = h.length < 8 ? { time, dirs: restingPose() } : h.shift()!;
    slot.time = time;
    for (const bone of BONES) slot.dirs[bone].copy(this.latest[bone]);
    h.push(slot);
  }
}

/** The same landmark on the other side of the body: from the ears down, left ones are odd and right ones even. */
function mirrored(i: number) {
  if (i === 0) return 0;
  if (i <= 6) return i <= 3 ? i + 3 : i - 3;
  return i % 2 ? i + 1 : i - 1;
}

const _shoulders = new Vector3();
const _hips = new Vector3();
const _ears = new Vector3();
const _d = new Vector3();

/** `out`: from `a` to `b`; left as it was if they coincide. */
function direction(out: Vector3, a: Vector3, b: Vector3) {
  if (_d.subVectors(b, a).lengthSq() > 1e-8) out.copy(_d).normalize();
}

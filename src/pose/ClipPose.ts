import type { Vector3 } from 'three';
import {
  LIMB_NAMES, limitLean, limitTilt, MAX_HEAD_LEAN, MAX_HIP_TILT, MAX_SHOULDER_TILT, MAX_SPINE_LEAN, restingPose, type Directions, type Limb,
} from './directions';
import { LM, type Point, type PoseClip } from './recording';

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

/** How long each limb looks (in image heights) when it lies flat in the image plane. */
type LimbLengths = Record<Limb, number>;

/** A limb this close to its full length counts as flat: near it, depth would be mostly landmark noise. */
const FLAT = 0.95;

/** The 90th percentile over the clip: the limb seen flat, without the odd stray landmark. */
function measureLimbs(clip: PoseClip): LimbLengths {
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

/**
 * The recorded moves as directions. The recording is flat, so depth comes from how much shorter than its full length
 * a limb looks, and the body always faces the camera.
 */
export class ClipPose {
  private readonly dirs = restingPose();
  private readonly lengths: LimbLengths;

  constructor(private readonly clip: PoseClip) {
    this.lengths = measureLimbs(clip);
  }

  /** The pose `seconds` into the loop. The returned object is reused by the next call. */
  at(seconds: number): Directions {
    const p = this.clip.sample(seconds);
    const t = this.dirs;
    const midX = (a: number, b: number) => (p[a].x + p[b].x) / 2;
    const midY = (a: number, b: number) => (p[a].y + p[b].y) / 2;
    const shX = midX(LM.leftShoulder, LM.rightShoulder);
    const shY = midY(LM.leftShoulder, LM.rightShoulder);
    const hipX = midX(LM.leftHip, LM.rightHip);

    t.spine.set(shX - hipX, shY - midY(LM.leftHip, LM.rightHip), 0).normalize();
    limitLean(t.spine, MAX_SPINE_LEAN);
    t.head.set(midX(LM.leftEar, LM.rightEar) - shX, midY(LM.leftEar, LM.rightEar) - shY, 0).normalize();
    limitLean(t.head, MAX_HEAD_LEAN);
    across(t.hips, p[LM.rightHip], p[LM.leftHip]);
    limitTilt(t.hips, MAX_HIP_TILT);
    across(t.shoulders, p[LM.rightShoulder], p[LM.leftShoulder]);
    limitTilt(t.shoulders, MAX_SHOULDER_TILT);

    for (const name of LIMB_NAMES) {
      const { from, to, depth } = LIMBS[name];
      const x = p[to].x - p[from].x;
      const y = p[to].y - p[from].y;
      const z = Math.sqrt(Math.max(0, (this.lengths[name] * FLAT) ** 2 - x * x - y * y));
      const d = t[name].set(x, y, depth * z);
      if (d.lengthSq() < 1e-10) d.set(0, -1, 0);
      d.normalize();
    }
    return t;
  }
}

/** `out`: from the body's right to its left, never the other way round (the body faces the camera). */
function across(out: Vector3, right: Point, left: Point) {
  out.set(Math.max(left.x - right.x, 1e-6), left.y - right.y, 0).normalize();
}

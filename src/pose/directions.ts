import { Vector3 } from 'three';

export const LIMB_NAMES = [
  'leftUpperArm', 'rightUpperArm', 'leftForearm', 'rightForearm',
  'leftThigh', 'rightThigh', 'leftShin', 'rightShin',
] as const;
export type Limb = (typeof LIMB_NAMES)[number];
export const BONES = ['spine', 'head', 'hips', 'shoulders', ...LIMB_NAMES] as const;
export type Bone = (typeof BONES)[number];

/** Unit vectors, y up, the camera at +z. `hips` and `shoulders` go from the body's right to its left. */
export type Directions = Record<Bone, Vector3>;

/** Facing the camera, the arms hanging. */
export function restingPose(): Directions {
  const dirs = Object.fromEntries(BONES.map((b) => [b, new Vector3(0, -1, 0)])) as Directions;
  dirs.spine.set(0, 1, 0);
  dirs.head.set(0, 1, 0);
  dirs.hips.set(1, 0, 0);
  dirs.shoulders.set(1, 0, 0);
  return dirs;
}

export const clamp = (v: number, limit: number) => Math.min(limit, Math.max(-limit, v));

const UP = new Vector3(0, 1, 0);

/** Brings the unit vector `v` to within `max` radians of straight up. */
export function limitLean(v: Vector3, max: number) {
  const angle = v.angleTo(UP);
  if (angle <= max) return;
  const flat = Math.hypot(v.x, v.z);
  if (flat < 1e-6) v.copy(UP);
  else v.set((v.x / flat) * Math.sin(max), Math.cos(max), (v.z / flat) * Math.sin(max));
}

/** Brings the unit vector `v` to within `max` radians of level. */
export function limitTilt(v: Vector3, max: number) {
  const flat = Math.hypot(v.x, v.z);
  if (flat < 1e-6) v.set(1, 0, 0);
  else {
    const a = clamp(Math.atan2(v.y, flat), max);
    v.set((v.x / flat) * Math.cos(a), Math.sin(a), (v.z / flat) * Math.cos(a));
  }
}

export const MAX_SPINE_LEAN = 0.6;
export const MAX_HEAD_LEAN = 0.5;
export const MAX_HIP_TILT = 0.25;
export const MAX_SHOULDER_TILT = 0.4;

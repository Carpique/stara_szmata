import { describe, expect, it } from 'vitest';
import { PoseSolver } from '../src/pose/PoseSolver';
import { LivePose, type Detection } from '../src/pose/LivePose';
import { LM } from '../src/pose/recording';

type P = [number, number, number];

/**
 * Someone facing the camera, their left on the image's right, the arms hanging, in MediaPipe's axes (y down, z away).
 * `change` moves landmarks; `turn` (radians) then turns the whole person round, their left side away from the camera.
 */
function person(change: Partial<Record<keyof typeof LM, P>> = {}, turn = 0): Detection {
  const at: Record<keyof typeof LM, P> = {
    leftEar: [0.07, -0.65, 0], rightEar: [-0.07, -0.65, 0],
    leftShoulder: [0.18, -0.5, 0], rightShoulder: [-0.18, -0.5, 0],
    leftElbow: [0.22, -0.24, 0], rightElbow: [-0.22, -0.24, 0],
    leftWrist: [0.24, 0, 0], rightWrist: [-0.24, 0, 0],
    leftHip: [0.1, 0, 0], rightHip: [-0.1, 0, 0],
    leftKnee: [0.1, 0.4, 0], rightKnee: [-0.1, 0.4, 0],
    leftAnkle: [0.1, 0.8, 0], rightAnkle: [-0.1, 0.8, 0],
    ...change,
  };
  const world = new Array<number>(99).fill(0);
  for (const name of Object.keys(LM) as (keyof typeof LM)[]) {
    const [x, y, z] = at[name];
    const tx = x * Math.cos(turn) - z * Math.sin(turn);
    world.splice(LM[name] * 3, 3, tx, y, x * Math.sin(turn) + z * Math.cos(turn));
  }
  return { world, visibility: new Array<number>(33).fill(1) };
}

/** Holds the pose for a second and returns the avatar's joints. */
function settle(detection: Detection, mirror: boolean, pose = new LivePose()) {
  pose.mirror = mirror;
  const solver = new PoseSolver(pose.at(0));
  for (let i = 0; i < 60; i++) {
    pose.accept(detection, i / 30, i / 30);
    solver.update(pose.at(i / 30), 1 / 30);
  }
  return solver.joints;
}

const leftHandUp = person({ leftElbow: [0.22, -0.76, 0], leftWrist: [0.24, -1, 0] });

describe('LivePose', () => {
  it('raises the hand on the screen\'s right for the player\'s left hand, seen as on video', () => {
    const j = settle(leftHandUp, false);
    expect(j.leftHand.y).toBeGreaterThan(1.7);
    expect(j.leftHand.x).toBeGreaterThan(0);
    expect(j.rightHand.y).toBeLessThan(1.1);
  });

  it('raises the hand on the screen\'s left for it, seen as in a mirror', () => {
    const j = settle(leftHandUp, true);
    expect(j.rightHand.y).toBeGreaterThan(1.7);
    expect(j.rightHand.x).toBeLessThan(0);
    expect(j.leftHand.y).toBeLessThan(1.1);
  });

  it('reaches towards the camera', () => {
    const j = settle(person({ leftElbow: [0.18, -0.5, -0.26], leftWrist: [0.18, -0.5, -0.5] }), false);
    expect(j.leftHand.z).toBeGreaterThan(0.45);
  });

  it('turns with the player, the feet too', () => {
    const j = settle(person({}, 1), false);
    expect(j.leftShoulder.z).toBeLessThan(-0.1);
    expect(j.rightShoulder.z).toBeGreaterThan(0.1);
    expect(j.leftToe.x - j.leftAnkle.x).toBeGreaterThan(0.05);
    const m = settle(person({}, 1), true);
    expect(m.leftShoulder.z).toBeGreaterThan(0.1);
  });

  it('stands on straight legs when they are out of the picture', () => {
    const d = person({ leftKnee: [0.5, 0.1, -0.3], leftAnkle: [0.6, -0.2, 0] });
    const visibility = Array.from(d.visibility);
    for (const i of [LM.leftKnee, LM.rightKnee, LM.leftAnkle, LM.rightAnkle]) visibility[i] = 0.1;
    const j = settle({ ...d, visibility }, false);
    expect(j.leftHip.y - j.leftAnkle.y).toBeCloseTo(0.84, 2);
  });

  it('never bends a knee forwards', () => {
    const j = settle(person({ leftAnkle: [0.1, 0.6, -0.35] }), false);
    expect(j.leftAnkle.z).toBeLessThan(j.leftKnee.z + 0.01);
  });

  it('stays in the middle of the screen', () => {
    expect(settle(leftHandUp, true).pelvis.x).toBe(0);
  });

  it('moves evenly between poses that arrive unevenly', () => {
    const pose = new LivePose();
    // the left arm swings up at a steady 1.5 rad/s, seen at 30 fps, each pose known 15 to 45 ms after it was seen
    const arrivals = Array.from({ length: 50 }, (_, i) => ({ seen: i / 30, known: i / 30 + (i % 2 ? 0.045 : 0.015) }));
    const angles: number[] = [];
    for (let now = 0; now < 1.5; now += 1 / 60) {
      while (arrivals.length && arrivals[0].known <= now) {
        const { seen, known } = arrivals.shift()!;
        const a = seen * 1.5;
        pose.accept(person({ leftElbow: [0.18 + 0.27 * Math.sin(a), -0.5 + 0.27 * Math.cos(a), 0] }), seen, known);
      }
      const d = pose.at(now).rightUpperArm; // mirrored
      angles.push(Math.atan2(-d.x, -d.y));
    }
    const steps = angles.slice(31).map((a, i) => a - angles[30 + i]);
    const mean = steps.reduce((a, b) => a + b) / steps.length;
    expect(mean).toBeCloseTo(1.5 / 60, 2);
    for (const step of steps) expect(Math.abs(step - mean)).toBeLessThan(mean * 0.5);
  });
});

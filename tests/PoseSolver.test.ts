import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { ARM_CLEARANCE, BODY, RADIUS, TORSO } from '../src/pose/body';
import { ClipPose } from '../src/pose/ClipPose';
import { PoseSolver, type Joint } from '../src/pose/PoseSolver';
import { restingPose } from '../src/pose/directions';
import { LM, PoseClip } from '../src/pose/recording';

const clip = new PoseClip(JSON.parse(readFileSync('public/pose/control-tutorial.json', 'utf8')));
const DT = 1 / 60;

/** Plays the whole recording and over its seam, calling `check` after each frame. */
function play(check: (solver: PoseSolver, time: number) => void) {
  const moves = new ClipPose(clip);
  const solver = new PoseSolver(moves.at(0));
  for (let t = 0; t < clip.duration + 3; t += DT) {
    solver.update(moves.at(t), DT);
    check(solver, t);
  }
}

describe('PoseClip', () => {
  it('loops', () => {
    const start = clip.sample(1).map((p) => ({ ...p }));
    clip.sample(1 + clip.duration).forEach((p, i) => {
      expect(p.x).toBeCloseTo(start[i].x, 6);
      expect(p.y).toBeCloseTo(start[i].y, 6);
    });
  });

  it('shows a person facing the camera, their left on the right of the image', () => {
    const p = clip.sample(1);
    expect(p[LM.leftHip].x).toBeGreaterThan(p[LM.rightHip].x);
    expect(p[LM.leftShoulder].y).toBeGreaterThan(p[LM.leftHip].y);
  });
});

describe('PoseSolver over the whole recording', () => {
  it('keeps the bones their fixed lengths', () => {
    const bones: [Joint, Joint, number][] = [
      ['pelvis', 'neck', BODY.spine],
      ['leftShoulder', 'leftElbow', BODY.upperArm], ['rightShoulder', 'rightElbow', BODY.upperArm],
      ['leftElbow', 'leftWrist', BODY.forearm], ['rightElbow', 'rightWrist', BODY.forearm],
      ['leftHip', 'leftKnee', BODY.thigh], ['rightHip', 'rightKnee', BODY.thigh],
      ['leftKnee', 'leftAnkle', BODY.shin], ['rightKnee', 'rightAnkle', BODY.shin],
    ];
    let worst = 0;
    play(({ joints }) => {
      for (const [a, b, length] of bones) worst = Math.max(worst, Math.abs(joints[a].distanceTo(joints[b]) - length));
    });
    expect(worst).toBeLessThan(1e-6);
  });

  it('keeps the arms out of the torso', () => {
    let worst = Infinity;
    const centre = new Vector3();
    const axis = new Vector3();
    play((solver) => {
      for (const joint of ['leftElbow', 'rightElbow', 'leftWrist', 'rightWrist', 'leftHand', 'rightHand'] as const) {
        const radius = joint.endsWith('Elbow') ? RADIUS.upperArm : RADIUS.forearm;
        for (const part of TORSO) {
          solver.torsoPart(part.at, centre, axis);
          const off = solver.joints[joint].clone().sub(centre);
          off.addScaledVector(axis, -Math.min(part.half, Math.max(-part.half, off.dot(axis))));
          worst = Math.min(worst, off.length() - part.radius - radius);
        }
      }
    });
    expect(worst).toBeGreaterThan(ARM_CLEARANCE / 2);
  });

  it('stands on the ground', () => {
    play(({ joints }) => {
      expect(Math.min(joints.leftAnkle.y, joints.rightAnkle.y)).toBeCloseTo(BODY.ankleHeight, 6);
    });
  });

  it('never jumps, not even over the loop\'s seam', () => {
    const previous = new Map<Joint, Vector3>();
    let fastest = 0;
    play(({ joints }) => {
      for (const name of Object.keys(joints) as Joint[]) {
        const before = previous.get(name);
        if (before) fastest = Math.max(fastest, before.distanceTo(joints[name]) / DT);
        previous.set(name, joints[name].clone());
      }
    });
    expect(fastest).toBeLessThan(12); // m/s
  });

  it('raises the hands as in the recording', () => {
    let up = 0;
    play((solver, t) => {
      const p = clip.sample(t);
      if (p[LM.leftWrist].y - p[LM.leftShoulder].y > 0.15 && solver.joints.leftHand.y > solver.joints.leftShoulder.y + 0.2) up++;
    });
    expect(up).toBeGreaterThan(30);
  });
});

describe('hold', () => {
  const farthest = (solver: PoseSolver, before: Record<Joint, Vector3>) =>
    Math.max(...(Object.keys(before) as Joint[]).map((j) => solver.joints[j].distanceTo(before[j])));
  const copy = (solver: PoseSolver) => Object.fromEntries(Object.entries(solver.joints).map(([j, p]) => [j, p.clone()])) as Record<Joint, Vector3>;

  it('keeps every joint within the distance, also in the fastest moves, and still gets there', () => {
    const solver = new PoseSolver(restingPose());
    solver.smoothing = 0.015;
    const up = restingPose();
    up.leftUpperArm.set(0.3, 1, 0.1).normalize();
    up.leftForearm.set(0, 1, 0);
    for (let i = 0; i < 120; i++) {
      const before = copy(solver);
      solver.update(up, 1 / 30);
      solver.hold(0.06);
      expect(farthest(solver, before)).toBeLessThan(0.0601);
      solver.mark();
    }
    expect(solver.joints.leftHand.y).toBeGreaterThan(solver.joints.leftShoulder.y + 0.5);
  });

  it('holds throughout the recording', () => {
    let before: Record<Joint, Vector3> | null = null;
    play((solver) => {
      solver.hold(0.02);
      if (before) expect(farthest(solver, before)).toBeLessThan(0.0201);
      before = copy(solver);
      solver.mark();
    });
  });
});

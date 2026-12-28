import { readdirSync, readFileSync } from 'node:fs';
import type { VRMHumanBoneName } from '@pixiv/three-vrm';
import { SkinnedMesh, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { ClipPose } from '../src/pose/ClipPose';
import { PoseClip } from '../src/pose/recording';
import type { Joint } from '../src/pose/PoseSolver';
import { fitCapsules, gap, sampleSurface, type SurfacePoint } from '../src/vrm/fitCapsules';
import { createVrmLoader, prepareVrm, type VrmModel } from '../src/vrm/loadVrm';
import { VrmAvatar } from '../src/vrm/VrmAvatar';

const clip = new PoseClip(JSON.parse(readFileSync('public/pose/control-tutorial.json', 'utf8')));

/** The model without its pictures, which Node can't decode. */
async function load(path: string) {
  const file = readFileSync(path);
  const jsonLength = file.readUInt32LE(12);
  const json = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
  delete json.images;
  delete json.textures;
  json.materials = json.materials.map(() => ({}));
  let text = JSON.stringify(json);
  text += ' '.repeat((4 - (Buffer.byteLength(text) % 4)) % 4);
  const body = Buffer.from(text);
  const out = Buffer.concat([file.subarray(0, 20), body, file.subarray(20 + jsonLength)]);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(body.length, 12);
  return prepareVrm(await createVrmLoader().parseAsync(out.buffer.slice(out.byteOffset, out.byteOffset + out.length) as ArrayBuffer, ''));
}

const DIR = process.env.AVATAR_DIR ?? 'public/avatars';

describe.each(readdirSync(DIR).filter((f) => f.endsWith('.vrm')))('%s', (file) => {
  let model: VrmModel;
  let surface: SurfacePoint[];
  let fit: ReturnType<typeof fitCapsules>;
  beforeAll(async () => {
    model = await load(`${DIR}/${file}`);
    surface = sampleSurface(model);
    fit = fitCapsules(model, surface);
  });

  it('faces +z, its left at +x', () => {
    const at = (b: VRMHumanBoneName) => model.humanoid.getNormalizedBoneNode(b)!.getWorldPosition(new Vector3());
    expect(at('leftHand').x).toBeGreaterThan(0.5);
    const toes = surface.filter((p) => p.bone === 'leftFoot' || p.bone === 'leftToes').map((p) => p.position.z - at('leftFoot').z);
    expect(Math.max(...toes)).toBeGreaterThan(-Math.min(...toes));
  });

  it('is filled by its capsules', () => {
    const gaps = surface.map((p) => gap(p.position, fit.capsules)).sort((a, b) => a - b);
    if (process.env.SHOW_FIT) {
      console.log(file, fit.body.size.height.toFixed(2), 'm', fit.capsules.length, 'capsules');
      console.log('gap mm', [0.01, 0.05, 0.5, 0.9, 0.95, 0.99, 1].map((q) => `${q}: ${(gaps[Math.floor(q * (gaps.length - 1))] * 1000).toFixed(0)}`).join('  '));
      const worst = new Map<string, number>();
      for (const p of surface) worst.set(p.bone, Math.max(worst.get(p.bone) ?? -1, gap(p.position, fit.capsules)));
      console.log([...worst].map(([b, g]) => `${b} ${(g * 1000).toFixed(0)}`).join(', '));
    }
    expect(gaps[Math.floor(0.95 * gaps.length)]).toBeLessThan(0.025);
    expect(gaps[gaps.length - 1]).toBeLessThan(0.06);
    expect(gaps[Math.floor(0.05 * gaps.length)]).toBeGreaterThan(-0.06);
    expect(fit.capsules.length).toBeLessThan(126); // what the simulation can sort out quickly
  });

  it('follows the solver through the whole recording', () => {
    const moves = new ClipPose(clip);
    const avatar = new VrmAvatar(model, moves.at(0));
    const pairs: [VRMHumanBoneName, VRMHumanBoneName, Joint, Joint][] = (['left', 'right'] as const).flatMap((s) => [
      [`${s}UpperArm`, `${s}LowerArm`, `${s}Shoulder`, `${s}Elbow`],
      [`${s}LowerArm`, `${s}Hand`, `${s}Elbow`, `${s}Wrist`],
      [`${s}UpperLeg`, `${s}LowerLeg`, `${s}Hip`, `${s}Knee`],
      [`${s}LowerLeg`, `${s}Foot`, `${s}Knee`, `${s}Ankle`],
    ] as [VRMHumanBoneName, VRMHumanBoneName, Joint, Joint][]);
    const raw = (b: VRMHumanBoneName) => model.humanoid.getRawBoneNode(b)!.getWorldPosition(new Vector3());
    let skinned: SkinnedMesh | null = null;
    model.scene.traverse((o) => { if (o instanceof SkinnedMesh) skinned = o; });
    let angle = 0;
    let shoulder = 0;
    let feet = 0;
    let lowest = Infinity;
    for (let t = 0; t < clip.duration; t += 1 / 30) {
      avatar.solver.update(moves.at(t), 1 / 30);
      avatar.draw();
      const { joints } = avatar.solver;
      for (const [a, b, c, d] of pairs) angle = Math.max(angle, raw(b).sub(raw(a)).angleTo(joints[d].clone().sub(joints[c])));
      shoulder = Math.max(shoulder, raw('leftUpperArm').distanceTo(joints.leftShoulder), raw('rightUpperArm').distanceTo(joints.rightShoulder));
      feet = Math.max(feet, raw('leftFoot').distanceTo(joints.leftAnkle), raw('rightFoot').distanceTo(joints.rightAnkle));
      if (Math.round(t * 30) % 60 === 0) {
        model.scene.updateMatrixWorld(true);
        const mesh = skinned! as SkinnedMesh;
        mesh.skeleton.update();
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) lowest = Math.min(lowest, mesh.localToWorld(mesh.getVertexPosition(i, new Vector3())).y);
      }
    }
    if (process.env.SHOW_FIT) console.log(file, { angle, shoulder, feet, lowest });
    expect(angle).toBeLessThan(0.01);
    expect(feet).toBeLessThan(0.01);
    expect(shoulder).toBeLessThan(0.1);
    expect(lowest).toBeGreaterThan(-0.02);
  });
});

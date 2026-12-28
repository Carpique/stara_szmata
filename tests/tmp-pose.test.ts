import { appendFileSync, readFileSync } from 'node:fs';
import { Mesh, SkinnedMesh, Vector3, type CapsuleGeometry } from 'three';
import { it } from 'vitest';
import { readVrm } from '../scripts/readVrm';
import { ClipPose } from '../src/pose/ClipPose';
import { restingPose } from '../src/pose/directions';
import { PoseClip } from '../src/pose/recording';
import { VrmAvatar } from '../src/vrm/VrmAvatar';
const log = (...a: unknown[]) => appendFileSync(process.env.OUT!, `${a.join(' ')}\n`);
it('pose', async () => {
  const moves = new ClipPose(new PoseClip(JSON.parse(readFileSync('public/pose/control-tutorial.json', 'utf8'))));
  for (const id of ['froggy', 'cool-banana', 'skelly', 'snowy', 'teddy', 'chill-penguin']) {
    for (const [name, pose] of [['rest', restingPose()], ['clip0', moves.at(0)], ['clip2', moves.at(2)]] as const) {
      const { model } = await readVrm(`public/avatars/${id}.vrm`);
      const avatar = new VrmAvatar(model, pose);
      const skin: Vector3[] = [];
      const shapes: { bone: string; p: Vector3; r: number; l: number; far: number }[] = [];
      avatar.object.traverse((o) => {
        if (o instanceof SkinnedMesh) { o.skeleton.update(); for (let i = 0; i < o.geometry.attributes.position.count; i++) skin.push(o.localToWorld(o.getVertexPosition(i, new Vector3()))); }
      });
      avatar.object.traverse((o) => {
        if (!(o instanceof Mesh) || o instanceof SkinnedMesh) return;
        const g = (o.geometry as CapsuleGeometry).parameters as { radius: number; height: number };
        let far = 0;
        const a = o.geometry.attributes.position;
        for (let i = 0; i < a.count; i += 3) { const q = o.localToWorld(new Vector3().fromBufferAttribute(a, i)); far = Math.max(far, Math.min(...skin.map((s) => s.distanceTo(q)))); }
        shapes.push({ bone: o.parent!.name, p: o.getWorldPosition(new Vector3()), r: g.radius, l: g.height, far });
      });
      const w = (l: number[]) => `${Math.min(...l).toFixed(2)}..${Math.max(...l).toFixed(2)}`;
      const j = avatar.solver.joints;
      log(`${id} ${name}: skin x ${w(skin.map((s) => s.x))} shapes x ${w(shapes.flatMap((s) => [s.p.x - s.r, s.p.x + s.r]))} hands ${j.leftHand.x.toFixed(2)},${j.leftHand.y.toFixed(2)} elbow ${j.leftElbow.x.toFixed(2)},${j.leftElbow.y.toFixed(2)} shoulder ${j.leftShoulder.x.toFixed(2)},${j.leftShoulder.y.toFixed(2)}`);
      if (name === 'rest') {
        log('  body', JSON.stringify(avatar.solver.body, (_, v) => (typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)));
        for (const s of shapes.sort((a, b) => b.far - a.far).slice(0, 5)) log('  ', s.bone, s.p.toArray().map((v) => v.toFixed(2)).join(' '), 'r', s.r.toFixed(3), 'l', s.l.toFixed(3), 'far', s.far.toFixed(3));
      }
    }
  }
}, 100000);

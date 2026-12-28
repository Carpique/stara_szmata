import { readFileSync } from 'node:fs';
import { createVrmLoader, prepareVrm } from '../src/vrm/loadVrm';

/** Reads a VRM file in Node: the model without its look, as three.js can't decode pictures there, and its (first) picture. */
export async function readVrm(path: string) {
  const file = readFileSync(path);
  const jsonLength = file.readUInt32LE(12);
  const json = JSON.parse(file.toString('utf8', 20, 20 + jsonLength));
  const binary = file.subarray(20 + jsonLength);
  const view = json.bufferViews[json.images[0].bufferView];
  const start = 8 + (view.byteOffset ?? 0);
  const picture = binary.subarray(start, start + view.byteLength);
  delete json.images;
  delete json.textures;
  json.materials = json.materials.map(() => ({}));
  let text = JSON.stringify(json);
  text += ' '.repeat((4 - (Buffer.byteLength(text) % 4)) % 4);
  const body = Buffer.from(text);
  const out = Buffer.concat([file.subarray(0, 20), body, binary]);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(body.length, 12);
  const gltf = await createVrmLoader().parseAsync(out.buffer.slice(out.byteOffset, out.byteOffset + out.length) as ArrayBuffer, '');
  return { model: prepareVrm(gltf), picture };
}

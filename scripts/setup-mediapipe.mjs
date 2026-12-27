// Puts MediaPipe's runtime (from node_modules, so the versions match) and its pose model into public/mediapipe/,
// so that the page itself needs no other server.
import { copyFileSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';
const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const out = path('../public/mediapipe/');

mkdirSync(out, { recursive: true });
for (const file of ['vision_wasm_module_internal.js', 'vision_wasm_module_internal.wasm']) {
  copyFileSync(path(`../node_modules/@mediapipe/tasks-vision/wasm/${file}`), out + file);
}
const model = `${out}pose_landmarker_full.task`;
if (!existsSync(model)) {
  const response = await fetch(MODEL);
  if (!response.ok) throw new Error(`Downloading the pose model failed: ${response.status}`);
  writeFileSync(`${model}.part`, Buffer.from(await response.arrayBuffer()));
  renameSync(`${model}.part`, model);
}
console.log('MediaPipe is ready in public/mediapipe/');

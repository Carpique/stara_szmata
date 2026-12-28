import { PoseLandmarker } from '@mediapipe/tasks-vision';
import type { Detection } from '../pose/LivePose';
import type { FromWorker, ToWorker } from './protocol';

const MODEL = 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

let landmarker: PoseLandmarker | null = null;
const send = (message: FromWorker) => self.postMessage(message);

self.onmessage = async ({ data }: MessageEvent<ToWorker>) => {
  if (data.type === 'load') {
    try {
      landmarker = await load(data.files);
      send({ type: 'loaded' });
    } catch (e) {
      send({ type: 'failed', message: e instanceof Error ? e.message : String(e) });
    }
    return;
  }
  const { image, timestamp } = data;
  const start = performance.now();
  let detection: Detection | null = null;
  try {
    const result = landmarker!.detectForVideo(image, timestamp);
    const world = result.worldLandmarks[0];
    if (world) {
      detection = {
        world: world.flatMap((p) => [p.x, p.y, p.z]),
        visibility: world.map((p) => p.visibility),
      };
    }
  } catch (e) {
    console.warn('Pose detection failed for a frame', e);
  }
  image.close();
  send({ type: 'result', detection, ms: performance.now() - start });
};

async function load(files: string) {
  // a module worker needs MediaPipe's module build
  const wasm = { wasmLoaderPath: `${files}vision_wasm_module_internal.js`, wasmBinaryPath: `${files}vision_wasm_module_internal.wasm` };
  return PoseLandmarker.createFromOptions(wasm, {
    // not the GPU: the fabric needs all of it, and the CPU keeps up with the camera
    baseOptions: { modelAssetPath: MODEL, delegate: 'CPU' },
    runningMode: 'VIDEO',
    numPoses: 1,
  });
}

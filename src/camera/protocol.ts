import type { Detection } from '../pose/LivePose';

/** page -> worker: first where MediaPipe's runtime is, then one image at a time */
export type ToWorker = { type: 'load'; files: string } | { type: 'frame'; image: ImageBitmap; timestamp: number };

/** worker -> page: exactly one answer to each message; `detection` is null when nobody is in the picture */
export type FromWorker = { type: 'loaded' } | { type: 'failed'; message: string } | { type: 'result'; detection: Detection | null; ms: number };

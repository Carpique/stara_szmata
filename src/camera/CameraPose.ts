import { LivePose, type Detection } from '../pose/LivePose';
import type { FromWorker, ToWorker } from './protocol';

/** Nobody seen for this long (s): the person is gone, not just missed in a frame. */
const LOST_AFTER = 0.5;
const IMAGE_WIDTH = 640;

/** The webcam and MediaPipe, which runs in a worker so that it never holds up the fabric. */
export class CameraPose {
  readonly pose = new LivePose();
  /** someone is in the picture */
  tracking = false;
  /** poses per second, and ms the last one took MediaPipe */
  rate = 0;
  inferenceMs = 0;
  private lastSeen = -Infinity;
  /** MediaPipe is at work */
  private busy = false;
  /** when the newest frame not yet looked at was taken, ms */
  private waiting: number | null = null;
  private frameTime = 0;
  private stopped = false;
  /** counts the pauses and resumptions: a camera that starts after the next one isn't wanted any more */
  private changes = 0;
  private results: number[] = [];

  private constructor(private readonly video: HTMLVideoElement, private readonly worker: Worker, private readonly onEnded: () => void) {
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      this.busy = false;
      if (data.type !== 'result' || this.stopped) return;
      this.inferenceMs = data.ms;
      const time = this.frameTime;
      this.detect();
      this.take(data.detection, time);
    };
    this.nextFrame();
  }

  /** Asks for the camera and loads MediaPipe. `onEnded`: the camera went away by itself. */
  static async start(video: HTMLVideoElement, onEnded: () => void): Promise<CameraPose> {
    const stream = await openCamera(onEnded);
    const worker = new Worker(new URL('./pose.worker.ts', import.meta.url), { type: 'module' });
    try {
      await Promise.all([show(video, stream), loadModel(worker)]);
    } catch (e) {
      worker.terminate();
      closeCamera(video);
      throw e;
    }
    return new CameraPose(video, worker, onEnded);
  }

  stop() {
    this.stopped = true;
    this.tracking = false;
    this.changes++;
    this.worker.terminate();
    closeCamera(this.video);
  }

  /**
   * Paused, the camera is off, and MediaPipe, which stays loaded, has nothing to do.
   * Rejects if the camera doesn't come back.
   */
  async setPaused(paused: boolean) {
    const change = ++this.changes;
    this.waiting = null;
    closeCamera(this.video);
    if (paused) return;
    try {
      const stream = await openCamera(this.onEnded);
      if (change === this.changes) await show(this.video, stream);
      else stopTracks(stream); // paused again while the camera was starting
    } catch (e) {
      if (change === this.changes) throw e;
    }
  }

  /** Takes one result, for a frame the camera took at `time` (s), known since `now`. */
  take(detection: Detection | null, time: number, now = performance.now() / 1000) {
    this.results = this.results.filter((t) => t > time - 1);
    this.results.push(time);
    this.rate = this.results.length;
    if (detection) {
      if (time - this.lastSeen > LOST_AFTER) this.pose.reset();
      this.lastSeen = time;
      this.pose.accept(detection, time, now);
    }
    this.tracking = time - this.lastSeen <= LOST_AFTER;
  }

  private nextFrame() {
    if (this.stopped) return;
    this.video.requestVideoFrameCallback((now, frame) => {
      this.nextFrame();
      // while MediaPipe is busy only the newest frame waits, so the pose never lags further and further behind
      this.waiting = captureTime(now, frame);
      this.detect();
    });
  }

  /** Sends the frame that is waiting, if there is one, to MediaPipe, if that is free. */
  private detect() {
    if (this.busy || this.stopped || this.waiting === null) return;
    // MediaPipe wants the times to increase
    const timestamp = Math.max(this.waiting, this.frameTime * 1000 + 1);
    this.waiting = null;
    this.busy = true;
    this.frameTime = timestamp / 1000;
    createImageBitmap(this.video, { resizeWidth: IMAGE_WIDTH, resizeHeight: Math.round((IMAGE_WIDTH * this.video.videoHeight) / this.video.videoWidth) })
      .then((image) => {
        if (this.stopped) image.close();
        else this.worker.postMessage({ type: 'frame', image, timestamp } satisfies ToWorker, [image]);
      })
      .catch(() => { this.busy = false; });
  }
}

function loadModel(worker: Worker) {
  return new Promise<void>((resolve, reject) => {
    const missing = 'MediaPipe didn\'t load. Has `npm run setup` been run?';
    worker.onerror = (e) => reject(new Error(`${missing} (${e.message || 'worker error'})`));
    worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
      if (data.type === 'loaded') resolve();
      else if (data.type === 'failed') reject(new Error(`${missing} (${data.message})`));
    };
    worker.postMessage({ type: 'load', files: new URL(`${import.meta.env.BASE_URL}mediapipe/`, location.href).href } satisfies ToWorker);
  });
}

/** `onEnded`: the camera went away by itself. */
async function openCamera(onEnded: () => void) {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('The camera only works on localhost or https.');
  const stream = await navigator.mediaDevices
    .getUserMedia({ audio: false, video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'user' } })
    .catch((e: unknown) => { throw new Error(explain(e)); });
  for (const track of stream.getVideoTracks()) track.addEventListener('ended', onEnded);
  return stream;
}

function show(video: HTMLVideoElement, stream: MediaStream) {
  video.srcObject = stream;
  return video.play();
}

function closeCamera(video: HTMLVideoElement) {
  if (video.srcObject) stopTracks(video.srcObject as MediaStream);
  video.srcObject = null;
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

/** When the camera took the frame (ms), where the browser says so: frames reach the page less evenly than they are taken. */
function captureTime(now: number, { captureTime: t }: VideoFrameCallbackMetadata) {
  return t !== undefined && t <= now && now - t < 200 ? t : now;
}

function explain(e: unknown) {
  const name = e instanceof Error ? e.name : '';
  if (name === 'NotAllowedError') return 'The browser wasn\'t allowed to use the camera.';
  if (name === 'NotFoundError') return 'No camera was found.';
  if (name === 'NotReadableError') return 'The camera is in use by another app.';
  return `The camera didn't start: ${e instanceof Error ? e.message : String(e)}`;
}

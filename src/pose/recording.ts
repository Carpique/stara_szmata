/** MediaPipe Pose landmark indices used here (left/right are the person's own). */
export const LM = {
  leftEar: 7, rightEar: 8,
  leftShoulder: 11, rightShoulder: 12,
  leftElbow: 13, rightElbow: 14,
  leftWrist: 15, rightWrist: 16,
  leftHip: 23, rightHip: 24,
  leftKnee: 25, rightKnee: 26,
  leftAnkle: 27, rightAnkle: 28,
} as const;

/** One landmark in the image plane: units of image height, x to the image's right, y up. */
export interface Point { x: number; y: number }

/** bird_revenge's `PoseRecording`, the parts used here. Landmarks are [x, y, visibility, z?], not mirrored. */
export interface RecordingFile {
  aspect: number;
  startMs: number;
  endMs: number;
  frames: { t: number; lm: number[][] | null }[];
}

/** A recorded pose stream, looped, sampled at any time by interpolating between its frames. */
export class PoseClip {
  readonly duration: number;
  readonly frames: { t: number; points: Point[] }[];
  private readonly out: Point[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0 }));

  constructor(file: RecordingFile) {
    this.duration = (file.endMs - file.startMs) / 1000;
    this.frames = file.frames
      .filter((f) => f.lm && f.t >= file.startMs && f.t <= file.endMs)
      .map((f) => ({
        t: (f.t - file.startMs) / 1000,
        points: f.lm!.map(([x, y]) => ({ x: x * file.aspect, y: 1 - y })),
      }));
    if (this.frames.length < 2 || !(this.duration > 0)) throw new Error('The pose recording is empty');
  }

  /** The pose `seconds` into the loop. The returned array is reused by the next call. */
  sample(seconds: number): Point[] {
    const t = ((seconds % this.duration) + this.duration) % this.duration;
    const fs = this.frames;
    let lo = 0;
    let hi = fs.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (fs[mid].t <= t) lo = mid;
      else hi = mid - 1;
    }
    const a = fs[lo];
    const b = fs[Math.min(lo + 1, fs.length - 1)];
    const k = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    for (let i = 0; i < this.out.length; i++) {
      this.out[i].x = a.points[i].x + (b.points[i].x - a.points[i].x) * k;
      this.out[i].y = a.points[i].y + (b.points[i].y - a.points[i].y) * k;
    }
    return this.out;
  }
}

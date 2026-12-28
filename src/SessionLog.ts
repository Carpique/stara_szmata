import { BONES, type Directions } from './pose/directions';

const MAX_FRAMES = 60 * 60 * 5; // 5 minutes at 60 fps

/** Notes down what happens in every frame, moves included, to find out later why the fabric slowed down. No pictures. */
export class SessionLog {
  private log: { about: object; bones: readonly string[]; columns: string[]; frames: number[][]; batches: number[][]; seconds: object[]; events: [number, string][] } | null = null;
  private start = 0;

  get active() {
    return this.log !== null;
  }

  begin(about: object) {
    this.start = performance.now();
    this.log = {
      about,
      bones: BONES,
      columns: ['ms', 'due', 'substeps', 'most', 'load', 'poseMs', 'posesPerS', 'tracking', '...x, y, z of the bones'],
      frames: [],
      batches: [], // when done (ms), substeps, how long they took (ms)
      seconds: [],
      events: [],
    };
  }

  frame(numbers: number[], target: Directions) {
    if (!this.log || this.log.frames.length >= MAX_FRAMES) return;
    const pose = BONES.flatMap((b) => target[b].toArray());
    this.log.frames.push([this.now(), ...[...numbers, ...pose].map((n) => Math.round(n * 1000) / 1000)]);
  }

  batch(substeps: number, ms: number) {
    this.log?.batches.push([this.now(), substeps, Math.round(ms * 10) / 10]);
  }

  second(state: object) {
    this.log?.seconds.push({ ms: this.now(), ...state });
  }

  event(name: string) {
    this.log?.events.push([this.now(), name]);
  }

  /** Ends the log and downloads it. */
  save() {
    if (!this.log) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(new Blob([JSON.stringify(this.log)], { type: 'application/json' }));
    link.download = `fabric-log-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.json`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10_000);
    this.log = null;
  }

  private now() {
    return Math.round(performance.now() - this.start);
  }
}

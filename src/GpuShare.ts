/** The fabric counts as heavy when it takes the GPU this share of the time it simulates... */
const HEAVY_FROM = 0.65;
/** ...until it takes less than this. */
const HEAVY_UNTIL = 0.45;
/** How long (ms) a heavy fabric should take the GPU at a time. */
const TURN = [22, 32] as const;

/**
 * Keeps the fabric from holding up everything else that needs the GPU: drawing, and MediaPipe, which works on the CPU
 * but passes the camera's pictures through the GPU. Work given to a GPU can't be overtaken, so the fabric never queues
 * up behind itself, and once it is heavy it runs in short turns, and slows down rather than hold up the avatar.
 */
export class GpuShare {
  /** the share of the time it simulates that the fabric takes the GPU, lately */
  load = 0;
  heavy = false;
  /** called when the GPU is done with a batch */
  onDone?: (substeps: number, ms: number) => void;
  /** substeps per turn when heavy */
  private turn = 2;
  private running = false;
  private substepMs = 0;
  private maxSubsteps = 1;
  /** counts the calls of `setStep`: batches from before the last one say nothing about the load now */
  private era = 0;

  constructor(private readonly queue: GPUQueue) {}

  /** How long a substep is, and how many to run at a time at most. Forgets the load so far. */
  setStep(substepMs: number, maxSubsteps: number) {
    this.substepMs = substepMs;
    this.maxSubsteps = maxSubsteps;
    this.era++;
    this.load = 0;
    this.heavy = false;
    this.turn = Math.min(2, maxSubsteps);
  }

  /** The most substeps to run at a time. */
  get most() {
    return this.heavy ? this.turn : this.maxSubsteps;
  }

  /** How many of the `due` substeps to run now; 0: leave the GPU alone in this frame. */
  allow(due: number) {
    return this.running ? 0 : Math.min(due, this.most);
  }

  /** To be called right after handing `substeps` of work to the GPU. */
  started(substeps: number) {
    const start = performance.now();
    const era = this.era;
    this.running = true;
    void this.queue.onSubmittedWorkDone().then(() => {
      this.running = false;
      if (era !== this.era) return;
      const ms = performance.now() - start;
      this.onDone?.(substeps, ms);
      this.load += (ms / (substeps * this.substepMs) - this.load) * 0.1;
      this.heavy = this.load > (this.heavy ? HEAVY_UNTIL : HEAVY_FROM);
      if (ms > TURN[1]) this.turn = Math.max(1, Math.min(this.turn, substeps) - 1);
      else if (ms < TURN[0] && substeps >= this.turn) this.turn = Math.min(this.maxSubsteps, this.turn + 1);
    });
  }
}

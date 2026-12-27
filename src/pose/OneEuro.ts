/** One-Euro filter (Casiez et al. 2012) over many values at once: steady when they rest, quick when they move. */
export class OneEuro {
  private value: Float64Array | null = null;
  private readonly speed: Float64Array;
  private time = 0;

  constructor(size: number, private readonly minCutoff: number, private readonly beta: number, private readonly speedCutoff = 1) {
    this.speed = new Float64Array(size);
  }

  reset() {
    this.value = null;
    this.speed.fill(0);
  }

  /** `input` at `time` (s), smoothed. The returned array is reused by the next call. */
  filter(input: ArrayLike<number>, time: number): Float64Array {
    if (!this.value) {
      this.time = time;
      return (this.value = Float64Array.from(input));
    }
    const dt = Math.max(1e-3, time - this.time);
    this.time = time;
    const kSpeed = gain(this.speedCutoff, dt);
    for (let i = 0; i < this.value.length; i++) {
      this.speed[i] += ((input[i] - this.value[i]) / dt - this.speed[i]) * kSpeed;
      this.value[i] += (input[i] - this.value[i]) * gain(this.minCutoff + this.beta * Math.abs(this.speed[i]), dt);
    }
    return this.value;
  }
}

const gain = (cutoff: number, dt: number) => 1 / (1 + 1 / (2 * Math.PI * cutoff * dt));

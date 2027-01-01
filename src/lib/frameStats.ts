export interface FrameSummary {
  /** Mittlere Bildrate im Zeitfenster. */
  fps: number;
  /** Längster Frame im Zeitfenster, ms. */
  worstMs: number;
  /** Längster Frame seit dem Start, ms. */
  worstTotalMs: number;
  /** Mittlere Bildrate seit dem Start. */
  fpsTotal: number;
  frames: number;
}

/** Misst Frame-Abstände. Pausen (Tab gewechselt, Seite verdeckt) mit pause() ausklammern. */
export class FrameStats {
  private window: number[] = [];
  private windowSum = 0;
  private last: number | null = null;
  private worstTotal = 0;
  private totalMs = 0;
  private frames = 0;

  constructor(private readonly windowMs = 5000) {}

  frame(now: number): void {
    if (this.last !== null) {
      const delta = now - this.last;
      this.window.push(delta);
      this.windowSum += delta;
      while (this.window.length > 1 && this.windowSum > this.windowMs) {
        this.windowSum -= this.window.shift() ?? 0;
      }
      this.worstTotal = Math.max(this.worstTotal, delta);
      this.totalMs += delta;
      this.frames++;
    }
    this.last = now;
  }

  pause(): void {
    this.last = null;
  }

  summary(): FrameSummary | null {
    if (this.frames === 0) return null;
    return {
      fps: (this.window.length * 1000) / this.windowSum,
      worstMs: Math.max(...this.window),
      worstTotalMs: this.worstTotal,
      fpsTotal: (this.frames * 1000) / this.totalMs,
      frames: this.frames,
    };
  }
}

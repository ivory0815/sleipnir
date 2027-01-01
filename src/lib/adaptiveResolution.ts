/** Bildrate, unter der die Auflösung sinkt, wenn die Stufe nichts anderes vorgibt. */
export const TARGET_FPS = 45;
const WINDOW_MS = 4000;
/** So viele schlechte Zeitfenster in Folge gelten als dauerhaft. */
const BAD_WINDOWS = 2;
/** Nach Start und nach jeder Änderung: Laden und Umschalten ruckeln, das zählt nicht. */
const SETTLE_MS = 3000;
const STEP = 0.8;
/** So viel schneller muss es nach dem Absenken sein, sonst lag es nicht an der Auflösung. */
const GAIN = 1.07;
/** Längere Lücken sind Unterbrechungen (Seite verdeckt), keine langsamen Bilder. */
const GAP_MS = 400;

/**
 * Senkt die Pixeldichte, wenn die Bildrate dauerhaft unter target liegt. Hilft das nicht, etwa weil
 * der Stromsparmodus auf 30 Bilder begrenzt, stellt sie die volle Auflösung wieder her und gibt
 * Ruhe. Erhöht wird sonst nie, damit das Bild nicht hin und her springt.
 */
export class AdaptiveResolution {
  private last: number | null = null;
  private settleUntil: number | null = null;
  private elapsed = 0;
  private frames = 0;
  private bad = 0;
  private fpsBefore: number | null = null;
  private done = false;
  private ratio: number;

  constructor(
    private readonly full: number,
    private readonly target = TARGET_FPS,
    private readonly lowest = Math.min(1, full),
  ) {
    this.ratio = full;
  }

  /** Je Bild aufrufen. Liefert die neue Pixeldichte, wenn sie sich ändern soll. */
  frame(now: number): number | null {
    if (this.done) return null;
    const delta = this.last === null ? null : now - this.last;
    this.last = now;
    this.settleUntil ??= now + SETTLE_MS;
    if (delta === null || delta > GAP_MS || now < this.settleUntil) {
      this.elapsed = this.frames = 0;
      return null;
    }
    this.elapsed += delta;
    this.frames++;
    if (this.elapsed < WINDOW_MS) return null;
    const fps = (this.frames * 1000) / this.elapsed;
    this.elapsed = this.frames = 0;
    this.bad = fps < this.target ? this.bad + 1 : 0;
    if (this.bad < BAD_WINDOWS) return null;

    this.bad = 0;
    if (this.fpsBefore !== null && fps < this.fpsBefore * GAIN) {
      this.done = true;
      return this.ratio === this.full ? null : (this.ratio = this.full);
    }
    if (this.ratio <= this.lowest) {
      this.done = true;
      return null;
    }
    this.fpsBefore = fps;
    this.settleUntil = now + SETTLE_MS;
    return (this.ratio = Math.max(this.lowest, this.ratio * STEP));
  }
}

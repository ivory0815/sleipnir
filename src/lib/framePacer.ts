/** Etwas früher als fällig zählt noch als pünktlich, sonst rutscht ein Bild durch Rundung auf den nächsten Takt. */
const TOLERANCE_MS = 5;

/**
 * Begrenzt die gezeichneten Bilder. Schafft das Gerät 60 nicht ganz, wechseln sich sonst 17 und 33 ms ab,
 * und das ruckelt sichtbar stärker als gleichmäßige 33 ms.
 */
export class FramePacer {
  private last = -Infinity;

  /** true = dieses Bild zeichnen. fps null = ohne Begrenzung. */
  due(now: number, fps: number | null): boolean {
    if (fps !== null && now - this.last < 1000 / fps - TOLERANCE_MS) return false;
    this.last = now;
    return true;
  }
}

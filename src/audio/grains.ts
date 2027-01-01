/**
 * Einzelne Anschläge aus echten Aufnahmen (Kettenglieder, Klicks des Freilaufs) in genau der
 * gewünschten Rate aneinandergereiht. Schneller heißt mehr Anschläge, nicht höhere Töne: Die
 * Aufnahme selbst läuft immer mit Originaltempo. Reine Rechnung, ohne Web Audio.
 */
export interface GrainBank {
  /** Anschläge, alle gleich lang, an beiden Enden auf 0 ausgeblendet. */
  grains: readonly Float32Array[];
  sampleRate: number;
}

/** Lage der Anschläge in der Datei, s. Wie in scripts/build-sounds.py. */
export interface BankLayout {
  slot: number;
  length: number;
  count: number;
}

export function sliceBank(samples: Float32Array, sampleRate: number, { slot, length, count }: BankLayout): GrainBank {
  const size = Math.floor(length * sampleRate);
  const grains: Float32Array[] = [];
  for (let index = 0; index < count; index++) {
    const start = Math.round(index * slot * sampleRate);
    if (start + size <= samples.length) grains.push(samples.slice(start, start + size));
  }
  if (grains.length === 0) throw new Error('Datei enthält keine Anschläge');
  return { grains, sampleRate };
}

/** Lautstärke des Anschlags mit der laufenden Nummer. */
export type Accent = (index: number) => number;

export class GrainStream {
  /** Bisherige Anschläge. */
  count = 0;
  /** Anteil des Abstands zum nächsten Anschlag, der schon vergangen ist. */
  private phase = 0;
  private previous = -1;

  constructor(
    private readonly bank: GrainBank,
    private readonly accent: Accent = () => 1,
    private readonly random: () => number = Math.random,
  ) {}

  /** So lang muss das Ziel von render() sein: Der letzte Anschlag klingt über das Stück hinaus aus. */
  size(samples: number): number {
    return samples + this.bank.grains[0]!.length;
  }

  /**
   * Schreibt die Anschläge der nächsten samples Abtastwerte. Die Rate (je Sekunde) gleitet von from
   * nach to. Aufeinanderfolgende Stücke werden überlappend abgespielt und ergeben zusammen eine
   * lückenlose Folge.
   */
  render(target: Float32Array, samples: number, from: number, to: number): void {
    target.fill(0);
    const { grains, sampleRate } = this.bank;
    let at = 0;
    for (;;) {
      const rate = Math.max(0.01, from + ((to - from) * at) / samples) / sampleRate;
      const next = at + (1 - this.phase) / rate;
      if (next >= samples) {
        this.phase += (samples - at) * rate;
        return;
      }
      this.phase = 0;
      at = next;
      let pick = Math.floor(this.random() * grains.length);
      // Nie zweimal derselbe Anschlag hintereinander, das klänge nach Maschine.
      if (pick === this.previous) pick = (pick + 1) % grains.length;
      this.previous = pick;
      const grain = grains[pick]!;
      const gain = this.accent(this.count++);
      const start = Math.round(at);
      for (let index = 0; index < grain.length; index++) target[start + index]! += grain[index]! * gain;
    }
  }
}

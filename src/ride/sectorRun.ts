import type { Route } from './route';
import { SectorClock, sectorsOf, timeAt, type Sector, type SectorBest, type SectorBests } from './sectors';

/** So lange vorher kommt die Ankündigung, s, aber nicht näher oder weiter als das, m. */
const NOTICE = { seconds: 25, least: 100, most: 300 } as const;
/** So lange steht das Ergebnis, s Fahrzeit. Es hat Vorrang vor dem nächsten Segment. */
const RESULT_S = 9;

/** Was gerade anzuzeigen ist. gain = Vorsprung auf die Bestzeit in s, null = noch keine Bestzeit. */
export type SectorView =
  | { phase: 'soon'; sector: Sector; meters: number; best: number | null }
  | { phase: 'run'; sector: Sector; seconds: number; share: number; best: number | null; gain: number | null }
  | { phase: 'done'; sector: Sector; seconds: number; best: number | null; gain: number | null; counts: boolean };

/** Segmente in der laufenden Fahrt: Ankündigung, Zeit, Vergleich mit der Bestzeit, Ergebnis. */
export class SectorRun {
  private readonly clock: SectorClock;
  private readonly sectors: readonly Sector[];
  private readonly bests = new Map<string, SectorBest>();
  private done: { view: SectorView; until: number } | null = null;

  /** counts = diese Fahrt darf Bestzeiten setzen, die Demo nicht. */
  constructor(private readonly route: Route, private readonly counts: boolean) {
    this.sectors = sectorsOf(route);
    this.clock = new SectorClock(route, this.sectors);
  }

  /** Bestzeiten früherer Fahrten; sie kommen nach. Schneller war man vielleicht schon in dieser. */
  learn(bests: SectorBests): void {
    for (const [id, best] of bests) if (best.seconds < (this.bests.get(id)?.seconds ?? Infinity)) this.bests.set(id, best);
  }

  /** Mit jedem Bild; beim Fortsetzen vorher mit jedem gespeicherten Messpunkt. */
  update(distance: number, seconds: number): void {
    const done = this.clock.update(distance, seconds);
    if (!done) return;
    const { sector, time } = done;
    const best = this.bests.get(sector.id)?.seconds ?? null;
    const gain = best === null ? null : best - time.seconds;
    if (this.counts && (gain === null || gain > 0)) this.bests.set(sector.id, { ...time, startedAt: null });
    this.done = { view: { phase: 'done', sector, seconds: time.seconds, best, gain, counts: this.counts }, until: seconds + RESULT_S };
  }

  view(distance: number, seconds: number, speed: number): SectorView | null {
    if (this.done && seconds < this.done.until) return this.done.view;
    const { current } = this.clock;
    if (current) {
      const { sector, begin, started } = current;
      const best = this.bests.get(sector.id);
      const along = Math.max(0, distance - begin);
      const own = Math.max(0, seconds - started);
      return { phase: 'run', sector, seconds: own, share: Math.min(1, along / (sector.to - sector.from)), best: best?.seconds ?? null, gain: best ? timeAt(best, along) - own : null };
    }
    const notice = Math.min(NOTICE.most, Math.max(NOTICE.least, speed * NOTICE.seconds));
    const { loop, length } = this.route;
    // Hinter dem Wendepunkt eines Pendels gibt es keine Segmente mehr.
    if (!loop && distance >= length) return null;
    for (const sector of this.sectors) {
      const meters = loop ? this.route.wrap(sector.from - distance) : sector.from - distance;
      if (meters > 0 && meters <= notice) return { phase: 'soon', sector, meters, best: this.bests.get(sector.id)?.seconds ?? null };
    }
    return null;
  }
}

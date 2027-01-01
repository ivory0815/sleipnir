import { interpolate } from './ghost';
import { hadDraft, rodeOn, type RideMeta, type RideRecord } from './record';
import type { Route } from './route';

/** Abschnitt einer Strecke mit eigener Bestzeit. Heißt in der Oberfläche „Segment“. */
export interface Sector {
  /** Hängt nur an der Strecke. */
  id: string;
  name: string;
  kind: 'climb' | 'stretch';
  /** Streckenmeter, beide auf derselben Runde. */
  from: number;
  to: number;
  /** Mittlere Steigung, 0,05 = 5 %. */
  grade: number;
}

/** Raster der Suche, m. */
const STEP = 20;
/** Am Start fehlt der Schwung, am Ziel wird gerundet: Dort liegt kein Segment, m. */
const [START_FREE, END_FREE] = [100, 20] as const;
/** Ein Anstieg hat mindestens diese Länge, Höhe und mittlere Steigung. */
const CLIMB = { length: 300, gain: 12, grade: 0.02 } as const;
/** Flacher als das gehört an Fuß und Kuppe nicht zum Anstieg, über TRIM Meter gemessen. */
const EDGE_GRADE = 0.015;
const TRIM = 100;
/** Längere Anstiege werden geteilt, in Stücke von etwa dieser Länge, m. */
const [LONG_CLIMB, CLIMB_PART] = [5000, 3000] as const;
/** Sonst alle paar Kilometer ein Abschnitt; auf langen Touren weiter auseinander. Kürzere Stücke bekommen keinen, außer es gibt gar keinen Anstieg. */
const SLOT = { least: 3000, share: 16, smallest: 2000, alone: 1000 } as const;
const STRETCH = { share: 0.45, least: 800, most: 2500 } as const;
/** Steiler bergab entscheidet nicht der Fahrer über die Zeit. */
const DOWNHILL = -0.015;

const known = new WeakMap<Route, readonly Sector[]>();

/** Segmente einer Strecke, der Reihe nach und ohne Überschneidung. Sie folgen allein aus dem Höhenprofil, dieselbe Strecke hat also immer dieselben. */
export function sectorsOf(route: Route): readonly Sector[] {
  let sectors = known.get(route);
  if (!sectors) known.set(route, (sectors = plan(route)));
  return sectors;
}

type Span = readonly [from: number, to: number];

function plan(route: Route): Sector[] {
  const [begin, end] = [START_FREE, route.length - END_FREE];
  if (end - begin < CLIMB.length) return [];
  const grade = ([from, to]: Span): number => (route.heightAt(to) - route.heightAt(from)) / (to - from);
  const climbs = climbsOf(route, begin, end);
  const parts = climbs.flatMap(([from, to]) => {
    const count = to - from > LONG_CLIMB ? Math.round((to - from) / CLIMB_PART) : 1;
    return Array.from({ length: count }, (_, index): Span => [from + ((to - from) * index) / count, from + ((to - from) * (index + 1)) / count]);
  });
  const slot = Math.max(SLOT.least, route.length / SLOT.share);
  const stretches = [...climbs, [end, end] as Span].flatMap(([to], index) => stretchesIn(route, index > 0 ? climbs[index - 1]![1] : begin, to, slot, climbs.length > 0 ? SLOT.smallest : SLOT.alone));
  const all = [...parts.map((span) => ({ span, kind: 'climb' as const })), ...stretches.map((span) => ({ span, kind: 'stretch' as const }))].sort((a, b) => a.span[0] - b.span[0]);
  const count = { climb: 0, stretch: 0 };
  return all.map(({ span, kind }) => {
    const [from, to] = [Math.round(span[0]), Math.round(span[1])];
    return { id: `${from}-${to}`, name: `${kind === 'climb' ? 'Anstieg' : 'Abschnitt'} ${++count[kind]}`, kind, from, to, grade: grade([from, to]) };
  });
}

/** Anstiege: vom Tiefpunkt bis zum höchsten Punkt, kleine Senken darin zählen mit. Flache Enden fallen weg. */
function climbsOf(route: Route, begin: number, end: number): Span[] {
  const found: Span[] = [];
  let [low, high] = [begin, begin];
  const height = (at: number): number => route.heightAt(at);
  const close = (): void => {
    let [from, to] = [low, high];
    while (to - from > TRIM && height(from + TRIM) - height(from) < EDGE_GRADE * TRIM) from += STEP;
    while (to - from > TRIM && height(to) - height(to - TRIM) < EDGE_GRADE * TRIM) to -= STEP;
    const gain = height(to) - height(from);
    if (to - from >= CLIMB.length && gain >= CLIMB.gain && gain / (to - from) >= CLIMB.grade) found.push([from, to]);
  };
  for (let at = begin; at <= end; at += STEP) {
    if (height(at) > height(high)) high = at;
    // Eine Senke beendet den Anstieg erst, wenn sie einen spürbaren Teil davon wieder nimmt.
    else if (height(at) <= height(low) || height(high) - height(at) > Math.max(5, (height(high) - height(low)) * 0.15)) {
      close();
      low = high = at;
    }
  }
  close();
  return found;
}

/** Abschnitte in einem Stück ohne Anstieg: je Fach einer, dort, wo es am wenigsten bergab geht. */
function stretchesIn(route: Route, from: number, to: number, slot: number, smallest: number): Span[] {
  if (to - from < smallest) return [];
  const count = Math.max(1, Math.round((to - from) / slot));
  const width = (to - from) / count;
  const length = Math.round(Math.min(STRETCH.most, Math.max(STRETCH.least, width * STRETCH.share)) / 100) * 100;
  return Array.from({ length: count }, (_, index): Span | null => {
    const start = from + width * index;
    let best: { at: number; grade: number } | null = null;
    // Von der Mitte des Fachs nach außen: Bei gleicher Güte bleibt Luft zum nächsten Segment.
    const room = (width - length) / 2;
    for (let away = 0; away <= room; away += 50) {
      for (const at of [start + room + away, start + room - away]) {
        const grade = Math.min(0, (route.heightAt(at + length) - route.heightAt(at)) / length);
        if (!best || grade > best.grade + 0.001) best = { at, grade };
      }
    }
    return best && best.grade >= DOWNHILL ? [best.at, best.at + length] : null;
  }).filter((span) => span !== null);
}

/** Eine Fahrt durch ein Segment. places in m ab seinem Beginn, times in s; beide beginnen bei 0. */
export interface SectorTime {
  seconds: number;
  places: number[];
  times: number[];
}

/** Fahrzeit seit Beginn des Segments, zu der diese Fahrt hier war. */
export const timeAt = ({ places, times }: SectorTime, along: number): number => interpolate(places, times, along);

export interface SectorBest extends SectorTime {
  /** Beginn der Fahrt; null = in der laufenden Fahrt gefahren. */
  startedAt: number | null;
}
export type SectorBests = ReadonlyMap<string, SectorBest>;

/** Weiter kommt niemand zwischen zwei Messpunkten: Dort fehlt ein Stück Aufzeichnung, m. */
const MAX_JUMP = 100;

/**
 * Nimmt die Zeit an Segmenten: in der laufenden Fahrt mit jedem Bild, in gespeicherten mit jedem Messpunkt. So
 * kommt beide Male dasselbe heraus. Distanzen zählen auf Runden weiter.
 */
export class SectorClock {
  /** Läuft gerade; places und times wachsen mit. */
  current: { sector: Sector; begin: number; started: number; places: number[]; times: number[] } | null = null;
  private last: { distance: number; seconds: number } | null = null;

  constructor(private readonly route: Route, private readonly sectors: readonly Sector[]) {}

  /** Liefert ein eben beendetes Segment. */
  update(distance: number, seconds: number): { sector: Sector; time: SectorTime } | null {
    const before = this.last;
    if (before && distance < before.distance) this.current = null;
    this.last = { distance, seconds };
    if (!before || distance <= before.distance) return null;
    if (distance - before.distance > MAX_JUMP) {
      this.current = null;
      return null;
    }
    const crossing = (at: number): number => before.seconds + ((seconds - before.seconds) * (at - before.distance)) / (distance - before.distance);
    let done: { sector: Sector; time: SectorTime } | null = null;
    const { current } = this;
    if (current) {
      const { sector, begin, started, places, times } = current;
      const end = begin + sector.to - sector.from;
      if (distance >= end) {
        places.push(sector.to - sector.from);
        times.push(crossing(end) - started);
        done = { sector, time: { seconds: times.at(-1)!, places, times } };
        this.current = null;
      } else if (seconds - started - times.at(-1)! >= 0.9) {
        places.push(distance - begin);
        times.push(seconds - started);
      }
    }
    const { loop, length } = this.route;
    const lap = loop ? Math.floor(distance / length) * length : 0;
    const next = this.current ? undefined : this.sectors.find(({ from }) => before.distance < lap + from && distance >= lap + from);
    if (next) this.current = { sector: next, begin: lap + next.from, started: crossing(lap + next.from), places: [0], times: [0] };
    return done;
  }
}

/** Beste Zeit je Segment in einer Fahrt. Halb gefahrene Segmente und solche mit Lücken in den Messpunkten fehlen. */
export function sectorTimes(route: Route, samples: RideRecord['samples']): Map<string, SectorTime & { count: number }> {
  const clock = new SectorClock(route, sectorsOf(route));
  const best = new Map<string, SectorTime & { count: number }>();
  clock.update(0, 0);
  for (const { distance, seconds } of samples) {
    const done = clock.update(distance, seconds);
    if (!done) continue;
    const old = best.get(done.sector.id);
    const count = (old?.count ?? 0) + 1;
    best.set(done.sector.id, old && old.seconds <= done.time.seconds ? { ...old, count } : { ...done.time, count });
  }
  return best;
}

export interface SectorRides {
  list(): Promise<RideMeta[]>;
  load(id: string): Promise<RideRecord | null>;
}

/** Sucht die eigenen Bestzeiten in allen gespeicherten Fahrten. Gespeichert werden sie nicht: So stimmen sie auch nach Löschen und Import. */
export class SectorFinder {
  /** Zeiten je beendeter Fahrt und Strecke. Beendete Fahrten ändern sich nicht mehr. */
  private readonly known = new Map<string, ReadonlyMap<string, number>>();

  constructor(private readonly rides: SectorRides) {}

  /** Demo-Fahrten zählen nie, Fahrten mit Windschatten nur untereinander. except = diese Fahrt nicht. */
  async bests(route: Route, draft: boolean, except = ''): Promise<Map<string, SectorBest>> {
    if (sectorsOf(route).length === 0) return new Map();
    const fastest = new Map<string, { meta: RideMeta; seconds: number }>();
    for (const meta of await this.rides.list()) {
      if (meta.state !== 'done' || meta.demo || meta.id === except || !rodeOn(meta, route) || hadDraft(meta) !== draft) continue;
      for (const [id, seconds] of await this.timesOf(route, meta.id)) {
        if (seconds < (fastest.get(id)?.seconds ?? Infinity)) fastest.set(id, { meta, seconds });
      }
    }
    const bests = new Map<string, SectorBest>();
    for (const meta of new Set([...fastest.values()].map((entry) => entry.meta))) {
      const record = await this.rides.load(meta.id);
      const times = record && sectorTimes(route, record.samples);
      for (const [id, entry] of fastest) {
        const time = entry.meta === meta && times?.get(id);
        if (time) bests.set(id, { ...time, startedAt: meta.startedAt });
      }
    }
    return bests;
  }

  private async timesOf(route: Route, id: string): Promise<ReadonlyMap<string, number>> {
    const key = `${route.id} ${id}`;
    const cached = this.known.get(key);
    if (cached) return cached;
    const record = await this.rides.load(id);
    const times = new Map([...sectorTimes(route, record?.samples ?? [])].map(([sector, { seconds }]) => [sector, seconds]));
    if (record) this.known.set(key, times);
    return times;
  }
}

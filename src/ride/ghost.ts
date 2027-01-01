import { hadDraft, rodeOn, type RideMeta, type RideRecord } from './record';
import { Track, type Route } from './route';

export type GhostChoice = 'aus' | 'bestzeit' | 'original';

export const GHOST_OPTIONS: readonly { value: GhostChoice; label: string }[] = [
  { value: 'aus', label: 'Ohne' },
  { value: 'bestzeit', label: 'Bestzeit' },
  { value: 'original', label: 'Originaltour' },
];

/** Welcher Geist mitfährt. Steht in der Sicherung der Fahrt, damit nach dem Neuladen derselbe weiterfährt. */
export type GhostRef = { kind: 'original' } | { kind: 'bestzeit'; ride: string; lap: number };

/** Stand gegenüber dem Geist: positiv = vor ihm. */
export interface GhostGap {
  meters: number;
  seconds: number;
}

/**
 * Mitfahrer aus einer früheren Fahrt: Ort zur Fahrzeit und umgekehrt. Er hängt nur an der Fahrzeit der
 * laufenden Fahrt und hat keinen eigenen Zustand. Pausen und Wiederherstellung stimmen damit von selbst.
 * Auf Rundkursen fährt er seine Runde immer wieder, von A nach B wartet er am Ziel.
 */
export class Ghost {
  /** Zeit für die Strecke bzw. eine Runde, s. */
  readonly duration: number;
  private readonly length: number;

  /** places in m ab dem Start, times in s; beide beginnen bei 0, fallen nie und reichen genau einmal über die Strecke. */
  constructor(
    private readonly places: ArrayLike<number>,
    private readonly times: ArrayLike<number>,
    private readonly loop: boolean,
  ) {
    this.length = places[places.length - 1]!;
    this.duration = times[times.length - 1]!;
  }

  /** Gesamtdistanz nach so vielen Sekunden Fahrzeit; auf Runden zählt sie weiter. */
  distanceAt(seconds: number): number {
    return this.follow(this.times, this.places, this.duration, this.length, seconds);
  }

  /** Fahrzeit, zu der er an dieser Gesamtdistanz war. */
  timeAt(distance: number): number {
    return this.follow(this.places, this.times, this.length, this.duration, distance);
  }

  /** Mittleres Tempo rund um diesen Zeitpunkt, m/s. */
  speedAt(seconds: number): number {
    const from = Math.max(0, seconds - 1);
    return (this.distanceAt(seconds + 1) - this.distanceAt(from)) / (seconds + 1 - from);
  }

  gap(distance: number, seconds: number): GhostGap {
    return { meters: distance - this.distanceAt(seconds), seconds: this.timeAt(distance) - seconds };
  }

  private follow(from: ArrayLike<number>, to: ArrayLike<number>, span: number, gain: number, value: number): number {
    if (value <= 0) return 0;
    const lap = this.loop ? Math.floor(value / span) : 0;
    const at = value - lap * span;
    if (at >= span) return (lap + 1) * gain;
    return lap * gain + interpolate(from, to, at);
  }
}

/** Wert von to an der Stelle at in from (nie fallend). Steht from dort still, gilt das Ende des Stillstands. */
export function interpolate(from: ArrayLike<number>, to: ArrayLike<number>, at: number): number {
  let [low, high] = [0, from.length - 1];
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (from[middle]! <= at) low = middle;
    else high = middle;
  }
  const span = from[high]! - from[low]!;
  const t = span > 0 ? Math.min(1, Math.max(0, (at - from[low]!) / span)) : 1;
  return to[low]! + (to[high]! - to[low]!) * t;
}

/** Die aufgezeichnete Fahrt einer importierten Tour, falls die Datei Zeiten hatte. */
export function originalGhost(route: Route): Ghost | null {
  if (!(route instanceof Track) || !route.data.times) return null;
  const { times } = route.data;
  const step = route.length / (times.length - 1);
  return new Ghost(Float64Array.from(times, (_, index) => index * step), times, route.loop);
}

/** Bis hierhin gilt eine Strecke als ganz gefahren: Gespeicherte Distanzen sind gerundet, m. */
const TOLERANCE = 1;
/** Weiter kommt niemand zwischen zwei Messpunkten: Dort fehlt ein Stück Aufzeichnung, m. */
const MAX_JUMP = 100;

/** Ganze Strecken bzw. Runden in einer Fahrt. */
function lapsIn(route: Route, distance: number): number {
  const laps = Math.floor((distance + TOLERANCE) / route.length);
  return route.loop ? laps : Math.min(1, laps);
}

/** Geist aus einer Runde einer gespeicherten Fahrt, von A nach B ist es immer Runde 0. null = nicht vollständig aufgezeichnet. */
export function ghostOfLap(route: Route, { samples }: Pick<RideRecord, 'samples'>, lap: number): Ghost | null {
  const [begin, end] = [lap * route.length, (lap + 1) * route.length];
  const places: number[] = [];
  const times: number[] = [];
  let started = 0;
  let before = { distance: 0, seconds: 0 };
  /** Fahrzeit an einer Stelle zwischen dem vorigen Messpunkt und diesem. */
  const crossing = (sample: typeof before, at: number): number =>
    before.seconds + ((sample.seconds - before.seconds) * (at - before.distance)) / (sample.distance - before.distance);
  if (lap === 0) {
    places.push(0);
    times.push(0);
  }
  for (const [index, { distance, seconds }] of samples.entries()) {
    const last = index === samples.length - 1;
    // Der letzte Messpunkt darf durch das Runden knapp vor dem Ziel liegen.
    const sample = { distance: last && Math.abs(distance - end) < TOLERANCE ? Math.max(distance, end) : distance, seconds };
    if (sample.distance < before.distance || sample.seconds < before.seconds) return null;
    if (sample.distance > begin && sample.distance - before.distance > MAX_JUMP) return null;
    if (places.length === 0 && sample.distance > begin) {
      started = crossing(sample, begin);
      places.push(0);
      times.push(0);
    }
    if (sample.distance >= end) {
      places.push(route.length);
      times.push(crossing(sample, end) - started);
      return times.at(-1)! > 0 ? new Ghost(places, times, route.loop) : null;
    }
    if (places.length > 0) {
      places.push(sample.distance - begin);
      times.push(sample.seconds - started);
    }
    before = sample;
  }
  return null;
}

export interface GhostRides {
  list(): Promise<RideMeta[]>;
  load(id: string): Promise<RideRecord | null>;
}

export interface GhostPick {
  ref: GhostRef;
  ghost: Ghost;
}

export interface BestPick extends GhostPick {
  /** Beginn der Fahrt mit der Bestzeit. */
  startedAt: number;
}

/** Sucht den passenden Geist zu einer Strecke. */
export class GhostFinder {
  /** Schnellste Runde je beendeter Fahrt und Strecke. Beendete Fahrten ändern sich nicht mehr. */
  private readonly known = new Map<string, { lap: number; seconds: number } | null>();

  constructor(private readonly rides: GhostRides) {}

  /** Eigene Bestzeit: schnellste vollständige Fahrt, auf Rundkursen die schnellste Runde. Demo-Fahrten zählen nur in der Demo und umgekehrt, Fahrten mit Windschatten nur untereinander. */
  async best(route: Route, demo: boolean, draft = false): Promise<BestPick | null> {
    let best: { meta: RideMeta; lap: number; seconds: number } | null = null;
    for (const meta of await this.rides.list()) {
      if (meta.state !== 'done' || meta.demo !== demo || !rodeOn(meta, route) || hadDraft(meta) !== draft) continue;
      const found = await this.fastest(route, meta);
      if (found && (!best || found.seconds < best.seconds)) best = { meta, ...found };
    }
    if (!best) return null;
    const { meta, lap } = best;
    const pick = await this.find(route, { kind: 'bestzeit', ride: meta.id, lap });
    return pick && { ...pick, startedAt: meta.startedAt };
  }

  /** null = diese Wahl gibt es für die Strecke (noch) nicht. */
  async choose(route: Route, choice: GhostChoice, demo: boolean, draft = false): Promise<GhostPick | null> {
    if (choice === 'bestzeit') return this.best(route, demo, draft);
    return choice === 'original' ? this.find(route, { kind: 'original' }) : null;
  }

  /** Genau dieser Geist, z. B. zum Fortsetzen. null = die Fahrt oder die Zeiten gibt es nicht mehr. */
  async find(route: Route, ref: GhostRef): Promise<GhostPick | null> {
    if (ref.kind === 'original') {
      const ghost = originalGhost(route);
      return ghost && { ref, ghost };
    }
    const record = await this.rides.load(ref.ride);
    const ghost = record && ghostOfLap(route, record, ref.lap);
    return ghost && { ref, ghost };
  }

  private async fastest(route: Route, { id, summary }: RideMeta): Promise<{ lap: number; seconds: number } | null> {
    const laps = lapsIn(route, summary.distance);
    if (laps === 0) return null;
    const key = `${route.id} ${id}`;
    const cached = this.known.get(key);
    if (cached !== undefined) return cached;
    const record = await this.rides.load(id);
    let fastest: { lap: number; seconds: number } | null = null;
    for (let lap = 0; record && lap < laps; lap++) {
      const seconds = ghostOfLap(route, record, lap)?.duration;
      if (seconds !== undefined && (!fastest || seconds < fastest.seconds)) fastest = { lap, seconds };
    }
    this.known.set(key, fastest);
    return fastest;
  }
}

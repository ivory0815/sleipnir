import { shelterBehind, NOTICEABLE } from './draft';
import { interpolate, type GhostGap } from './ghost';
import { followDrive, stepSpeed, type PhysicsParameters } from './physics';
import type { Route } from './route';

/** Farbe und Name jedes Tempomachers, immer in dieser Reihenfolge. */
export const PACER_LOOKS = [
  { name: 'Rot', color: '#e8414a' },
  { name: 'Gelb', color: '#ffc933' },
  { name: 'Lila', color: '#9a62f0' },
] as const;
export const MAX_PACERS = PACER_LOOKS.length;
export const PACER_WATTS = { min: 30, max: 600 } as const;

/** Vorschläge in % der FTP, je Tempomacher einer. Der mittlere gilt, solange nichts gewählt ist. */
export const PACER_PRESETS = [
  { label: 'Locker', shares: [50, 60, 70] },
  { label: 'Mittel', shares: [65, 80, 95] },
  { label: 'Hart', shares: [80, 95, 110] },
] as const;

export const clampPacerWatts = (watts: number): number => Math.min(PACER_WATTS.max, Math.max(PACER_WATTS.min, Math.round(watts)));

/** Vorschlag in Watt, auf 5 W gerundet. */
export const suggestWatts = (share: number, ftpWatts: number): number => clampPacerWatts(Math.round((ftpWatts * share) / 500) * 5);

export interface PacerChoice {
  ftpWatts: number;
  /** Zahl der Tempomacher, 0 = ohne. */
  pacers: number;
  /** Watt je Tempomacher, 0 = Vorschlag aus der FTP. */
  pacerWatts: readonly number[];
  draft: boolean;
}

export const wattsOf = ({ ftpWatts, pacerWatts }: PacerChoice, index: number): number => pacerWatts[index] || suggestWatts(PACER_PRESETS[1].shares[index]!, ftpWatts);
export const chosenWatts = (choice: PacerChoice): number[] => Array.from({ length: choice.pacers }, (_, index) => wattsOf(choice, index));
/** Windschatten gibt es nur mit Tempomachern. */
export const draftChosen = ({ pacers, draft }: PacerChoice): boolean => pacers > 0 && draft;

/** Steht in der Sicherung der Fahrt. Tempo fehlt: Nach dem Fortsetzen beginnen alle wieder im Stand. */
export interface PacerState {
  draft: boolean;
  /** Zeit im Windschatten, s. */
  sheltered: number;
  riders: { watts: number; distance: number }[];
}

/** Bleibt an der gespeicherten Fahrt. */
export interface PacerResult {
  watts: number[];
  /** Windschatten war an. Solche Fahrten haben eigene Bestzeiten. */
  draft: boolean;
  sheltered: number;
}

export const newPacerState = (choice: PacerChoice): PacerState | null =>
  choice.pacers > 0 ? { draft: choice.draft, sheltered: 0, riders: chosenWatts(choice).map((watts) => ({ watts, distance: 0 })) } : null;

/** null = kaputt oder nicht vorhanden. */
export function checkPacerResult(value: unknown): PacerResult | null {
  if (typeof value !== 'object' || value === null) return null;
  const { watts, draft, sheltered } = value as Record<string, unknown>;
  if (!Array.isArray(watts) || watts.length === 0 || watts.length > MAX_PACERS) return null;
  if (!watts.every((entry): entry is number => typeof entry === 'number' && Number.isFinite(entry) && entry >= 0)) return null;
  return { watts: [...watts], draft: draft === true, sheltered: typeof sheltered === 'number' && Number.isFinite(sheltered) && sheltered >= 0 ? sheltered : 0 };
}

/** Wann jemand wo war, ein Punkt je Sekunde. Daraus wird der Abstand in Sekunden. */
class Trail {
  private readonly places: number[];
  private readonly times: number[];

  constructor(distance: number, seconds: number) {
    this.places = [distance];
    this.times = [seconds];
  }

  note(distance: number, seconds: number): void {
    if (seconds - this.times.at(-1)! < 1) return;
    this.places.push(distance);
    this.times.push(seconds);
  }

  /** Fahrzeit an dieser Stelle. Vor dem ersten Punkt (fortgesetzte Fahrt) gilt das mittlere Tempo. */
  timeAt(place: number): number {
    const [first, start] = [this.places[0]!, this.times[0]!];
    if (place < first) return start - (first - place) * (start / first);
    return interpolate(this.places, this.times, place);
  }
}

/** Ein Tempomacher in diesem Augenblick. */
export interface Pacer {
  readonly watts: number;
  /** Gesamtdistanz, m; auf Runden zählt sie weiter. */
  distance: number;
  /** Distanz einen Schritt vorher, damit das Bild nicht ruckelt. */
  previous: number;
  speed: number;
  drive: number;
}

/** Abstand voraus. Auf Rundkursen zählt der kürzere Weg: Auch wer überrundet wird, ist gleich nebenan. */
export function aheadOnRoad(route: Route, other: number, own: number): number {
  if (!route.loop) return other - own;
  const ahead = route.wrap(other - own);
  return ahead > route.length / 2 ? ahead - route.length : ahead;
}

/**
 * Virtuelle Mitfahrer mit festen Watt. Sie rechnen im selben Takt und mit derselben Physik wie der Fahrer, treten immer
 * durch und fahren mit seinem ersten Tritt los. Windschatten bekommt nur der Fahrer, sie selbst stehen immer im Wind.
 */
export class PacerField {
  readonly riders: readonly Pacer[];
  readonly draft: boolean;
  sheltered: number;
  /** Ersparnis des Fahrers gerade jetzt, 0 = keine. */
  shelter = 0;
  private started = false;
  private readonly own: Trail;
  private readonly trails: readonly Trail[];

  constructor(private readonly course: Route, private readonly physics: PhysicsParameters, state: PacerState, distance = 0, seconds = 0) {
    this.draft = state.draft;
    this.sheltered = state.sheltered;
    this.riders = state.riders.map((rider) => ({ watts: rider.watts, distance: rider.distance, previous: rider.distance, speed: 0, drive: 0 }));
    this.own = new Trail(distance, seconds);
    this.trails = this.riders.map((rider) => new Trail(rider.distance, seconds));
  }

  /** Vor dem Schritt des Fahrers: Ersparnis hinter dem, der am meisten Wind abhält. */
  shelterAt(distance: number, seconds: number): number {
    this.shelter = 0;
    if (this.draft) for (const rider of this.riders) this.shelter = Math.max(this.shelter, shelterBehind(aheadOnRoad(this.course, rider.distance, distance), rider.speed));
    if (this.shelter >= NOTICEABLE) this.sheltered += seconds;
    return this.shelter;
  }

  /** Nach dem Schritt des Fahrers. pedalling = er tritt; seconds = Fahrzeit danach. */
  step(step: number, pedalling: boolean, distance: number, seconds: number): void {
    this.started ||= pedalling;
    const { course, physics } = this;
    this.own.note(distance, seconds);
    for (const [index, rider] of this.riders.entries()) {
      rider.previous = rider.distance;
      if (!this.started) continue;
      const before = rider.speed;
      rider.drive = followDrive(rider.drive, rider.watts, step);
      rider.speed = stepSpeed(before, rider.drive, course.gradeAt(rider.distance), step, physics);
      rider.distance += ((before + rider.speed) / 2) * step;
      if (!course.loop && rider.distance >= course.length) {
        rider.distance = course.length;
        rider.speed = rider.drive = 0;
      }
      this.trails[index]!.note(rider.distance, seconds);
    }
  }

  /** Stand des Fahrers gegenüber einem Tempomacher, positiv = vor ihm. Sekunden: So lange ist es her, dass der Vordere an der Stelle des Hinteren war. */
  gap(index: number, distance: number, seconds: number): GhostGap {
    const { distance: other } = this.riders[index]!;
    const meters = distance - other;
    if (meters === 0) return { meters: 0, seconds: 0 };
    const time = Math.max(0, seconds - (meters > 0 ? this.own.timeAt(other) : this.trails[index]!.timeAt(distance)));
    return { meters, seconds: meters > 0 ? time : -time };
  }

  state(): PacerState {
    return { draft: this.draft, sheltered: this.sheltered, riders: this.riders.map(({ watts, distance }) => ({ watts, distance })) };
  }

  result(): PacerResult {
    return { watts: this.riders.map(({ watts }) => watts), draft: this.draft, sheltered: Math.round(this.sheltered) };
  }
}

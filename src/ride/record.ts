import type { GhostRef } from './ghost';
import type { PacerResult } from './pacers';
import type { Route } from './route';
import type { RideSummary, SessionSnapshot } from './session';
import type { WorkoutResult } from '../workout/result';

/** Gespeicherte Fahrt, ohne DOM und ohne Datenbank. */

/** Messpunkt, einer je Sekunde Uhrzeit, in der die Fahrt lief. */
export interface RideSample {
  /** Uhrzeit, ganze Sekunden seit 1970. In einer Fahrt streng aufsteigend. */
  t: number;
  /** Fahrzeit ohne Pausen, s. */
  seconds: number;
  /** Mittel seit dem vorigen Messpunkt. */
  watts: number;
  cadence: number | null;
  /** m/s */
  speed: number;
  /** m */
  distance: number;
  /** Verhältnis, 0,05 = 5 %. */
  grade: number;
  /** m */
  height: number;
  heartRate: number | null;
}

/** Zeitnahme läuft oder steht. Uhrzeit in ms. Beginnt mit start, dann immer abwechselnd. */
export interface TimerEvent {
  t: number;
  type: 'start' | 'stop';
}

export interface RideMeta {
  id: string;
  /** active = nie ordentlich beendet, also nach einem Absturz wiederherstellbar. */
  state: 'active' | 'done';
  /** Simulierte Sensoren. */
  demo: boolean;
  course: string;
  /** Kennung der Strecke zum Fortsetzen. Fehlt in älteren Fahrten, die alle auf der Fjellrunde waren. */
  courseId?: string;
  startedAt: number;
  /** Letzter Zeitpunkt, zu dem die Fahrt lief und aufgezeichnet wurde, ms. */
  endedAt: number;
  events: TimerEvent[];
  summary: RideSummary;
  /** Nur solange die Fahrt fortgesetzt werden kann. */
  snapshot: SessionSnapshot | null;
  /** Geist, der mitfährt. Wie snapshot nur bis zum Ende der Fahrt. */
  ghost?: GhostRef;
  /** Gefahrenes Training mit seinen Blöcken. Fehlt in freien Fahrten. */
  workout?: WorkoutResult;
  /** Tempomacher und ob Windschatten an war. Fehlt in Fahrten ohne Tempomacher und in älteren. */
  pacers?: PacerResult;
}

export interface RideRecord extends RideMeta {
  samples: RideSample[];
}

/** Ohne Kennung: aus der Zeit, als es nur die Fjellrunde gab. */
export const rodeOn = ({ courseId = 'fjellrunde' }: Pick<RideMeta, 'courseId'>, { id }: Pick<Route, 'id'>): boolean => courseId === id;

/** Mit Windschatten geht es bei gleichen Watt schneller: Solche Zeiten stehen für sich. */
export const hadDraft = ({ pacers }: Pick<RideMeta, 'pacers'>): boolean => pacers?.draft === true;

/** Beendet eine Fahrt; eine noch laufende Zeitnahme endet mit der letzten Aufzeichnung. */
export function closeRide({ ghost: _, ...record }: RideRecord): RideRecord {
  return { ...record, state: 'done', snapshot: null, events: closeEvents(record) };
}

export function closeEvents({ events, endedAt }: Pick<RideMeta, 'events' | 'endedAt'>): TimerEvent[] {
  const last = events.at(-1);
  return last?.type === 'start' ? [...events, { t: Math.max(last.t, endedAt), type: 'stop' }] : [...events];
}

export interface RideSegment {
  start: number;
  stop: number;
  samples: RideSample[];
}

/** Abschnitte zwischen den Pausen mit ihren Messpunkten. Kein Messpunkt geht dabei verloren. */
export function segmentsOf(record: RideRecord): RideSegment[] {
  const events = closeEvents(record);
  const segments: RideSegment[] = [];
  for (let index = 0; index + 1 < events.length; index += 2) {
    segments.push({ start: events[index]!.t, stop: events[index + 1]!.t, samples: [] });
  }
  if (segments.length === 0) segments.push({ start: record.startedAt, stop: record.endedAt, samples: [] });
  let current = 0;
  for (const sample of record.samples) {
    while (current < segments.length - 1 && sample.t * 1000 > segments[current]!.stop) current++;
    segments[current]!.samples.push(sample);
  }
  return segments;
}

/** "sleipnir-2026-12-29-1405", Ortszeit. */
export function fileStem({ startedAt, demo }: Pick<RideMeta, 'startedAt' | 'demo'>): string {
  const date = new Date(startedAt);
  const pad = (value: number): string => String(value).padStart(2, '0');
  const day = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  return `sleipnir-${demo ? 'demo-' : ''}${day}-${pad(date.getHours())}${pad(date.getMinutes())}`;
}

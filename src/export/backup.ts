import { checkTrack } from '../ride/gpx';
import { checkPacerResult } from '../ride/pacers';
import { closeRide, type RideMeta, type RideRecord, type RideSample, type TimerEvent } from '../ride/record';
import type { TrackData } from '../ride/route';
import type { RideSummary } from '../ride/session';
import { parseSettings, type Settings } from '../settings';
import { checkWorkoutResult } from '../workout/result';
import { checkWorkout, type Workout } from '../workout/workout';

const FORMAT = 'sleipnir-backup';
const VERSION = 1;

/** Messpunkte stehen als Zeilen in dieser Reihenfolge, das spart gegenüber Objekten zwei Drittel. */
const FIELDS = ['t', 'seconds', 'watts', 'cadence', 'speed', 'distance', 'grade', 'height', 'heartRate'] as const satisfies readonly (keyof RideSample)[];
const NULLABLE: readonly string[] = ['cadence', 'heartRate'];

export interface Backup {
  createdAt: number;
  settings: Settings;
  rides: RideRecord[];
  /** Importierte Strecken. */
  routes: TrackData[];
  /** Eigene Trainings. */
  workouts: Workout[];
  /** Fahrten, Strecken und Trainings, die nicht lesbar waren. */
  damaged: number;
  damagedRoutes: number;
  damagedWorkouts: number;
}

export interface BackupContent {
  settings: Settings;
  routes: readonly TrackData[];
  workouts: readonly Workout[];
}

/**
 * Das Backup in Stücken, die aneinandergehängt die Datei ergeben. Die Fahrten kommen einzeln, damit nie alle
 * zugleich im Speicher liegen müssen. Auch nicht beendete kommen hinein, dann als beendet.
 */
export async function* backupParts(rides: AsyncIterable<RideRecord>, content: BackupContent, now: number): AsyncGenerator<string> {
  yield headOf(content, now);
  let first = true;
  for await (const ride of rides) {
    yield (first ? '' : ',') + rideText(ride);
    first = false;
  }
  yield TAIL;
}

/** Dasselbe am Stück. */
export function createBackup(rides: readonly RideRecord[], settings: Settings, now: number, routes: readonly TrackData[] = [], workouts: readonly Workout[] = []): string {
  return headOf({ settings, routes, workouts }, now) + rides.map(rideText).join(',') + TAIL;
}

const TAIL = ']}';

/** Alles vor der ersten Fahrt. */
function headOf({ settings, routes, workouts }: BackupContent, now: number): string {
  return `${JSON.stringify({ format: FORMAT, version: VERSION, createdAt: now, settings, routes, workouts, sampleFields: FIELDS }).slice(0, -1)},"rides":[`;
}

function rideText(ride: RideRecord): string {
  const { samples, ...meta } = closeRide(ride);
  return JSON.stringify({ ...meta, samples: samples.map((sample) => FIELDS.map((field) => sample[field])) });
}

/** Wirft nur, wenn die Datei als Ganzes kein Backup ist. Kaputte Fahrten zählt damaged. */
export function parseBackup(text: string): Backup {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('Die Datei ist kein lesbares JSON.');
  }
  if (!isObject(data) || data['format'] !== FORMAT || !Array.isArray(data['rides'])) {
    throw new Error('Die Datei ist kein Sleipnir-Backup.');
  }
  if (data['version'] !== VERSION) throw new Error(`Backup-Version ${String(data['version'])} wird nicht unterstützt.`);
  const rides = new Map<string, RideRecord>();
  let damaged = 0;
  for (const entry of data['rides']) {
    const ride = parseRide(entry, data['sampleFields']);
    if (ride) rides.set(ride.id, ride);
    else damaged++;
  }
  // Strecken und Trainings dürfen fehlen.
  const listed: unknown[] = Array.isArray(data['routes']) ? data['routes'] : [];
  const routes = new Map(listed.flatMap((entry) => checkTrack(entry) ?? []).map((track) => [track.id, track]));
  const trainings: unknown[] = Array.isArray(data['workouts']) ? data['workouts'] : [];
  const workouts = new Map(trainings.flatMap((entry) => checkWorkout(entry) ?? []).map((workout) => [workout.id, workout]));
  return {
    createdAt: isNumber(data['createdAt']) ? data['createdAt'] : 0,
    settings: parseSettings(JSON.stringify(data['settings'] ?? null)),
    rides: [...rides.values()],
    routes: [...routes.values()],
    workouts: [...workouts.values()],
    damaged,
    damagedRoutes: listed.filter((entry) => !checkTrack(entry)).length,
    damagedWorkouts: trainings.filter((entry) => !checkWorkout(entry)).length,
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function isNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}
/** Uhrzeit in ms, die ein Datum ergibt und in FIT darstellbar ist. */
function isTime(value: unknown): value is number {
  return isNumber(value) && value > 631_065_600_000 && value < 4_000_000_000_000;
}

function parseRide(entry: unknown, fields: unknown): RideRecord | null {
  if (!isObject(entry) || !Array.isArray(fields) || !Array.isArray(entry['samples'])) return null;
  const { id, demo, course, courseId, startedAt, endedAt } = entry;
  if (typeof id !== 'string' || id === '' || typeof course !== 'string') return null;
  if (!isTime(startedAt) || !isTime(endedAt) || endedAt < startedAt) return null;
  const events = parseEvents(entry['events']);
  const summary = parseSummary(entry['summary']);
  const samples = parseSamples(entry['samples'], fields);
  if (!events || !summary || !samples) return null;
  const meta: RideMeta = { id, state: 'done', demo: demo === true, course, startedAt, endedAt, events, summary, snapshot: null };
  if (typeof courseId === 'string') meta.courseId = courseId;
  const workout = checkWorkoutResult(entry['workout']);
  if (workout) meta.workout = workout;
  const pacers = checkPacerResult(entry['pacers']);
  if (pacers) meta.pacers = pacers;
  return closeRide({ ...meta, samples });
}

function parseEvents(value: unknown): TimerEvent[] | null {
  if (!Array.isArray(value)) return null;
  const events: TimerEvent[] = [];
  for (const entry of value) {
    const type = events.length % 2 === 0 ? 'start' : 'stop';
    if (!isObject(entry) || !isTime(entry['t']) || entry['type'] !== type || entry['t'] < (events.at(-1)?.t ?? 0)) return null;
    events.push({ t: entry['t'], type });
  }
  return events;
}

function parseSummary(value: unknown): RideSummary | null {
  if (!isObject(value)) return null;
  const required = ['seconds', 'distance', 'ascent', 'workKj', 'averageWatts', 'maxWatts', 'averageSpeed', 'maxSpeed'] as const;
  const optional = ['averageCadence', 'maxCadence', 'averageHeartRate', 'maxHeartRate'] as const;
  const summary: Record<string, number | null> = {};
  for (const key of required) {
    const number = value[key];
    if (!isNumber(number) || number < 0) return null;
    summary[key] = number;
  }
  for (const key of optional) {
    const number = value[key];
    summary[key] = isNumber(number) && number >= 0 ? number : null;
  }
  const { drinkMl } = value;
  if (isNumber(drinkMl) && drinkMl >= 0) summary['drinkMl'] = drinkMl;
  return summary as unknown as RideSummary;
}

function parseSamples(rows: unknown[], fields: unknown[]): RideSample[] | null {
  const columns = FIELDS.map((field) => fields.indexOf(field));
  if (columns.includes(-1)) return null;
  const samples: RideSample[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) return null;
    const sample: Record<string, number | null> = {};
    for (const [index, field] of FIELDS.entries()) {
      const value: unknown = row[columns[index]!];
      if (isNumber(value)) sample[field] = value;
      else if (value === null && NULLABLE.includes(field)) sample[field] = null;
      else return null;
    }
    const parsed = sample as unknown as RideSample;
    if (!isTime(parsed.t * 1000) || parsed.t <= (samples.at(-1)?.t ?? 0)) return null;
    samples.push(parsed);
  }
  return samples;
}

import { OVERPASS_URL } from '../config';
import type { TrackData } from '../ride/route';
import { emptySurroundings, isCurrent, openCells, type Surroundings } from '../ride/surroundings';
import { classify, insert, Path, Projection, WANTED } from './classify';
import { BUILDING_REACH } from './places';

/**
 * Fragt die Umgebung einer Tour bei Overpass ab, der Suchmaschine über OpenStreetMap. Ein Gemeinschaftsdienst:
 * immer nur eine Anfrage zugleich, dazwischen eine Pause, und wenn er voll ist, wird gewartet statt gedrängelt.
 * Die Adresse steht in config.ts.
 */

export type OverpassErrorKind =
  /** Keine Antwort, auch 502. */
  | 'offline'
  /** Unter der Adresse antwortet kein Kartendienst. */
  | 'missing'
  /** Zu viele Anfragen oder Dienst ausgelastet. */
  | 'busy'
  /** Das Stück ist zu groß für eine Antwort. */
  | 'heavy'
  | 'server'
  | 'aborted';

export class OverpassError extends Error {
  override readonly name = 'OverpassError';
  constructor(
    readonly kind: OverpassErrorKind,
    message: string,
    /** Sekunden bis zum nächsten sinnvollen Versuch, falls der Dienst sie nennt. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
  }
}

export interface OverpassEnv {
  url: string;
  fetch: typeof fetch;
  /** Wartet und kommt bei Abbruch sofort zurück. */
  wait(ms: number, signal: AbortSignal): Promise<void>;
  now(): number;
}

export interface LoadResult {
  /** Alles, was angekommen ist. null = nichts Neues. */
  surroundings: Surroundings | null;
  complete: boolean;
  /** Grund, falls etwas fehlt. */
  problem: OverpassError | null;
}

/** Länge eines Stücks je Anfrage, m. */
const PIECE = 8000;
/** Kürzer wird nicht mehr geteilt, m. */
const SMALLEST = 1500;
const REACH = 130;
const PAUSE_MS = 2000;
/** Wartezeiten, wenn der Dienst voll ist. */
const RETRY_MS = [15_000, 40_000] as const;
const LONGEST_WAIT_MS = 90_000;
/** Etwas mehr als das Limit in der Anfrage. */
const TIMEOUT_MS = 75_000;
const MAX_ANSWER = 30_000_000;

/** Anfrage für einen Linienzug "lat,lon,lat,lon". */
export function queryFor(line: string): string {
  const areas = ['landuse', 'natural', 'leisure'] as const;
  const filter = (key: keyof typeof WANTED): string => `["${key}"~"^(${WANTED[key].join('|')})$"]`;
  const start = line.split(',', 2).join(',');
  return [
    '[out:json][timeout:50][maxsize:268435456];',
    // around findet nur Ränder in der Nähe. Wer ein ganzes Stück mitten durch einen großen Wald fährt, steckt schon am Anfang darin.
    `is_in(${start})->.i;`,
    '(',
    ...areas.map((key) => `way${filter(key)}(around:${REACH},${line});`),
    ...areas.map((key) => `way(pivot.i)${filter(key)};`),
    `way${filter('waterway')}(around:${REACH},${line});`,
    `way["highway"]["bridge"](around:15,${line});`,
    ');out tags geom qt;',
    '(',
    ...(['landuse', 'natural'] as const).flatMap((key) => [`rel${filter(key)}["type"="multipolygon"](around:${REACH},${line});`, `rel(pivot.i)${filter(key)}["type"="multipolygon"];`]),
    ');out geom qt;',
    `nwr["amenity"="place_of_worship"]["religion"="christian"](around:200,${line});out tags center qt;`,
    // Mit Umriss und Art: Daraus werden Größe, Ausrichtung und Modell.
    '(',
    `way["building"](around:${BUILDING_REACH},${line});`,
    `rel["building"]["type"="multipolygon"](around:${BUILDING_REACH},${line});`,
    ');out tags geom qt 9000;',
    // Fahrstraßen, die in der Nähe beginnen oder kreuzen. 40 m: Die erste Kreuzung zerteilt oft schon den Abzweig.
    `way${filter('highway')}(around:40,${line});out tags geom qt;`,
  ].join('\n');
}

export class Overpass {
  constructor(private readonly env: OverpassEnv) {}

  /**
   * Holt, was noch fehlt. Wirft nie: Was schon da ist, bleibt auch bei Abbruch oder Störung brauchbar.
   * progress nennt den Anteil 0..1 und, falls gewartet wird, den Grund.
   */
  async load(track: TrackData, signal: AbortSignal, progress: (share: number, waiting: boolean) => void = () => {}): Promise<LoadResult> {
    const { origin } = track;
    if (!origin) return { surroundings: null, complete: false, problem: new OverpassError('server', 'Zu dieser Strecke ist kein Ort gespeichert.') };
    const path = new Path(track);
    const projection = new Projection(origin);
    let whole = track.surroundings ?? emptySurroundings(track.length);
    let problem: OverpassError | null = null;
    let changed = false;
    const open = missingPieces(openCells(whole), Math.max(1, Math.round(PIECE / path.cell)));
    const total = open.reduce((sum, [from, to]) => sum + to - from, 0);
    let done = 0;
    let first = true;
    for (let piece = open.shift(); piece; piece = open.shift()) {
      const [from, to] = piece;
      progress(done / total, false);
      const line = path.outline(from, to, 15).map((place) => {
        const { lat, lon } = projection.toEarth(place);
        return `${lat.toFixed(5)},${lon.toFixed(5)}`;
      });
      try {
        if (!first) await this.pause(PAUSE_MS, signal);
        first = false;
        const elements = await this.ask(queryFor(line.join(',')), signal, () => progress(done / total, true));
        whole = insert(whole, classify(elements, path, projection, from, to), track.length, this.env.now());
        changed = true;
        done += to - from;
      } catch (error) {
        const reason = error instanceof OverpassError ? error : new OverpassError('server', `Die Antwort ist nicht lesbar: ${String(error)}`);
        if (reason.kind === 'heavy') {
          if ((to - from) * path.cell > SMALLEST * 2) {
            const middle = Math.round((from + to) / 2);
            open.unshift([from, middle], [middle, to]);
          } else {
            problem = reason;
            done += to - from;
          }
          continue;
        }
        problem = reason;
        break;
      }
    }
    return { surroundings: changed ? whole : null, complete: isCurrent(whole), problem };
  }

  private async pause(ms: number, signal: AbortSignal): Promise<void> {
    await this.env.wait(ms, signal);
    if (signal.aborted) throw new OverpassError('aborted', 'Abgebrochen.');
  }

  /** Eine Anfrage. Ist der Dienst voll, zwei weitere Versuche mit Abstand. */
  async ask(query: string, signal: AbortSignal, waiting: () => void): Promise<unknown[]> {
    for (let tries = 0; ; tries++) {
      try {
        return await this.request(query, signal);
      } catch (error) {
        const wait = RETRY_MS[tries];
        if (!(error instanceof OverpassError) || error.kind !== 'busy' || wait === undefined) throw error;
        waiting();
        await this.pause(Math.min(LONGEST_WAIT_MS, Math.max(wait, (error.retryAfter ?? 0) * 1000)), signal);
      }
    }
  }

  private async request(query: string, signal: AbortSignal): Promise<unknown[]> {
    const aborted = (): OverpassError => new OverpassError('aborted', 'Abgebrochen.');
    if (signal.aborted) throw aborted();
    const controller = new AbortController();
    const stop = (): void => controller.abort();
    signal.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, TIMEOUT_MS);
    let response: Response;
    let text: string;
    try {
      response = await this.env.fetch(this.env.url, {
        method: 'POST',
        body: query,
        headers: { 'Content-Type': 'text/plain;charset=UTF-8' },
        cache: 'no-store',
        credentials: 'omit',
        // Nur die Herkunft der Seite: Der Betreiber soll erkennen können, wer fragt.
        referrerPolicy: 'strict-origin',
        redirect: 'error',
        signal: controller.signal,
      });
      text = await readText(response);
    } catch (error) {
      if (signal.aborted) throw aborted();
      if (error instanceof OverpassError) throw error;
      throw new OverpassError('offline', 'OpenStreetMap ist nicht erreichbar.');
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    }

    const { status } = response;
    if (status === 429 || status === 503 || status === 504) {
      const seconds = Number(response.headers.get('Retry-After') ?? NaN);
      throw new OverpassError('busy', 'Der Kartendienst ist gerade ausgelastet.', Number.isFinite(seconds) && seconds >= 0 ? seconds : null);
    }
    if (status === 502) throw new OverpassError('offline', 'OpenStreetMap ist nicht erreichbar.');
    if (status === 404 || status === 405) throw new OverpassError('missing', 'Unter der eingestellten Adresse antwortet kein Kartendienst.');
    if (status !== 200) throw new OverpassError('server', `Der Kartendienst meldet einen Fehler (HTTP ${status}).`);
    let answer: { elements?: unknown; remark?: unknown } = {};
    try {
      answer = (JSON.parse(text) ?? {}) as typeof answer;
    } catch {
      // Eine HTML-Seite, siehe unten.
    }
    if (!Array.isArray(answer.elements)) throw new OverpassError('missing', 'Unter der eingestellten Adresse antwortet kein Kartendienst.');
    // Bricht die Suche ab, kommt trotzdem 200, mit halbem Ergebnis und dem Grund als Bemerkung.
    if (typeof answer.remark === 'string' && /error|timed out|out of memory/i.test(answer.remark)) throw tooHeavy();
    return answer.elements;
  }
}

const tooHeavy = (): OverpassError => new OverpassError('heavy', 'Für einen Teil der Strecke ist die Antwort zu groß.');

/** Hört auf, bevor eine übergroße Antwort den Speicher des iPads füllt. */
async function readText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return response.text();
  const decoder = new TextDecoder();
  let [text, size] = ['', 0];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.length;
    if (size > MAX_ANSWER) {
      void reader.cancel().catch(() => {});
      throw tooHeavy();
    }
    text += decoder.decode(value, { stream: true });
  }
}

/** Zusammenhängende Lücken, in Stücke von höchstens size Zellen geteilt. */
function missingPieces(row: string, size: number): [from: number, to: number][] {
  const pieces: [number, number][] = [];
  for (const { 0: { length }, index } of row.matchAll(/\?+/g)) {
    const count = Math.ceil(length / size);
    for (let part = 0; part < count; part++) pieces.push([index + Math.round((part * length) / count), index + Math.round(((part + 1) * length) / count)]);
  }
  return pieces;
}

/** Im Fenster und im Hintergrund (Worker) gleich. */
export function browserOverpass(): Overpass {
  return new Overpass({
    url: OVERPASS_URL,
    fetch: (...args) => fetch(...args),
    now: () => Date.now(),
    wait: (ms, signal) =>
      new Promise((resolve) => {
        const end = (): void => {
          clearTimeout(timer);
          signal.removeEventListener('abort', end);
          resolve();
        };
        const timer = setTimeout(end, ms);
        signal.addEventListener('abort', end, { once: true });
        if (signal.aborted) end();
      }),
  });
}

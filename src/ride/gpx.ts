import { formatDuration } from '../lib/format';
import { movingTime } from './movingTime';
import type { TrackData } from './route';
import type { ThemeName } from './sections';
import { around, gauss, limitSlope, median, settle } from './smoothing';
import { checkOrigin, checkSurroundings } from './surroundings';

/** Datei nicht verwendbar. Der Text steht so in der Oberfläche. */
export class GpxError extends Error {
  override readonly name = 'GpxError';
}

export interface GpxPoint {
  lat: number;
  lon: number;
  /** null = ohne Höhe */
  height: number | null;
  /** Uhrzeit in s, falls die Datei eine nennt. */
  time?: number;
}

export interface GpxTrack {
  name: string | null;
  points: GpxPoint[];
  /** Hinweise für den Nutzer, z. B. über ausgelassene Teile. */
  notes: string[];
}

export interface ImportedTrack {
  data: TrackData;
  notes: string[];
}

export const MAX_BYTES = 60_000_000;
const MIN_LENGTH = 300;
const MAX_LENGTH = 400_000;
/** Steilste Steigung, bergauf wie bergab. */
export const MAX_GRADE = 0.15;
/** Abstand der gespeicherten Punkte, m. */
const SPACING = 10;
/** Liegen Start und Ziel näher beieinander, ist es eine Runde, m. */
const LOOP_GAP = 150;
/** Schneller fährt der Geist nie, auch nicht über Sprünge in der Aufzeichnung, m/s. */
const TOP_SPEED = 25;
/** Größere Lücken zwischen zwei Aufzeichnungsteilen werden nicht überbrückt, m. */
const MAX_GAP = 1000;
const EARTH = 6_371_000;
const RAD = Math.PI / 180;

const distanceOf = (a: GpxPoint, b: GpxPoint): number => {
  const [dLat, dLon] = [(b.lat - a.lat) * RAD, (b.lon - a.lon) * RAD];
  const root = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH * Math.asin(Math.min(1, Math.sqrt(root)));
};
const lengthOf = (points: readonly GpxPoint[]): number =>
  points.reduce((sum, point, index) => (index > 0 ? sum + distanceOf(points[index - 1]!, point) : 0), 0);

/** Text einer Datei. Einzelne Programme schreiben UTF-16. */
export function decodeText(bytes: Uint8Array): string {
  const encoding = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(bytes);
}

function plainText(text: string): string {
  const named: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  const code = (value: number): string => (value > 31 && value <= 0x10ffff ? String.fromCodePoint(value) : ' ');
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, inner: string) => inner.replace(/&/g, '&amp;').replace(/</g, '&lt;'))
    .replace(/<[^>]*>/g, '')
    .replace(/&(?:#x([\da-f]+)|#(\d+)|(\w+));/gi, (all, hex?: string, number?: string, name?: string) =>
      hex ? code(parseInt(hex, 16)) : number ? code(Number(number)) : (named[name!] ?? all))
    .replace(/\s+/g, ' ')
    .trim();
}

/** Inhalt des ersten Elements dieses Namens, auch mit Namensraum davor. */
function inner(text: string, tag: string): string | null {
  return new RegExp(`<(?:[\\w.-]+:)?${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${tag}\\s*>`, 'i').exec(text)?.[1] ?? null;
}

const number = (text: string | null | undefined): number => (text == null || text.trim() === '' ? NaN : Number(text.trim().replace(',', '.')));

function readPoints(text: string, tag: string): { points: GpxPoint[]; broken: number } {
  const points: GpxPoint[] = [];
  let broken = 0;
  // Erst nur die Anfänge suchen: So bleibt es auch bei Hunderttausenden Punkten linear.
  const start = new RegExp(`<(?:[\\w.-]+:)?${tag}\\s([^>]*?)(/?)>`, 'gi');
  for (let match = start.exec(text); match; match = start.exec(text)) {
    const attribute = (name: string): number => number(new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(match![1]!)?.[1]);
    const [lat, lon] = [attribute('lat'), attribute('lon')];
    if (!(Math.abs(lat) <= 90 && Math.abs(lon) <= 180) || (lat === 0 && lon === 0)) {
      broken++;
      continue;
    }
    let [height, time] = [NaN, NaN];
    if (!match[2]) {
      const end = text.indexOf(`${tag}>`, start.lastIndex);
      const body = text.slice(start.lastIndex, end < 0 ? start.lastIndex + 300 : end);
      height = number(/<(?:[\w.-]+:)?ele(?:\s[^>]*)?>([^<]*)</i.exec(body)?.[1]);
      time = Date.parse(/<(?:[\w.-]+:)?time(?:\s[^>]*)?>([^<]*)</i.exec(body)?.[1]?.trim() ?? '') / 1000;
    }
    points.push({ lat, lon, height: height > -500 && height < 9000 ? height : null, ...(Number.isFinite(time) && { time }) });
  }
  return { points, broken };
}

/** Punkte, die weit abspringen und gleich wieder zurückkommen, sind Messfehler. */
function dropJumps(points: readonly GpxPoint[]): GpxPoint[] {
  const kept: GpxPoint[] = [];
  for (const [index, point] of points.entries()) {
    const [before, after] = [kept.at(-1), points[index + 1]];
    if (before && after) {
      const [there, back] = [distanceOf(before, point), distanceOf(point, after)];
      if (Math.min(there, back) > 200 && distanceOf(before, after) < Math.min(there, back) * 0.3) continue;
    }
    kept.push(point);
  }
  return kept;
}

/** Liest eine GPX-Datei: die längste Aufzeichnung darin, sonst die geplante Route. */
export function parseGpx(source: string): GpxTrack {
  const text = source.replace(/<!--[\s\S]*?-->/g, '');
  if (text.trim() === '') throw new GpxError('Die Datei ist leer.');
  if (!/<(?:[\w.-]+:)?gpx[\s>]/i.test(text)) {
    const other = /<(?:[\w.-]+:)?(TrainingCenterDatabase|kml)[\s>]/i.exec(text)?.[1]?.toLowerCase();
    const kind = other === 'kml' ? 'eine KML-Datei' : other ? 'eine TCX-Datei' : text.slice(8, 12) === '.FIT' ? 'eine FIT-Datei' : null;
    throw new GpxError(`${kind ? `Das ist ${kind}, keine GPX-Datei.` : 'Das ist keine GPX-Datei.'} Bitte die Strecke als GPX exportieren.`);
  }
  if (!/<\/(?:[\w.-]+:)?gpx\s*>/i.test(text)) throw new GpxError('Die Datei ist unvollständig, das Ende fehlt. Bitte noch einmal herunterladen oder exportieren.');

  const notes: string[] = [];
  let broken = 0;
  const blocks = (tag: string, from: string): string[] => from.match(new RegExp(`<(?:[\\w.-]+:)?${tag}[\\s>][\\s\\S]*?</(?:[\\w.-]+:)?${tag}\\s*>`, 'gi')) ?? [];
  const pieces: { name: string | null; points: GpxPoint[] }[] = [];
  let parts = 0;
  for (const track of blocks('trk', text)) {
    const name = inner(track.split(/<(?:[\w.-]+:)?trkseg[\s>]/i)[0]!, 'name');
    let open: GpxPoint[] | null = null;
    for (const segment of blocks('trkseg', track)) {
      const read = readPoints(segment, 'trkpt');
      broken += read.broken;
      const points = dropJumps(read.points);
      if (points.length === 0) continue;
      parts++;
      if (open && distanceOf(open.at(-1)!, points[0]!) <= MAX_GAP) for (const point of points) open.push(point);
      else pieces.push({ name, points: (open = points) });
    }
  }
  if (!pieces.some(({ points }) => points.length > 1)) {
    for (const route of blocks('rte', text)) {
      const read = readPoints(route, 'rtept');
      broken += read.broken;
      if (read.points.length > 0) pieces.push({ name: inner(route.split(/<(?:[\w.-]+:)?rtept[\s>]/i)[0]!, 'name'), points: read.points });
    }
  }
  const [longest] = pieces.map((piece) => ({ ...piece, length: lengthOf(piece.points) })).sort((a, b) => b.length - a.length);
  if (!longest || longest.points.length < 2) {
    if (broken > 0) throw new GpxError('Die Punkte der Datei haben keine gültigen Koordinaten.');
    throw new GpxError(/<(?:[\w.-]+:)?wpt[\s>]/i.test(text) ? 'Die Datei enthält nur einzelne Wegpunkte, keine Strecke.' : 'Die Datei enthält keine Strecke.');
  }
  if (pieces.length > 1) notes.push(`Die Datei enthält ${pieces.length} getrennte Teile${parts > pieces.length ? ' mit Lücken' : ''}, übernommen ist der längste.`);
  if (broken > 0) notes.push(`${broken} ${broken === 1 ? 'unlesbarer Punkt' : 'unlesbare Punkte'} ausgelassen.`);
  const title = plainText(longest.name ?? inner(inner(text, 'metadata') ?? '', 'name') ?? '');
  return { name: title || null, points: longest.points, notes };
}

/** Werte an gleichmäßigen Stellen. at ist aufsteigend. */
function resample(at: ArrayLike<number>, values: ArrayLike<number>, count: number, length: number): Float64Array {
  let index = 0;
  return Float64Array.from({ length: count + 1 }, (_, step) => {
    const place = (step / count) * length;
    while (index < at.length - 2 && at[index + 1]! < place) index++;
    const span = at[index + 1]! - at[index]!;
    const t = span > 0 ? Math.min(1, Math.max(0, (place - at[index]!) / span)) : 0;
    return values[index]! + (values[index + 1]! - values[index]!) * t;
  });
}

const cumulative = (xs: ArrayLike<number>, zs: ArrayLike<number>): Float64Array => {
  const at = new Float64Array(xs.length);
  for (let index = 1; index < xs.length; index++) at[index] = at[index - 1]! + Math.hypot(xs[index]! - xs[index - 1]!, zs[index]! - zs[index - 1]!);
  return at;
};

/** Höhenprofil ohne Messrauschen, Steigungen höchstens MAX_GRADE. step = Abstand der Werte in m. */
export function smoothHeights(heights: ArrayLike<number>, step: number, loop: boolean): Float64Array {
  const filter = (values: Float64Array): Float64Array => {
    const calm = settle(gauss(median(values, 3), 30 / step), 1);
    return gauss(limitSlope(gauss(calm, 40 / step), MAX_GRADE * step), 20 / step);
  };
  if (!loop) return filter(Float64Array.from(heights));
  const closed = Float64Array.from(heights);
  closed[closed.length - 1] = closed[0]!;
  return around(closed, Math.ceil(1000 / step), filter);
}

export function themeFor(length: number, ascent: number, range: number): ThemeName {
  const perKm = ascent / (length / 1000);
  if (range > 300 && perKm > 11) return 'berg';
  return perKm < 5 ? 'flach' : 'huegel';
}

/** Macht aus den Punkten eine fahrbare Strecke. */
export function buildTrack({ name, points, notes }: GpxTrack, id: string, fallbackName: string, createdAt: number): ImportedTrack {
  const hints = [...notes];
  const middle = points.reduce((sum, { lat }) => sum + lat, 0) / points.length;
  // Kartenebene um die mittlere Breite. Über die Datumsgrenze hinweg zählt der kurze Weg.
  const wide = Math.cos(middle * RAD);
  const xs: number[] = [0];
  const zs: number[] = [0];
  const known: { index: number; height: number }[] = [];
  const at: number[] = [0];
  const moving = movingTime(points.map(({ time }) => time), (from, to) => distanceOf(points[from]!, points[to]!));
  /** Bewegte Zeit an jeder Stelle von at. */
  const clock: number[] = [0];
  let east = 0;
  for (const [index, point] of points.entries()) {
    if (index > 0) {
      const before = points[index - 1]!;
      east += ((((point.lon - before.lon) % 360) + 540) % 360) - 180;
      const [x, z] = [east * RAD * EARTH * wide, -(point.lat - points[0]!.lat) * RAD * EARTH];
      // Im Stand zittert die Position: Erst ab 3 m zählt es als Fahrt.
      const moved = Math.hypot(x - xs.at(-1)!, z - zs.at(-1)!);
      if (moved < 3 && index < points.length - 1) continue;
      if (moved > 0) {
        at.push(at.at(-1)! + distanceOf({ lat: points[0]!.lat - zs.at(-1)! / EARTH / RAD, lon: 0, height: null }, { lat: point.lat, lon: (x - xs.at(-1)!) / EARTH / RAD / wide, height: null }));
        xs.push(x);
        zs.push(z);
        clock.push(moving?.clock[index] ?? 0);
      }
    }
    if (point.height !== null) known.push({ index: xs.length - 1, height: point.height });
  }
  const rawLength = at.at(-1)!;
  if (rawLength > MAX_LENGTH) throw new GpxError(`Die Strecke ist ${Math.round(rawLength / 1000)} km lang, möglich sind höchstens ${MAX_LENGTH / 1000} km.`);
  if (rawLength < MIN_LENGTH) throw new GpxError(`Die Strecke ist nur ${Math.round(rawLength)} m lang, nötig sind mindestens ${MIN_LENGTH} m.`);

  const gap = Math.hypot(xs.at(-1)!, zs.at(-1)!);
  const loop = rawLength > 1000 && gap <= LOOP_GAP && gap < rawLength * 0.1;
  if (loop && gap > 0) {
    // Das fehlende Stück bis zum Start gehört dazu.
    at.push(rawLength + gap);
    xs.push(0);
    zs.push(0);
    clock.push(clock.at(-1)! + (moving ? gap / moving.speed : 0));
  }
  const fine = Math.max(40, Math.round(at.at(-1)! / 5));
  const smooth = (values: number[]): Float64Array => {
    const even = resample(at, values, fine, at.at(-1)!);
    const filter = (line: Float64Array): Float64Array => gauss(line, 2.4);
    if (loop) return around(even, 20, filter);
    const line = filter(even);
    // Randwerte zöge der Filter nach innen.
    [line[0], line[fine]] = [even[0]!, even[fine]!];
    return line;
  };
  const [lineX, lineZ] = [smooth(xs), smooth(zs)];
  // Entfernung nach dem Glätten: Das Zickzack des GPS ist keine gefahrene Strecke. scale gleicht die Kartenebene aus.
  const along = cumulative(lineX, lineZ);
  const scale = at.at(-1)! / cumulative(xs, zs).at(-1)!;
  const length = along.at(-1)! * scale;
  if (length < MIN_LENGTH) throw new GpxError('Die Punkte liegen alle fast an derselben Stelle, das ist keine Strecke.');
  const count = Math.max(30, Math.round(length / SPACING));
  const step = length / count;

  const usable = known.length >= 2 && known.length > points.length * 0.1 && known.some(({ height }) => Math.abs(height - known[0]!.height) > 0.01);
  let heights = new Float64Array(count + 1);
  if (usable) {
    const places = known.map(({ index }) => at[index]!);
    const even = resample(places, known.map(({ height }) => height), fine, at.at(-1)!);
    if (loop) even[fine] = even[0]!;
    heights = smoothHeights(resample(along, even, count, along.at(-1)!), step, loop) as Float64Array<ArrayBuffer>;
    if (known.length < points.length * 0.9) hints.push('Ein Teil der Punkte hat keine Höhe, dazwischen ist sie ergänzt.');
  } else hints.push('Die Datei enthält keine Höhen. Die Strecke ist deshalb ganz flach.');

  const round = (value: number, digits: number): number => Number(value.toFixed(digits));
  const ascent = heights.reduce((sum, value, index) => sum + Math.max(0, value - (heights[index - 1] ?? value)), 0);
  const range = heights.reduce((most, value) => Math.max(most, value), -Infinity) - heights.reduce((least, value) => Math.min(least, value), Infinity);
  const times = moving && ghostTimes(resample(along, resample(at, clock, fine, at.at(-1)!), count, along.at(-1)!), step);
  if (times) hints.push(`Die Datei enthält Zeiten: Die Originaltour kann als Geist mitfahren, ${formatDuration(times.at(-1)! * 1000)} in Bewegung.`);
  const title = (name ?? plainText(fallbackName.replace(/\.(gpx|xml|txt)$/i, '').replace(/_/g, ' '))) || 'Importierte Strecke';
  return {
    notes: hints,
    data: {
      id, name: [...title].slice(0, 60).join(''), theme: themeFor(length, ascent, range), loop, length: round(length, 2), createdAt,
      heights: [...heights].map((value) => round(value, 2)),
      xs: [...resample(along, lineX, count, along.at(-1)!)].map((value) => round(value, 1)),
      zs: [...resample(along, lineZ, count, along.at(-1)!)].map((value) => round(value, 1)),
      ...(times && { times }),
      origin: { lat: round(points[0]!.lat, 6), lon: round(points[0]!.lon, 6), middle: round(middle, 6) },
    },
  };
}

/** Zeiten je Streckenpunkt, vom Ruckeln der Aufzeichnung befreit. Die Gesamtzeit bleibt. */
function ghostTimes(clock: Float64Array, step: number): number[] {
  // Zeiten wachsen wie Richtungen um einen festen Betrag je Runde, die Enden bleiben deshalb ohne Sonderfall richtig.
  const calm = around(clock, 20, (values) => gauss(values, 1.5));
  const times = [0];
  for (let index = 1; index < calm.length; index++) times.push(Math.max(calm[index]! - calm[0]!, times[index - 1]! + step / TOP_SPEED));
  return times.map((value) => Number(value.toFixed(2)));
}

export function importGpx(bytes: Uint8Array, fileName: string, id: string, now: number): ImportedTrack {
  if (bytes.length > MAX_BYTES) throw new GpxError(`Die Datei ist zu groß (${Math.round(bytes.length / 1e6)} MB, höchstens ${MAX_BYTES / 1e6} MB).`);
  return buildTrack(parseGpx(decodeText(bytes)), id, fileName, now);
}

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Prüft eine Strecke aus Datenbank oder Backup. null = beschädigt. */
export function checkTrack(value: unknown): TrackData | null {
  if (typeof value !== 'object' || value === null) return null;
  const { id, name, theme, loop, length, heights, xs, zs, createdAt, times, origin, surroundings } = value as Record<string, unknown>;
  if (typeof id !== 'string' || !id.startsWith('gpx-') || typeof name !== 'string' || name === '' || typeof loop !== 'boolean') return null;
  if (theme !== 'flach' && theme !== 'huegel' && theme !== 'berg') return null;
  if (!finite(length) || length < MIN_LENGTH * 0.9 || length > MAX_LENGTH * 1.1 || !Array.isArray(heights) || !Array.isArray(xs) || !Array.isArray(zs)) return null;
  const count = heights.length;
  if (count < 31 || count > 60_000 || xs.length !== count || zs.length !== count) return null;
  if (![heights, xs, zs].every((list) => list.every(finite)) || heights.some((height: number) => height < -600 || height > 9100)) return null;
  const track: TrackData = { id, name: name.slice(0, 120), theme, loop, length, heights, xs, zs, createdAt: finite(createdAt) ? createdAt : 0 };
  // Unbrauchbare Zeiten kosten nur den Geist, nicht die Strecke.
  if (Array.isArray(times) && times.length === count && times[0] === 0 && times.every((time, index) => finite(time) && (index === 0 || time > times[index - 1]))) track.times = times;
  // Ebenso Ort und Umgebung: Ohne sie bleibt die erfundene Landschaft.
  const place = checkOrigin(origin);
  if (place) track.origin = place;
  const around = checkSurroundings(surroundings, length);
  if (around) track.surroundings = around;
  return track;
}

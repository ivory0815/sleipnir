import type { TrackData } from '../ride/route';
import { cellCount, type Branch, type Building, type Cover, type Origin, type Spot, type Surroundings } from '../ride/surroundings';
import { branchesBeside, buildingsBeside, DRIVABLE, type Footprint, type Way } from './places';

const EARTH = 6_371_000;
const RAD = Math.PI / 180;

/** Karte der Strecke (m, x nach Osten, z nach Süden) und Koordinaten ineinander umrechnen. */
export class Projection {
  private readonly wide: number;

  constructor(private readonly origin: Origin) {
    this.wide = Math.cos(origin.middle * RAD);
  }

  toMap(lat: number, lon: number): Place {
    // Über die Datumsgrenze hinweg zählt der kurze Weg.
    const east = ((((lon - this.origin.lon) % 360) + 540) % 360) - 180;
    return { x: east * RAD * EARTH * this.wide, z: -(lat - this.origin.lat) * RAD * EARTH };
  }

  toEarth({ x, z }: Place): { lat: number; lon: number } {
    const lon = this.origin.lon + x / RAD / EARTH / this.wide;
    return { lat: this.origin.lat - z / RAD / EARTH, lon: ((((lon + 180) % 360) + 360) % 360) - 180 };
  }
}

export interface Place {
  x: number;
  z: number;
}

/** Was die Zellen from bis to (ohne to) links und rechts umgibt. */
export interface Part {
  from: number;
  to: number;
  left: string;
  right: string;
  spots: Spot[];
  buildings: Building[];
  branches: Branch[];
}

interface Box {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}
interface Line extends Box {
  points: Place[];
}
interface Area extends Box {
  cover: Cover;
  lines: Line[];
  size: number;
}

/** Seitlicher Abstand der Prüfpunkte, m, und ihr Gewicht: Die Nähe zählt mehr. */
const PROBES = [[18, 3], [40, 3], [75, 2], [115, 1]] as const;
/** Bis hierhin gehört ein Gebäude an die Straße, m. */
const HOUSE_REACH = 55;
/** So weit entfernt zählt ein Fluss, der nur als Linie eingetragen ist, noch als Wasser neben der Straße, m. */
const RIVER_REACH = 90;
const CHURCH_REACH = 200;

const LANDUSE: Readonly<Record<string, Cover>> = {
  forest: 'w', farmland: 'f', meadow: 'g', grass: 'g', village_green: 'g', recreation_ground: 'g', orchard: 'g', allotments: 'g', vineyard: 'v',
  residential: 'b', commercial: 'b', retail: 'b', industrial: 'b', reservoir: 's', basin: 's',
};
const NATURAL: Readonly<Record<string, Cover>> = {
  wood: 'w', grassland: 'g', wetland: 'g', scrub: 'h', heath: 'h', fell: 'h', bare_rock: 'r', scree: 'r', shingle: 'r', glacier: 'r', water: 's',
};
const LEISURE: Readonly<Record<string, Cover>> = { park: 'g', golf_course: 'g' };

/** Werte für die Abfrage, damit sie genau das holt, was hier gelesen wird. */
export const WANTED = { landuse: Object.keys(LANDUSE), natural: Object.keys(NATURAL), leisure: Object.keys(LEISURE), waterway: ['river', 'canal', 'stream', 'riverbank'], highway: Object.keys(DRIVABLE) } as const;

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});

function coverOf(tags: Json): Cover | null {
  const pick = (list: Readonly<Record<string, Cover>>, key: string): Cover | undefined => {
    const value = tags[key];
    return typeof value === 'string' && Object.hasOwn(list, value) ? list[value] : undefined;
  };
  const cover = pick(NATURAL, 'natural') ?? (tags['waterway'] === 'riverbank' ? 's' : undefined) ?? pick(LANDUSE, 'landuse') ?? pick(LEISURE, 'leisure');
  if (cover !== 'w') return cover ?? null;
  return tags['leaf_type'] === 'needleleaved' ? 'n' : tags['leaf_type'] === 'broadleaved' ? 'l' : 'w';
}

function lineOf(points: Place[]): Line {
  const box = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const { x, z } of points) {
    box.minX = Math.min(box.minX, x);
    box.maxX = Math.max(box.maxX, x);
    box.minZ = Math.min(box.minZ, z);
    box.maxZ = Math.max(box.maxZ, z);
  }
  return { ...box, points };
}

/** Schnittpunkte eines Strahls nach +x mit allen Rändern: ungerade = drinnen. Löcher und zerstückelte Ränder stimmen so von selbst. */
function contains(area: Area, x: number, z: number): boolean {
  if (x < area.minX || x > area.maxX || z < area.minZ || z > area.maxZ) return false;
  let inside = false;
  for (const { points, minZ, maxZ, maxX } of area.lines) {
    if (z < minZ || z > maxZ || x > maxX) continue;
    for (let index = 1; index < points.length; index++) {
      const [a, b] = [points[index - 1]!, points[index]!];
      if (a.z > z !== b.z > z && x < a.x + ((z - a.z) / (b.z - a.z)) * (b.x - a.x)) inside = !inside;
    }
  }
  return inside;
}

/** Abstand eines Punkts zur Linie und der nächste Ort darauf. */
function nearest(line: Line, { x, z }: Place): { distance: number; x: number; z: number } {
  let best = { distance: Infinity, x: 0, z: 0 };
  for (let index = 1; index < line.points.length; index++) {
    const [a, b] = [line.points[index - 1]!, line.points[index]!];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1)));
    const [px, pz] = [a.x + dx * t, a.z + dz * t];
    const distance = Math.hypot(x - px, z - pz);
    if (distance < best.distance) best = { distance, x: px, z: pz };
  }
  return best;
}

const close = (box: Box, { x, z }: Place, reach: number): boolean => x > box.minX - reach && x < box.maxX + reach && z > box.minZ - reach && z < box.maxZ + reach;

/** Liegt der Schnitt zweier Strecken vor, sein Anteil auf der ersten. */
function crossing(a: Place, b: Place, c: Place, d: Place): number | null {
  const [rx, rz, sx, sz] = [b.x - a.x, b.z - a.z, d.x - c.x, d.z - c.z];
  const cross = rx * sz - rz * sx;
  if (cross === 0) return null;
  const t = ((c.x - a.x) * sz - (c.z - a.z) * sx) / cross;
  const u = ((c.x - a.x) * rz - (c.z - a.z) * rx) / cross;
  return t >= 0 && t < 1 && u >= 0 && u < 1 ? t : null;
}

/** Abstand der Prüfpunkte auf der Tour, m, und Kantenlänge der Kacheln, in denen sie liegen. */
const SAMPLE = 10;
const GRID = 50;
/** Zweimal vorbei heißt: dazwischen mindestens so lange gefahren und so weit weg gewesen, m. */
const AGAIN = 80;
const BETWEEN = 25;

/** Die Strecke, wie die Auswertung sie braucht. */
export class Path {
  readonly cells: number;
  private readonly step: number;
  private grid: { points: Place[]; spacing: number; tiles: Map<string, number[]> } | null = null;

  constructor(private readonly track: Pick<TrackData, 'xs' | 'zs' | 'length'>) {
    this.cells = cellCount(track.length);
    this.step = track.length / (track.xs.length - 1);
  }

  get cell(): number {
    return this.track.length / this.cells;
  }

  at(along: number): Place {
    const { xs, zs } = this.track;
    const place = Math.min(xs.length - 1, Math.max(0, along / this.step));
    const index = Math.min(xs.length - 2, Math.floor(place));
    const t = place - index;
    return { x: xs[index]! + (xs[index + 1]! - xs[index]!) * t, z: zs[index]! + (zs[index + 1]! - zs[index]!) * t };
  }

  /** Fahrtrichtung über 30 m, damit einzelne Zacken nicht zählen. */
  direction(along: number): Place {
    const [a, b] = [this.at(along - 15), this.at(along + 15)];
    const size = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { x: (b.x - a.x) / size, z: (b.z - a.z) / size };
  }

  /** Gehört ein Streckenmeter zu den Zellen from bis to (ohne to)? */
  within(along: number, from: number, to: number): boolean {
    return along >= from * this.cell && (along < to * this.cell || (to >= this.cells && along <= this.track.length));
  }

  private get samples(): NonNullable<Path['grid']> {
    if (this.grid) return this.grid;
    const count = Math.max(1, Math.ceil(this.track.length / SAMPLE));
    const spacing = this.track.length / count;
    const points = Array.from({ length: count + 1 }, (_, index) => this.at(index * spacing));
    const tiles = new Map<string, number[]>();
    for (const [index, { x, z }] of points.entries()) {
      const key = `${Math.floor(x / GRID)} ${Math.floor(z / GRID)}`;
      const list = tiles.get(key);
      if (list) list.push(index);
      else tiles.set(key, [index]);
    }
    return (this.grid = { points, spacing, tiles });
  }

  /** Alle Stellen, an denen die Tour näher als reach an einem Ort vorbeikommt. side = Abstand, rechts positiv. */
  passes(place: Place, reach: number): { along: number; side: number }[] {
    const { points, spacing, tiles } = this.samples;
    const wide = Math.ceil((reach + SAMPLE) / GRID);
    const [column, row] = [Math.floor(place.x / GRID), Math.floor(place.z / GRID)];
    const away = (index: number): number => Math.hypot(points[index]!.x - place.x, points[index]!.z - place.z);
    const lows: { index: number; distance: number }[] = [];
    for (let dx = -wide; dx <= wide; dx++) {
      for (let dz = -wide; dz <= wide; dz++) {
        for (const index of tiles.get(`${column + dx} ${row + dz}`) ?? []) {
          const distance = away(index);
          if (distance > reach + SAMPLE || (index > 0 && away(index - 1) < distance) || (index < points.length - 1 && away(index + 1) <= distance)) continue;
          lows.push({ index, distance });
        }
      }
    }
    const kept: typeof lows = [];
    for (const low of lows.sort((a, b) => a.distance - b.distance || a.index - b.index)) {
      const again = kept.every(({ index, distance }) => {
        const [first, last] = [Math.min(index, low.index), Math.max(index, low.index)];
        if ((last - first) * spacing < AGAIN) return false;
        for (let at = first; at <= last; at++) if (away(at) > Math.max(distance, low.distance) + BETWEEN) return true;
        return false;
      });
      if (again) kept.push(low);
    }
    return kept.flatMap(({ index }) => {
      let best = { distance: Infinity, along: 0, side: 0 };
      for (const start of [index - 1, index]) {
        const [a, b] = [points[start], points[start + 1]];
        if (!a || !b) continue;
        const [dx, dz] = [b.x - a.x, b.z - a.z];
        const t = Math.min(1, Math.max(0, ((place.x - a.x) * dx + (place.z - a.z) * dz) / (dx * dx + dz * dz || 1)));
        const distance = Math.hypot(place.x - a.x - dx * t, place.z - a.z - dz * t);
        if (distance < best.distance) best = { distance, along: (start + t) * spacing, side: ((place.z - a.z) * dx - (place.x - a.x) * dz < 0 ? -1 : 1) * distance };
      }
      return best.distance <= reach ? [{ along: best.along, side: best.side }] : [];
    });
  }

  /** Abstand eines Orts zum Stück der Tour rund um along. */
  away(place: Place, along: number): number {
    let best = Infinity;
    for (let at = Math.max(0, along - 150); at <= Math.min(this.track.length, along + 150); at += 5) {
      const { x, z } = this.at(at);
      best = Math.min(best, Math.hypot(x - place.x, z - place.z));
    }
    return best;
  }

  /** Punkte der Zellen from bis to, ohne die, die weniger als tolerance neben der Verbindung der übrigen liegen. */
  outline(from: number, to: number, tolerance: number): Place[] {
    const count = Math.max(1, Math.round(((to - from) * this.cell) / 20));
    const points = Array.from({ length: count + 1 }, (_, index) => this.at((from + ((to - from) * index) / count) * this.cell));
    const keep = new Set([0, count]);
    const open: [number, number][] = [[0, count]];
    for (let range = open.pop(); range; range = open.pop()) {
      const [first, last] = range;
      const line = lineOf([points[first]!, points[last]!]);
      let [most, at] = [tolerance, -1];
      for (let index = first + 1; index < last; index++) {
        const { distance } = nearest(line, points[index]!);
        if (distance > most) [most, at] = [distance, index];
      }
      if (at < 0) continue;
      keep.add(at);
      open.push([first, at], [at, last]);
    }
    return points.filter((_, index) => keep.has(index));
  }
}

/** Liest die Antwort von Overpass für die Zellen from bis to. Unbekanntes und Kaputtes wird übergangen. */
export function classify(elements: readonly unknown[], path: Path, projection: Projection, from: number, to: number): Part {
  const areas: Area[] = [];
  const waterways: { line: Line; big: boolean }[] = [];
  const bridges: Line[] = [];
  const churches: Place[] = [];
  const houses = new Map<string, Place[]>();
  const footprints: Footprint[] = [];
  const ways: Way[] = [];
  /** Schon gelesene Gebäude und Straßen: Mehrere Teile der Abfrage können dasselbe finden. */
  const seen = new Set<string>();
  const again = ({ type, id }: Json): boolean => {
    const key = `${String(type)} ${String(id)}`;
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  };
  const place = (value: unknown): Place | null => {
    const { lat, lon } = asObject(value);
    return typeof lat === 'number' && typeof lon === 'number' ? projection.toMap(lat, lon) : null;
  };
  const line = (geometry: unknown): Line | null => {
    const points = Array.isArray(geometry) ? geometry.flatMap((point) => place(point) ?? []) : [];
    return points.length > 1 ? lineOf(points) : null;
  };
  for (const entry of elements) {
    const element = asObject(entry);
    const tags = asObject(element['tags']);
    const center = place(element['center']) ?? (element['type'] === 'node' ? place(element) : null);
    if (tags['amenity'] === 'place_of_worship' && center) {
      churches.push(center);
      continue;
    }
    const house = (middle: Place): void => {
      const key = `${Math.floor(middle.x / HOUSE_REACH)} ${Math.floor(middle.z / HOUSE_REACH)}`;
      const list = houses.get(key);
      if (list) list.push(middle);
      else houses.set(key, [middle]);
    };
    if (center) {
      house(center);
      continue;
    }
    const members = Array.isArray(element['members']) ? (element['members'] as unknown[]) : [];
    const lines = (element['type'] === 'relation' ? members.map((member) => line(asObject(member)['geometry'])) : [line(element['geometry'])]).filter((found) => found !== null);
    if (lines.length === 0) continue;
    if (typeof tags['building'] === 'string') {
      if (again(element)) continue;
      const box = lineOf(lines.flatMap(({ points }) => points));
      house({ x: (box.minX + box.maxX) / 2, z: (box.minZ + box.maxZ) / 2 });
      footprints.push({ tags, points: box.points });
      continue;
    }
    if (typeof tags['highway'] === 'string') {
      if (Object.hasOwn(DRIVABLE, tags['highway']) && !again(element)) for (const { points } of lines) ways.push({ tags, points });
      if (tags['bridge'] !== undefined && tags['bridge'] !== 'no') bridges.push(...lines);
      continue;
    }
    const cover = coverOf(tags);
    if (cover) {
      const box = lineOf(lines.flatMap(({ points }) => points));
      areas.push({ ...box, cover, lines, size: (box.maxX - box.minX) * (box.maxZ - box.minZ) });
    } else if (typeof tags['waterway'] === 'string' && (tags['tunnel'] === undefined || tags['tunnel'] === 'no')) {
      for (const own of lines) waterways.push({ line: own, big: tags['waterway'] !== 'stream' });
    }
  }
  // Liegen Flächen übereinander, gilt die kleinere: der Park im Wohngebiet, die Lichtung im Wald. Wasser immer.
  areas.sort((a, b) => Number(b.cover === 's') - Number(a.cover === 's') || a.size - b.size);

  const { cell } = path;
  const rows = { left: '', right: '' };
  const spots: Spot[] = [];
  const last: Record<'left' | 'right', number> = { left: -Infinity, right: -Infinity };
  for (let index = from; index < to; index++) {
    const along = (index + 0.5) * cell;
    const [middle, dir] = [path.at(along), path.direction(along)];
    const near = areas.filter((area) => close(area, middle, 150));
    /** Abstand quer zur Straße, rechts positiv, und längs. */
    const offset = ({ x, z }: Place): [side: number, ahead: number] => [(z - middle.z) * dir.x - (x - middle.x) * dir.z, (x - middle.x) * dir.x + (z - middle.z) * dir.z];
    const beside = { left: [] as number[], right: [] as number[] };
    const [column, row] = [Math.floor(middle.x / HOUSE_REACH), Math.floor(middle.z / HOUSE_REACH)];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const house of houses.get(`${column + dx} ${row + dz}`) ?? []) {
          const [side, ahead] = offset(house);
          if (Math.abs(side) < HOUSE_REACH && Math.abs(ahead) <= cell / 2) beside[side < 0 ? 'left' : 'right'].push(Math.abs(side));
        }
      }
    }
    const river = { left: false, right: false };
    for (const { line: water, big } of waterways) {
      if (!big || !close(water, middle, RIVER_REACH)) continue;
      const found = nearest(water, middle);
      if (found.distance < RIVER_REACH) river[offset(found)[0] < 0 ? 'left' : 'right'] = true;
    }
    for (const name of ['left', 'right'] as const) {
      const face = name === 'left' ? -1 : 1;
      const votes = new Map<Cover, number>();
      for (const [away, weight] of PROBES) {
        for (const ahead of [-0.25, 0.25]) {
          const [x, z] = [middle.x + dir.x * ahead * cell - dir.z * face * away, middle.z + dir.z * ahead * cell + dir.x * face * away];
          const found = near.find((area) => contains(area, x, z));
          if (found) votes.set(found.cover, (votes.get(found.cover) ?? 0) + weight);
        }
      }
      const cover = decide(votes, beside[name].length, river[name]);
      rows[name] += cover;
      if (cover !== 'b' && cover !== 's' && beside[name].length > 0 && along - last[name] >= 70) {
        last[name] = along;
        spots.push({ kind: 'haus', along: Math.round(along), side: face * Math.round(Math.min(45, Math.max(18, ...beside[name].slice(0, 1)))) });
      }
    }
  }

  // Kirchen an der Stelle, an der man ihnen am nächsten kommt
  for (const church of churches) {
    let best = { distance: CHURCH_REACH, along: -1, side: 0 };
    for (let along = from * cell; along <= to * cell; along += 10) {
      const point = path.at(along);
      const distance = Math.hypot(church.x - point.x, church.z - point.z);
      if (distance >= best.distance) continue;
      const dir = path.direction(along);
      best = { distance, along, side: Math.sign((church.z - point.z) * dir.x - (church.x - point.x) * dir.z) || 1 };
    }
    if (best.along >= 0) spots.push({ kind: 'kirche', along: Math.round(best.along), side: Math.round(best.side * best.distance) });
  }

  // Brücken: Die Tour kreuzt ein Gewässer, und dort liegt eine Brücke.
  for (let along = from * cell; along < to * cell; along += 10) {
    const [a, b] = [path.at(along), path.at(Math.min(to * cell, along + 10))];
    for (const { line: water } of waterways) {
      if (!close(water, a, 12)) continue;
      for (let index = 1; index < water.points.length; index++) {
        const t = crossing(a, b, water.points[index - 1]!, water.points[index]!);
        if (t === null) continue;
        const here = { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t };
        if (bridges.some((bridge) => close(bridge, here, 25) && nearest(bridge, here).distance < 25)) spots.push({ kind: 'bruecke', along: Math.round(along + t * 10), side: 0 });
      }
    }
  }
  const bridge = (place: Place): boolean => bridges.some((line) => close(line, place, 12) && nearest(line, place).distance < 12);
  return { from, to, ...rows, spots, buildings: buildingsBeside(footprints, path, from, to), branches: branchesBeside(ways, path, from, to, bridge) };
}

function decide(votes: ReadonlyMap<Cover, number>, houses: number, river: boolean): Cover {
  // Wasser fällt am meisten auf, dafür genügt ein Teil der Breite.
  if (river || (votes.get('s') ?? 0) >= 5) return 's';
  if (houses >= 2) return 'b';
  const woods = (['w', 'n', 'l'] as const).map((cover) => [cover, votes.get(cover) ?? 0] as const);
  const wood = woods.reduce((sum, [, count]) => sum + count, 0);
  let [best, most]: [Cover, number] = ['.', 0];
  for (const [cover, count] of votes) if (!'swnl'.includes(cover) && count > most) [best, most] = [cover, count];
  if (wood >= most && wood > 0) return woods.reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  return best;
}

/** So nah beieinander ist es dieselbe Kirche, dieselbe Brücke, dasselbe Haus, m. */
const APART: Readonly<Record<Spot['kind'], number>> = { kirche: 400, bruecke: 200, haus: 70 };

/** Trägt ein abgefragtes Stück ein. */
export function insert(whole: Surroundings, part: Part, length: number, loadedAt: number): Surroundings {
  const row = (old: string, own: string): string => old.slice(0, part.from) + own + old.slice(part.to);
  const spots: Spot[] = [];
  const cell = length / whole.left.length;
  /** Was schon da war, ohne das neu abgefragte Stück. */
  const outside = (along: number): boolean => along < part.from * cell || along >= part.to * cell;
  for (const spot of [...whole.spots.filter(({ along }) => outside(along)), ...part.spots].sort((a, b) => a.along - b.along)) {
    const along = Math.min(length, Math.max(0, spot.along));
    const same = spots.filter(({ kind, side }) => kind === spot.kind && (kind !== 'haus' || Math.sign(side) === Math.sign(spot.side))).at(-1);
    if (!same || along - same.along >= APART[spot.kind]) spots.push({ ...spot, along });
  }
  const old = whole.plan ?? { cells: '?'.repeat(whole.left.length), buildings: [], branches: [] };
  const join = <T extends Building | Branch>(before: readonly T[], own: readonly T[]): T[] =>
    [...before.filter(([along]) => outside(along)), ...own.map(([along, ...rest]) => [Math.min(Math.floor(length), along), ...rest] as T)].sort((a, b) => a[0] - b[0]);
  const plan = { cells: row(old.cells, '1'.repeat(part.to - part.from)), buildings: join(old.buildings, part.buildings), branches: join(old.branches, part.branches) };
  return { left: row(whole.left, part.left), right: row(whole.right, part.right), spots, loadedAt, plan };
}

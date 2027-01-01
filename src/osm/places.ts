import type { Branch, Building } from '../ride/surroundings';
import type { Path, Place } from './classify';

/**
 * Häuser und Abzweige aus der Karte, umgerechnet in Streckenmeter, Abstand und Winkel zur Fahrtrichtung.
 * Fährt die Tour zweimal vorbei, steht derselbe Ort zweimal da: Die 3D-Straße kommt dort auch zweimal vorbei.
 */

type Tags = Readonly<Record<string, unknown>>;

/** Umriss eines Gebäudes auf der Karte. */
export interface Footprint {
  tags: Tags;
  points: readonly Place[];
}

/** Fahrstraße auf der Karte. */
export interface Way {
  tags: Tags;
  points: readonly Place[];
}

/** So weit neben der Straße werden Gebäude abgefragt und gelesen, m. */
export const BUILDING_REACH = 100;
/** Fahrstraßen. Feldwege, Zufahrten, Fuß- und Radwege gehören nicht dazu. */
export const DRIVABLE: Readonly<Record<string, number>> = {
  trunk: 6.5, primary: 6.5, secondary: 6.5, tertiary: 6, unclassified: 5, residential: 5.5, living_street: 4.5,
  trunk_link: 5, primary_link: 5, secondary_link: 5, tertiary_link: 5,
};

/** Steht nicht wie ein Haus da. */
const NO_HOUSE = ['no', 'roof', 'carport', 'greenhouse', 'construction', 'tent', 'container', 'ruins', 'collapsed', 'bridge', 'demolished'];
const SMALL = ['garage', 'garages', 'shed', 'hut', 'kiosk', 'toilets', 'service', 'transformer_tower', 'outbuilding', 'allotment_house'];
const BARNS = ['barn', 'farm_auxiliary', 'stable', 'cowshed', 'sty', 'silo', 'agricultural', 'livestock', 'farm_building'];
const CHURCHES = ['church', 'chapel', 'cathedral', 'monastery', 'basilica'];
const HALLS = ['industrial', 'warehouse', 'retail', 'supermarket', 'commercial', 'hangar', 'manufacture', 'sports_hall', 'fire_station', 'parking', 'storage_tank'];
const BLOCKS = ['apartments', 'office', 'school', 'hotel', 'hospital', 'public', 'civic', 'dormitory', 'university', 'kindergarten', 'government', 'train_station'];

/** Kleiner ist es ein Verschlag, m². */
const SMALLEST = 14;
/** Je Seite und so viele Meter bleiben höchstens NEAR Häuser an der Straße und BEHIND dahinter. */
const BIN = 120;
const NEAR = 8;
const BEHIND = 3;
/** Ab diesem Abstand der Vorderkante steht ein Haus dahinter, m. */
export const BACK_ROW = 42;

const DEGREES = 180 / Math.PI;

interface Rectangle {
  x: number;
  z: number;
  long: number;
  wide: number;
  /** Richtung der langen Seite auf der Karte. */
  angle: number;
}

/** Kleinstes Rechteck um die Punkte, ausgerichtet an einer ihrer Kanten. */
export function enclose(points: readonly Place[]): Rectangle | null {
  let best: Rectangle | null = null;
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1]!, points[index]!];
    const size = Math.hypot(b.x - a.x, b.z - a.z);
    if (size < 0.5) continue;
    const [ux, uz] = [(b.x - a.x) / size, (b.z - a.z) / size];
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const { x, z } of points) {
      const [u, v] = [x * ux + z * uz, z * ux - x * uz];
      [u0, u1, v0, v1] = [Math.min(u0, u), Math.max(u1, u), Math.min(v0, v), Math.max(v1, v)];
    }
    const [du, dv] = [u1 - u0, v1 - v0];
    if (best && du * dv >= best.long * best.wide - 0.01) continue;
    const [u, v] = [(u0 + u1) / 2, (v0 + v1) / 2];
    best = { x: u * ux - v * uz, z: u * uz + v * ux, long: Math.max(du, dv), wide: Math.min(du, dv), angle: Math.atan2(uz, ux) + (du >= dv ? 0 : Math.PI / 2) };
  }
  return best;
}

function kindOf(tags: Tags, area: number): Building[5] {
  const kind = String(tags['building']);
  if (CHURCHES.includes(kind) || tags['amenity'] === 'place_of_worship') return 3;
  if (SMALL.includes(kind) || area < 30) return 1;
  if (BARNS.includes(kind)) return 2;
  if (HALLS.includes(kind)) return 4;
  if (BLOCKS.includes(kind) || area > 500) return 5;
  return 0;
}

/** Häuser neben den Zellen from bis to (ohne to), das Nächste zuerst, wenn es zu viele sind. */
export function buildingsBeside(footprints: readonly Footprint[], path: Path, from: number, to: number): Building[] {
  const bins = new Map<string, { edge: number; building: Building }[]>();
  for (const { tags, points } of footprints) {
    if (NO_HOUSE.includes(String(tags['building']))) continue;
    const box = enclose(points);
    if (!box || box.wide < 2 || box.long * box.wide < SMALLEST || box.long > 250) continue;
    const kind = kindOf(tags, box.long * box.wide);
    for (const { along, side } of path.passes(box, BUILDING_REACH)) {
      if (!path.within(along, from, to) || Math.abs(side) < 3) continue;
      const dir = path.direction(along);
      const turn = box.angle - Math.atan2(dir.z, dir.x);
      const reach = (Math.abs(Math.sin(turn)) * box.long + Math.abs(Math.cos(turn)) * box.wide) / 2;
      const edge = Math.max(0, Math.abs(side) - reach);
      const degrees = ((Math.round(turn * DEGREES) % 180) + 180) % 180;
      const building: Building = [Math.round(along), Math.round(side), degrees, Math.round(Math.min(90, box.long)), Math.round(Math.min(60, box.wide)), kind];
      const key = `${Math.sign(side)} ${edge < BACK_ROW ? 0 : 1} ${Math.floor(along / BIN)}`;
      const list = bins.get(key);
      // Garagen und Schuppen kommen zuletzt dran.
      const entry = { edge: edge + (kind === 1 ? 25 : kind === 3 ? -100 : 0), building };
      if (list) list.push(entry);
      else bins.set(key, [entry]);
    }
  }
  return [...bins]
    .flatMap(([key, list]) => list.sort((a, b) => a.edge - b.edge).slice(0, key.split(' ')[1] === '0' ? NEAR : BEHIND))
    .map(({ building }) => building)
    .sort((a, b) => a[0] - b[0]);
}

/** So nah an der Tour gilt eine Straße als die befahrene oder als Kreuzung, m: GPS-Fehler und abgekürzte Ecken. */
const CONTACT = 12;
/** So weit wird ein Abzweig verfolgt, m. */
const FOLLOW = 90;
/** Am Ende davon muss er so weit weg sein, sonst läuft er neben der Tour her, m. */
const AWAY = 16;
/** Flacher zweigt nichts ab. */
const FLATTEST = Math.sin((20 / 180) * Math.PI);
/** Näher beieinander ist es derselbe Abzweig, m. */
const SAME = 14;
/** Schrittweite auf der Karte, m. */
const STEP = 4;

const flag = (value: unknown): boolean => value !== undefined && value !== 'no';
const nameOf = ({ x, z }: Place): string => `${x.toFixed(1)} ${z.toFixed(1)}`;

function spread(points: readonly Place[]): Place[] {
  const result = [points[0]!];
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1]!, points[index]!];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / STEP));
    for (let step = 1; step <= steps; step++) result.push({ x: a.x + ((b.x - a.x) * step) / steps, z: a.z + ((b.z - a.z) * step) / steps });
  }
  return result;
}

/** Abzweige der Zellen from bis to (ohne to). bridge = Liegt hier eine Brücke? Dann kreuzen sich zwei Straßen, ohne sich zu treffen. */
export function branchesBeside(ways: readonly Way[], path: Path, from: number, to: number, bridge: (place: Place) => boolean): Branch[] {
  const ends = new Map<string, { points: readonly Place[] }[]>();
  for (const { points } of ways) {
    for (const line of [points, [...points].reverse()]) {
      const key = nameOf(line[0]!);
      const list = ends.get(key);
      if (list) list.push({ points: line });
      else ends.set(key, [{ points: line }]);
    }
  }
  /** Linie ab der Kreuzung, bis FOLLOW. Endet der Weg vorher, geht es im geradesten Anschluss weiter: In der Karte sind Straßen zerstückelt. */
  const follow = (start: readonly Place[]): { line: Place[]; long: number } => {
    const line = [start[0]!];
    let long = 0;
    let rest = start.slice(1);
    for (let joins = 0; ; joins++) {
      for (const point of rest) {
        const last = line.at(-1)!;
        long += Math.hypot(point.x - last.x, point.z - last.z);
        line.push(point);
        if (long >= FOLLOW) return { line, long };
      }
      if (joins === 3 || line.length < 2) return { line, long };
      const [before, end] = [line.at(-2)!, line.at(-1)!];
      let best = 0.5;
      rest = [];
      for (const { points } of ends.get(nameOf(end)) ?? []) {
        const next = points[1]!;
        const straight = ((next.x - end.x) * (end.x - before.x) + (next.z - end.z) * (end.z - before.z)) / (Math.hypot(next.x - end.x, next.z - end.z) * Math.hypot(end.x - before.x, end.z - before.z) || 1);
        if (straight <= best) continue;
        best = straight;
        rest = spread(points).slice(1);
      }
      if (rest.length === 0) return { line, long };
    }
  };

  const found: Branch[] = [];
  const leave = (start: readonly Place[], along: number, wide: number): void => {
    if (start.length < 2) return;
    const { line, long } = follow(start);
    if (long < 20) return;
    const far = line[Math.min(line.length - 1, Math.ceil(60 / STEP))]!;
    if (path.away(far, along) < AWAY) return;
    // Richtung über die ersten 30 m: Der Trichter an der Einmündung zählt nicht.
    const [first, next] = [line[0]!, line[Math.min(line.length - 1, Math.ceil(30 / STEP))]!];
    const size = Math.hypot(next.x - first.x, next.z - first.z) || 1;
    const [ax, az] = [(next.x - first.x) / size, (next.z - first.z) / size];
    let at = along;
    let [front, right] = [0, 0];
    // Zurück bis zur Mitte der Straße. Dort kann sie schon anders laufen, deshalb zweimal.
    for (let tries = 0; tries < 2; tries++) {
      const [here, dir] = [path.at(at), path.direction(at)];
      const [ahead, across] = [ax * dir.x + az * dir.z, az * dir.x - ax * dir.z];
      if (Math.abs(across) < FLATTEST) {
        // Vor der Kurve läuft die Tour noch gleichauf mit einer Straße, die geradeaus weitergeht: Dann gilt die Stelle in der Kurve.
        if (tries > 0) break;
        return;
      }
      [front, right] = [ahead, across];
      const [dx, dz] = [first.x - here.x, first.z - here.z];
      const [on, side] = [dx * dir.x + dz * dir.z, dz * dir.x - dx * dir.z];
      at = Math.max(along - 40, Math.min(along + 40, at + on - (front * side) / right));
    }
    if (!path.within(at, from, to) || bridge(path.at(at)) || bridge(first)) return;
    found.push([Math.round(at), Math.round(Math.atan2(right, front) * DEGREES), Math.round(wide * 10), Math.round(Math.min(FOLLOW, long + CONTACT))]);
  };

  for (const { tags, points } of ways) {
    const wide = DRIVABLE[String(tags['highway'])];
    if (wide === undefined || flag(tags['bridge']) || flag(tags['tunnel']) || tags['junction'] === 'roundabout') continue;
    const line = spread(points);
    // Zusammenhängende Berührungen mit der Tour: Wo eine endet, zweigt die Straße ab.
    let open: { along: number; start: number; startAlong: number }[] = [];
    for (let index = 0; index <= line.length; index++) {
      const near = index < line.length ? path.passes(line[index]!, CONTACT) : [];
      const next: typeof open = [];
      for (const chain of open) {
        const hit = near.find(({ along }) => Math.abs(along - chain.along) < 30);
        if (hit) next.push({ ...chain, along: hit.along });
        else {
          leave(line.slice(index - 1), chain.along, wide);
          leave(line.slice(0, chain.start + 1).reverse(), chain.startAlong, wide);
        }
      }
      for (const { along } of near) if (!open.some((chain) => Math.abs(along - chain.along) < 30)) next.push({ along, start: index, startAlong: along });
      open = next;
    }
  }

  // Zwei Fahrbahnen einer Einmündung, zerstückelte Wege: Die breitere, dann die längere bleibt.
  const kept: Branch[] = [];
  for (const branch of found.sort((a, b) => b[2] - a[2] || b[3] - a[3])) {
    if (!kept.some(([along, turn]) => Math.sign(turn) === Math.sign(branch[1]) && Math.abs(along - branch[0]) < SAME)) kept.push(branch);
  }
  return kept.sort((a, b) => a[0] - b[0]);
}

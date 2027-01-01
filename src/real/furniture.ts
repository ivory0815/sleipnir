import { Bins, boxOf, clamp, round, touches, type Box } from './geometry';
import { isRail, isWay, widthOf, yes } from './osm';
import type { PathIndex } from './path';
import type { Block, Furniture, Point2, Thing } from './types';

/** So weit neben der Tour stehen Laternen, Ampeln und Schilder, m. */
const FURNISHED = 150;
/** Zebrastreifen und Haltlinien, m. */
const MARKED = 110;
/** Näher als so an der Linie der Tour steht nichts: Dort fahren Rad und Kamera, m. */
const CLEAR = 1.5;
/** Zwei gleiche Dinge stehen mindestens so weit auseinander, m. */
const APART = 2.5;

interface Arm {
  way: Thing;
  /** Vom Punkt weg entlang des Wegs, Länge 1. */
  ux: number;
  uz: number;
  half: number;
  /** Fährt der Verkehr auf diesem Arm zum Punkt hin in Zeichenrichtung des Wegs? */
  forward: boolean;
  /** Darf er das laut Einbahnregel? */
  open: boolean;
}

const nameOf = ([x, z]: Point2): string => `${x} ${z}`;
const DRIVEN = /^(motorway|trunk|primary|secondary|tertiary|residential|unclassified|living_street|road|service)/;
const isDriven = (thing: Thing): boolean => DRIVEN.test(thing.tags['highway'] ?? '') && isWay(thing);

/** Amtliche Nummern (Deutschland) und die üblichen Wörter der Karte zu den Bildern in signs.ts. */
const SIGNS: readonly (readonly [code: RegExp, look: string])[] = [
  [/^(206|stop)$/, 'stop'], [/^(205|give_way|yield)$/, 'achtung'], [/^306$/, 'vorfahrt'], [/^301$/, 'warnung'], [/^267$/, 'einfahrt'], [/^274\.1/, 'zone30'], [/^325(\.1)?$/, 'spiel'],
  [/^(250|251|253|255|260|262|264|265)$/, 'verbot'], [/^(283|286)$/, 'halteverbot'], [/^(237)$/, 'rad'], [/^239$/, 'fuss'], [/^(240|241)$/, 'radfuss'], [/^(314|315)(\.\d)?$/, 'parken'],
  [/^(350|crossing)$/, 'zebra'], [/^(310|311|city_limit)$/, 'ort'], [/^224$/, 'halt'], [/^(209|211|214|215|222)$/, 'pfeil'], [/^220$/, 'einbahn'], [/^(1\d\d|hazard)$/, 'warnung'],
];
const SPEEDS = [20, 30, 40, 50, 60, 70, 80, 100];

/** Bilder zu einem Eintrag wie „DE:205;DE:237“. Was die App nicht kennt, bleibt weg. */
export function looksOf(value: string, maxspeed = ''): string[] {
  const found: string[] = [];
  for (const part of value.split(/[;,|]/)) {
    const hit = /^\s*(?:[A-Z]{2}:)?([\w.]+?)(?:-(\d+))?(?:\[(\d+)[^\]]*\])?\s*$/.exec(part);
    if (!hit) continue;
    const [, code, dash, bracket] = hit;
    if (code === '274' || code === 'maxspeed') {
      const speed = Number(bracket ?? (dash && Number(dash) > 9 ? dash : maxspeed));
      if (SPEEDS.includes(speed)) found.push(`tempo${speed}`);
      continue;
    }
    const look = SIGNS.find(([wanted]) => wanted.test(code!))?.[1];
    if (look && !found.includes(look)) found.push(look);
  }
  return found.slice(0, 2);
}

const POINTS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
/** Himmelsrichtung als Winkel; null, wenn nichts Brauchbares dasteht. */
function bearing(value: string | undefined): number | null {
  if (value === undefined) return null;
  const point = POINTS.indexOf(value.trim().toUpperCase());
  const degrees = point >= 0 ? point * 22.5 : /^\s*\d+(\.\d+)?\s*$/.test(value) ? Number(value) : NaN;
  // Norden ist -z.
  return Number.isNaN(degrees) ? null : Math.atan2(Math.sin((degrees * Math.PI) / 180), -Math.cos((degrees * Math.PI) / 180));
}

export interface FurnitureGround {
  path: PathIndex;
  box: Box;
  mine(x: number, z: number): boolean;
  /** Boden oder Brückenplatte. */
  standAt(x: number, z: number): number;
  /** Steht dort ein Haus? */
  solid(x: number, z: number): boolean;
}

/**
 * Was die Karte am Straßenrand kennt. Ampeln und Vorfahrtschilder stehen in der Karte oft als Punkt mitten auf der
 * Straße: Sie rücken rechts neben die Fahrbahn, dem Verkehr zugewandt, für den sie gelten. Jedes Ding hängt nur von
 * seiner Umgebung ab, nie vom Block, in dem gerechnet wird.
 */
export function furnish(things: readonly Thing[], { path, box, mine, standAt, solid }: FurnitureGround): { furniture: Furniture[]; marks: Block['dashes'] } {
  const furniture: Furniture[] = [];
  const marks: Block['dashes'] = [];
  const near: Box = [box[0] - 60, box[1] - 60, box[2] + 60, box[3] + 60];
  const nodes = things.filter(({ line, tags }) => line.length === 1 && tags['natural'] !== 'tree' && touches(boxOf(line), near));
  if (nodes.length === 0) return { furniture, marks };

  const wanted = new Set(nodes.map(({ line }) => nameOf(line[0]!)));
  const signals = new Set(nodes.filter(({ tags }) => tags['highway'] === 'traffic_signals').map(({ line }) => nameOf(line[0]!)));
  const arms = new Map<string, Arm[]>();
  const roads = new Bins<{ a: Point2; b: Point2; half: number; way: Thing }>(30);
  for (const way of things) {
    if (!isDriven(way)) continue;
    const { line, tags } = way;
    const half = widthOf(tags) / 2;
    const oneway = /^motorway/.test(tags['highway']!) || tags['oneway'] === 'yes' || tags['oneway'] === '1' ? 1 : tags['oneway'] === '-1' ? -1 : 0;
    for (const [i, point] of line.entries()) {
      if (i > 0 && touches(boxOf([line[i - 1]!, point]), near, 20)) {
        const [x0, z0, x1, z1] = boxOf([line[i - 1]!, point]);
        roads.put([x0 - 14, z0 - 14, x1 + 14, z1 + 14], { a: line[i - 1]!, b: point, half, way });
      }
      if (!wanted.has(nameOf(point))) continue;
      const list = arms.get(nameOf(point)) ?? [];
      arms.set(nameOf(point), list);
      for (const by of [-1, 1] as const) {
        if (!line[i + by]) continue;
        // Kreuzungen in Teilen: Führt der Arm gleich zur nächsten Ampel, liegt er mitten auf der Kreuzung.
        let [run, inner] = [0, false];
        for (let k = i + by; line[k] && run < 26 && !inner; k += by) {
          run += Math.hypot(line[k]![0] - line[k - by]![0], line[k]![1] - line[k - by]![1]);
          inner = run < 26 && signals.has(nameOf(line[k]!));
        }
        const [dx, dz] = [line[i + by]![0] - point[0], line[i + by]![1] - point[1]];
        const size = Math.hypot(dx, dz);
        if (size < 0.05) continue;
        // Rückt der Arm nach hinten, fährt man auf ihm in Zeichenrichtung zum Punkt.
        list.push({ way, ux: dx / size, uz: dz / size, half, forward: by === -1, open: !inner && (oneway === 0 || (oneway === 1) === (by === -1)) });
      }
    }
  }

  const put = (item: Omit<Furniture, 'y'>, own = false): boolean => {
    const [x, z] = [round(item.x), round(item.z)];
    if (path.nearest(x, z, FURNISHED).best < 0 || path.nearest(x, z, CLEAR).best >= 0 || solid(x, z)) return false;
    // Was die App selbst neben die Straße rückt, darf nicht auf der nächsten stehen.
    if (own && roads.at(x, z).some(({ a, b, half }) => gap(x, z, a, b) < half + 0.2)) return false;
    if (furniture.some((other) => other.kind === item.kind && Math.hypot(other.x - x, other.z - z) < APART)) return false;
    furniture.push({ ...item, x, z, y: round(standAt(x, z)), turn: round(item.turn) });
    return true;
  };
  const mark = (x0: number, z0: number, x1: number, z1: number, wide: number): void => {
    const [x, z] = [(x0 + x1) / 2, (z0 + z1) / 2];
    if (!mine(x, z) || path.nearest(x, z, MARKED).best < 0) return;
    marks.push([round(x0), round(standAt(x0, z0)), round(z0), round(x1), round(standAt(x1, z1)), round(z1), wide]);
  };
  /** Nächste Straße neben einem Punkt: Richtung hin, Fahrtrichtung auf seiner Seite. */
  const roadside = (x: number, z: number): { to: number; along: number; away: number; way: Thing } | null => {
    let best: { to: number; along: number; away: number; way: Thing } | null = null;
    for (const { a, b, way } of roads.at(x, z)) {
      const away = gap(x, z, a, b);
      if (best && away >= best.away) continue;
      const size = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [ux, uz] = [(b[0] - a[0]) / size, (b[1] - a[1]) / size];
      // Rechts neben der Fahrtrichtung ist (-uz, ux).
      const right = (x - a[0]) * -uz + (z - a[1]) * ux;
      const side = right >= 0 ? 1 : -1;
      best = { away, way, to: Math.atan2(uz * side, -ux * side), along: Math.atan2(ux * side, uz * side) };
    }
    return best;
  };
  /** Rechts neben der Fahrbahn, dem Verkehr zugewandt, der auf arm zum Punkt fährt. */
  const beside = ([x, z]: Point2, { ux, uz, half }: Arm, back: number): { x: number; z: number; turn: number } => ({
    x: x + ux * back + uz * (half + 0.7), z: z + uz * back - ux * (half + 0.7), turn: Math.atan2(ux, uz),
  });
  const stopLine = ([x, z]: Point2, { ux, uz, half, way }: Arm, back: number): void => {
    if (yes(way.tags['bridge'])) return;
    const single = way.tags['oneway'] === 'yes';
    const [from, to] = [single ? -half + 0.3 : 0.15, half - 0.3];
    mark(x + ux * back + uz * from, z + uz * back - ux * from, x + ux * back + uz * to, z + uz * back - ux * to, 0.4);
  };

  for (const { tags, line } of nodes) {
    const at = line[0]!;
    const [x, z] = at;
    const own = arms.get(nameOf(at)) ?? [];
    const { highway } = tags;
    const crossing = tags['crossing'] ?? '';
    if (highway === 'traffic_signals' || (highway === 'crossing' && crossing === 'traffic_signals')) {
      const junction = new Set(own.map(({ way }) => way.id)).size > 1 && own.length > 2;
      const said = tags['traffic_signals:direction'] ?? tags['direction'];
      const widest = own.reduce((most, { half }) => Math.max(most, half), 0);
      for (const arm of own) {
        if (!arm.open || arm.way.tags['highway'] === 'service' || (!junction && (said === 'forward' || said === 'backward') && (said === 'forward') !== arm.forward)) continue;
        const back = junction ? widest + 2.5 : 1;
        const spot = beside(at, arm, back);
        // Wer mit der Tour fährt, hat Grün, die anderen warten.
        const { best } = path.nearest(spot.x, spot.z, 40);
        const [p, q] = [path.line[Math.max(0, best - 2)], path.line[Math.min(path.line.length - 1, best + 2)]];
        const size = best < 0 ? 0 : Math.hypot(q![0] - p![0], q![1] - p![1]);
        const same = size > 0 && Math.abs(((q![0] - p![0]) * arm.ux + (q![1] - p![1]) * arm.uz) / size) > 0.7;
        if (mine(spot.x, spot.z)) put({ kind: 'ampel', ...spot, look: [same ? 'gruen' : 'rot'] }, true);
        stopLine(at, arm, back + 0.8);
      }
    }
    if (highway === 'crossing' && own.length > 0 && !yes(own[0]!.way.tags['bridge'])) {
      const { ux, uz, half } = own.reduce((wide, arm) => (arm.half > wide.half ? arm : wide));
      const zebra = tags['crossing_ref'] === 'zebra' || crossing === 'zebra' || /zebra/.test(tags['crossing:markings'] ?? '') || (['marked', 'uncontrolled'].includes(crossing) && !['no', 'dashes', 'dots', 'lines'].includes(tags['crossing:markings'] ?? ''));
      if (zebra) for (let side = -half + 0.5; side <= half - 0.25; side += 1) mark(x - uz * side - ux * 1.6, z + ux * side - uz * 1.6, x - uz * side + ux * 1.6, z + ux * side + uz * 1.6, 0.5);
      else if (crossing === 'traffic_signals') {
        for (const end of [-1.8, 1.8]) for (let side = -half + 0.2; side < half - 0.5; side += 0.8) mark(x - uz * side + ux * end, z + ux * side + uz * end, x - uz * (side + 0.5) + ux * end, z + ux * (side + 0.5) + uz * end, 0.14);
      }
    }
    if (highway === 'street_lamp' && mine(x, z)) {
      const road = roadside(x, z);
      const main = road !== null && road.away < 14;
      put({ kind: 'laterne', x, z, turn: road?.to ?? 0, high: main && /^(trunk|primary|secondary|tertiary)/.test(road.way.tags['highway']!) ? 8 : main ? 5.6 : 4 });
    }
    if (highway === 'bus_stop' || (tags['public_transport'] === 'platform' && !isRail(tags))) {
      const road = roadside(x, z);
      const arm = own.find(({ forward }) => forward);
      // Liegt der Punkt auf der Straße, steht das Schild am rechten Rand.
      const spot = arm ? { ...beside(at, arm, 0), turn: Math.atan2(arm.uz, -arm.ux) } : { x, z, turn: road?.to ?? 0 };
      if (mine(spot.x, spot.z)) {
        const [bx, bz] = [spot.x - Math.sin(spot.turn) * 1.6, spot.z - Math.cos(spot.turn) * 1.6];
        const free = [-2, 0, 2].every((by) => !solid(bx + Math.cos(spot.turn) * by, bz - Math.sin(spot.turn) * by) && path.nearest(bx + Math.cos(spot.turn) * by, bz - Math.sin(spot.turn) * by, 2.6).best < 0);
        put({ kind: 'halt', ...spot, look: ['halt'], ...(tags['shelter'] === 'yes' && free && { roof: true }) }, arm !== undefined);
      }
    }
    const looks = highway === 'stop' ? ['stop'] : highway === 'give_way' ? ['achtung'] : tags['traffic_sign'] ? looksOf(tags['traffic_sign'], tags['maxspeed']) : [];
    if (looks.length === 0) continue;
    if (own.length > 0) {
      // Auf der Straße eingetragen. Ohne Richtung gilt es zur näheren Kreuzung hin: zum näheren Ende des Wegs.
      const said = tags['direction'];
      const { way } = own[0]!;
      const reach = (from: Point2): number => Math.hypot(from[0] - x, from[1] - z);
      const forward = said === 'backward' ? false : said === 'forward' ? true : way.tags['oneway'] === 'yes' || highway === undefined || reach(way.line.at(-1)!) <= reach(way.line[0]!);
      const arm = own.find((other) => other.way === way && other.forward === forward) ?? own[0]!;
      const spot = beside(at, arm, 0.5);
      if (mine(spot.x, spot.z)) put({ kind: 'schild', ...spot, look: looks }, true);
      if (highway === 'stop') stopLine(at, arm, 0.5);
    } else if (mine(x, z)) {
      const road = roadside(x, z);
      const turn = bearing(tags['direction']) ?? (road ? road.along + Math.PI : 0);
      put({ kind: 'schild', x, z, turn: Math.atan2(Math.sin(turn), Math.cos(turn)), look: looks });
    }
  }
  return { furniture, marks };
}

/** Abstand eines Orts zu einer Strecke. */
function gap(x: number, z: number, a: Point2, b: Point2): number {
  const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
  const t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  return Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z);
}


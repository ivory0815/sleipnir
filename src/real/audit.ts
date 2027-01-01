import { haus } from '../scene/comic/haeuser';
import { Netz } from '../scene/comic/netz';
import { sceneOf } from '../scene/real/blockScene';
import { Bins, boxOf, clamp, inside } from './geometry';
import type { CoursePoint } from '../ride/course';
import { RealRoad } from './road';
import { BLOCK, BLOCK_CELLS, CELL, type Block, type Head, type Point2 } from './types';
import { HEIGHT_ROW } from './shape';

/*
 * Selbstprüfung einer gerechneten Welt: fährt die ganze Strecke ab und zählt, was dort nicht sein darf. Gemessen wird an dem,
 * was gezeichnet wird, nicht an den Zwischenschritten. Nur für Tests und scripts/strecke/pruefen-fahrt.mjs, nicht in der App.
 */

/** Eine Stelle mit einem Verstoß: Linienmeter und Stärke. Benachbarte Meter zählen als eine. */
export interface Fault {
  meter: number;
  /** Bis hierhin, m. */
  to: number;
  by: number;
}

export const LIMITS = {
  /** Höhenunterschied der Fahrbahn je Meter über die Steigung hinaus, m. */
  step: 0.05,
  /** Änderung der Steigung innerhalb von 4 m. */
  kink: 0.02,
  /** Bodenwelle: Abweichung der Fahrbahn von der Mitte zwischen 30 m davor und dahinter, m. */
  wave: 0.45,
  /** Dasselbe auf den Rampen einer Brücke, über die die Tour selbst fährt: Sie sind wirklich so steil. */
  ramp: 1.1,
  /** Knick des gezeichneten Bodens in Fahrtrichtung bis 25 m neben der Fahrbahn, Änderung der Steigung innerhalb von 4 m. */
  edge: 0.1,
  /** Dasselbe an Dämmen, bis 40 m neben Brücken. Ufer zählen nicht. */
  dam: 0.6,
  /** So weit neben der Fahrbahn gilt das, m. */
  beside: 25,
  /** Fahrer samt Lenker und etwas Luft: halbe Breite, unterer und oberer Rand über der Fahrbahn, m. */
  half: 0.6,
  low: 0.35,
  high: 2.1,
} as const;

export interface Report {
  km: number;
  /** Fahrbahn. */
  stufen: Fault[];
  knicke: Fault[];
  wellen: Fault[];
  /** Boden neben der Fahrbahn. */
  ecken: Fault[];
  /** Fahrbahn unter dem Wasserspiegel nahebei, und Wasser, das über dem Boden am Ufer steht. */
  wasserFahrbahn: Fault[];
  wasserBoden: Fault[];
  /** Was im Fahrkorridor steht. */
  haus: Fault[];
  mauer: Fault[];
  bruecke: Fault[];
  moebel: Fault[];
}

const cluster = (hits: readonly (readonly [meter: number, by: number])[], gap = 6): Fault[] => {
  const list: Fault[] = [];
  for (const [meter, by] of [...hits].sort((a, b) => a[0] - b[0])) {
    const last = list.at(-1);
    if (last && meter - last.to <= gap) {
      last.to = meter;
      if (Math.abs(by) > Math.abs(last.by)) last.by = by;
    } else list.push({ meter, to: meter, by });
  }
  return list;
};

type P3 = readonly [number, number, number];

/** Der gezeichnete Boden samt ans Ufer gerückten Eckpunkten. */
export class DrawnGround {
  private readonly blocks = new Map<string, { heights: Int32Array; moved: Map<number, Point2>; bx: number; bz: number }>();

  constructor(blocks: readonly Block[]) {
    for (const { bx, bz, heights, moved } of blocks) {
      let value = 0;
      this.blocks.set(`${bx} ${bz}`, { heights: Int32Array.from(heights, (by) => (value += by)), moved: new Map(moved.map(([at, x, z]) => [at, [x, z]])), bx, bz });
    }
  }

  /** Eckpunkt des Gitters, in Zellen ab dem Start; null, wo nichts gebaut ist. */
  corner(column: number, row: number): P3 | null {
    const [bx, bz] = [Math.floor(column / BLOCK_CELLS), Math.floor(row / BLOCK_CELLS)];
    const block = this.blocks.get(`${bx} ${bz}`);
    if (!block) return null;
    const [c, r] = [column - bx * BLOCK_CELLS, row - bz * BLOCK_CELLS];
    const [x, z] = block.moved.get(r * (BLOCK_CELLS + 1) + c) ?? [column * CELL, row * CELL];
    return [x, block.heights[(r + 1) * HEIGHT_ROW + c + 1]! / 100, z];
  }

  at(x: number, z: number): number {
    const [c0, r0] = [Math.floor(x / CELL), Math.floor(z / CELL)];
    let best = NaN;
    for (let c = c0 - 1; c <= c0 + 1; c++) {
      for (let r = r0 - 1; r <= r0 + 1; r++) {
        const [a, b, d, e] = [this.corner(c, r), this.corner(c, r + 1), this.corner(c + 1, r), this.corner(c + 1, r + 1)];
        if (!a || !b || !d || !e) continue;
        for (const [p, q, s] of [[a, b, d], [d, b, e]] as const) {
          const size = (q[2] - p[2]) * (s[0] - p[0]) - (q[0] - p[0]) * (s[2] - p[2]);
          if (size < 1e-6) continue;
          const u = ((q[2] - z) * (s[0] - x) - (q[0] - x) * (s[2] - z)) / size;
          const v = ((z - p[2]) * (s[0] - p[0]) - (x - p[0]) * (s[2] - p[2])) / size;
          if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue;
          const y = u * p[1] + v * q[1] + (1 - u - v) * s[1];
          if (!(y <= best)) best = y;
        }
      }
    }
    return best;
  }
}

/** Berührt das Dreieck den Quader um at (Achsen: Fahrtrichtung, quer, oben)? Trennachsen des Quaders und der Fläche genügen für dünne Scheiben. */
function pierces(tri: readonly [P3, P3, P3], x: number, y: number, z: number, dirX: number, dirZ: number, long: number, half: number, low: number, high: number): boolean {
  // Zuschneiden auf den Quader: Bleibt etwas übrig, berührt es ihn.
  let points = tri.map(([px, py, pz]): P3 => [(px - x) * dirX + (pz - z) * dirZ, py - y, -(px - x) * dirZ + (pz - z) * dirX]);
  for (const [axis, limit, sign] of [[0, -long, 1], [0, long, -1], [1, low, 1], [1, high, -1], [2, -half, 1], [2, half, -1]] as const) {
    const next: P3[] = [];
    for (let i = 0; i < points.length; i++) {
      const [a, b] = [points[i]!, points[(i + 1) % points.length]!];
      const [ina, inb] = [(a[axis] - limit) * sign >= 0, (b[axis] - limit) * sign >= 0];
      if (ina) next.push(a);
      if (ina === inb) continue;
      const t = (limit - a[axis]) / (b[axis] - a[axis]);
      next.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t]);
    }
    points = next;
    if (points.length === 0) return false;
  }
  return true;
}

interface Drawn { positions: ArrayLike<number>; index?: ArrayLike<number>; bx: number; bz: number }
/** Baut aus einem Block die Dreiecke, die gezeichnet werden: je drei Ecken, ab der Ecke des Blocks. */
type Draw = (block: Block, path: Head['path']) => Drawn[];
const drawn: Draw = (block, path) => {
  const { bx, bz } = block;
  const net = new Netz(bx * BLOCK, bz * BLOCK);
  for (const house of block.houses) haus(net, house);
  const houses = net.build();
  return [...sceneOf(block, path).city.map(({ positions }) => ({ positions, bx, bz })), ...(houses ? [{ positions: houses.attributes[0]!.array, index: houses.index, bx, bz }] : [])];
};

/** Wo gezeichnete Dreiecke den Fahrkorridor berühren. */
export function corridor(rides: readonly CoursePoint[], parts: Iterable<Drawn>): Fault[] {
  const bins = new Bins<number>(16);
  rides.forEach(({ x, z }, m) => bins.put([x - 1.5, z - 1.5, x + 1.5, z + 1.5], m));
  const hits = new Map<number, number>();
  for (const { positions, index, bx, bz } of parts) {
    const count = index?.length ?? positions.length / 3;
    for (let i = 0; i < count; i += 3) {
      const tri = [0, 1, 2].map((k): P3 => { const at = (index ? index[i + k]! : i + k) * 3; return [positions[at]! + bx * BLOCK, positions[at + 1]!, positions[at + 2]! + bz * BLOCK]; }) as [P3, P3, P3];
      const [x0, z0, x1, z1] = boxOf(tri.map(([x, , z]): Point2 => [x, z]));
      for (const m of bins.within([x0, z0, x1, z1])) {
        if (hits.has(m)) continue;
        const { x, z, height, dirX, dirZ } = rides[m]!;
        if (pierces(tri, x, height, z, dirX, dirZ, 0.5, LIMITS.half, LIMITS.low, LIMITS.high)) hits.set(m, 1);
      }
    }
  }
  return cluster([...hits]);
}

/** Lage der Fahrt zu jedem Linienmeter. */
export function ridesOf({ path, length, loop }: Pick<Head, 'path' | 'length' | 'loop'>): CoursePoint[] {
  const road = new RealRoad(path, length, loop, { length, loop });
  return Array.from({ length: Math.floor(road.total) + 1 }, (_, meter) => road.pointAt(meter));
}

/** Fährt die ganze Strecke ab. */
export function audit(head: Pick<Head, 'path' | 'length' | 'loop'>, blocks: readonly Block[]): Report {
  const { path } = head;
  const rides = ridesOf(head);
  const count = rides.length - 1;
  const kind = (meter: number): number => path.bridge[clamp(Math.round(meter / path.step), 0, path.bridge.length - 1)]!;
  const ground = new DrawnGround(blocks);

  // --- Fahrbahn
  const [stufen, knicke, wellen]: [number, number][][] = [[], [], []];
  const raised = new Uint8Array(count + 1);
  for (let m = 0; m <= count; m++) if (kind(m) === 1) raised.fill(1, Math.max(0, m - 200), m + 200);
  const y = (meter: number): number => rides[clamp(meter, 0, count)]!.height;
  for (let m = 2; m < count - 2; m++) {
    const jerk = y(m + 1) - y(m) - (y(m + 2) - y(m - 1)) / 3;
    if (Math.abs(jerk) > LIMITS.step) stufen!.push([m, jerk]);
    const kink = (y(m + 3) - y(m + 1) - (y(m - 1) - y(m - 3))) / 2;
    if (m > 3 && Math.abs(kink) > LIMITS.kink) knicke!.push([m, kink]);
    const wave = y(m) - (y(m - 30) + y(m + 30)) / 2;
    if (m > 30 && m < count - 30 && Math.abs(wave) > (raised[m] ? LIMITS.ramp : LIMITS.wave)) wellen!.push([m, wave]);
  }

  // --- Boden daneben, in Streifen parallel zur Fahrbahn
  const ecken: [number, number][] = [];
  const waters = new Bins<{ levelAt: (x: number, z: number) => number; rings: Point2[][] }>(64);
  for (const { waters: list } of blocks) {
    for (const { level, levels, rings } of list) {
      const known = levels?.flatMap((own, i) => own.map((height, k) => [...rings[i]![k]!, height] as const));
      // Der Spiegel eines Flusses an einem Ort: der des nächsten Eckpunkts
      const levelAt = (x: number, z: number): number => known?.reduce((best, point) => (Math.hypot(point[0] - x, point[1] - z) < Math.hypot(best[0] - x, best[1] - z) ? point : best))[2] ?? level;
      waters.put(boxOf(rings[0]!), { levelAt, rings });
    }
  }
  /** Ufer in der Nähe: Dort darf der Boden Kanten haben. */
  const shores = new Bins<true>(8);
  for (const { waters: list } of blocks) for (const { rings } of list) for (const ring of rings) ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]!; for (let t = 0, size = Math.hypot(b[0] - a[0], b[1] - a[1]); t <= size; t += 6) { const [x, z] = [a[0] + ((b[0] - a[0]) * t) / (size || 1), a[1] + ((b[1] - a[1]) * t) / (size || 1)]; shores.put([x, z, x, z], true); } });
  const wet = (x: number, z: number): boolean => shores.within([x - 12, z - 12, x + 12, z + 12]).size > 0 || waters.at(x, z).some(({ rings }) => inside(rings, x, z));
  const decks = new Bins<true>(40);
  for (const { decks: list } of blocks) for (const { line, width } of list) for (let i = 1; i < line.length; i++) decks.put(boxOf([[line[i - 1]![0] - width, line[i - 1]![2] - width], [line[i]![0] + width, line[i]![2] + width], [line[i - 1]![0] + width, line[i - 1]![2] + width], [line[i]![0] - width, line[i]![2] - width]]), true);
  for (const side of [0, -2, 2, -4.5, 4.5, -8, 8, -13, 13, -19, 19, -LIMITS.beside, LIMITS.beside]) {
    const line = rides.map(({ x, z, dirX, dirZ }): Point2 => [x - dirZ * side, z + dirX * side]);
    const heights = line.map(([x, z], m) => (kind(m) === 0 ? ground.at(x, z) : NaN));
    for (let m = 4; m < count - 4; m++) {
      const [x, z] = line[m]!;
      const [bx, bz, cx, cz] = [...line[m - 4]!, ...line[m + 4]!];
      // In engen Kurven läuft der Streifen innen auf der Stelle: Weg messen, nicht Meter.
      const [before, after] = [Math.hypot(x - bx, z - bz), Math.hypot(cx - x, cz - z)];
      if (Math.min(before, after) < 2) continue;
      const kink = (heights[m + 4]! - heights[m]!) / after - (heights[m]! - heights[m - 4]!) / before;
      if (Math.abs(kink) > LIMITS.edge && (Math.abs(kink) > LIMITS.dam || decks.within([x - 40, z - 40, x + 40, z + 40]).size === 0) && decks.at(x, z).length === 0 && !wet(x, z)) ecken.push([m, kink]);
    }
  }

  // --- Wasser
  const [wasserFahrbahn, wasserBoden]: [number, number][][] = [[], []];
  for (let m = 0; m <= count; m += 2) {
    const { x, z, height, dirX, dirZ } = rides[m]!;
    if (kind(m) === 2) continue;
    // Höchster Spiegel im Umkreis von 25 m
    for (const { levelAt, rings } of waters.within([x - 25, z - 25, x + 25, z + 25])) {
      const level = levelAt(x, z);
      if (level < height - 0.25) continue;
      const near = [0, 8, 16, 25].some((r) => [0, 1, 2, 3, 4, 5, 6, 7].some((k) => inside(rings, x + Math.cos(k * 0.785) * r, z + Math.sin(k * 0.785) * r)));
      if (near) wasserFahrbahn!.push([m, level - height]);
    }
    if (m % 4 !== 0) continue;
    // Eckpunkte des Bodens links und rechts bis 90 m, die trocken sein sollen, aber tiefer liegen als das Wasser gleich daneben
    for (let side = -90; side <= 90; side += 3) {
      const [px, pz] = [x - dirZ * side, z + dirX * side];
      const list = waters.within([px - 6, pz - 6, px + 6, pz + 6]);
      if (list.size === 0) continue;
      const own = ground.at(px, pz);
      if (Number.isNaN(own) || [...list].some(({ rings }) => inside(rings, px, pz))) continue;
      for (const { levelAt, rings } of list) {
        const level = levelAt(px, pz);
        if (own > level + 0.02) continue;
        if ([0, 1, 2, 3, 4, 5, 6, 7].some((k) => inside(rings, px + Math.cos(k * 0.785) * 5, pz + Math.sin(k * 0.785) * 5))) wasserBoden!.push([m, level - own]);
      }
    }
  }

  // --- Fahrkorridor: alles Gezeichnete, das ihn berührt
  const NOTHING = { houses: [], barriers: [], decks: [], fills: [], bores: [], furniture: [], strokes: [], areas: [], dashes: [], waters: [], trees: [] };
  const rideBins = new Bins<true>(BLOCK);
  for (const { x, z } of rides) rideBins.put([x - 60, z - 60, x + 60, z + 60], true);
  const busy = blocks.filter(({ bx, bz }) => rideBins.at((bx + 0.5) * BLOCK, (bz + 0.5) * BLOCK).length > 0);
  const through = (keep: (block: Block) => Partial<Block>): Fault[] => corridor(rides, busy.flatMap((block) => drawn({ ...block, ...NOTHING, ...keep(block) }, path)));
  return {
    km: count / 1000,
    stufen: cluster(stufen!), knicke: cluster(knicke!), wellen: cluster(wellen!), ecken: cluster(ecken),
    wasserFahrbahn: cluster(wasserFahrbahn!), wasserBoden: cluster(wasserBoden!),
    haus: through(({ houses }) => ({ houses })),
    mauer: through(({ barriers }) => ({ barriers })),
    bruecke: through(({ decks: own, fills, bores }) => ({ decks: own, fills, ...(bores && { bores }) })),
    moebel: through(({ furniture }) => (furniture ? { furniture } : {})),
  };
}

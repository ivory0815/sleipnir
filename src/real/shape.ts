import { abutments, beside, Bridges, type Part } from './bridges';
import { cellKey, clamp, crossing, round, smooth, type Bins, type Box } from './geometry';
import { packNumbers, unpackNumbers } from './pack';
import type { PathIndex } from './path';
import { Shores, type Terrain } from './terrain';
import { BLOCK, BLOCK_CELLS, BORE, CELL, REACH, TILE, VAULT, type Point2 } from './types';
import { bank } from './water';

/** So viele Zellen rechnet ein Block über seinen Rand hinaus: Was am Rand geschieht, hängt nie davon ab, welcher Block fragt. */
const MARGIN = 16;
const WIDE = BLOCK_CELLS + 1 + MARGIN * 2;

/** So weit neben der Tour wirkt ihre Höhe auf den Boden, m. */
const VERGE = 14;

/** Fertiger Boden eines Blocks. */
export interface Shape {
  /** Höhen in cm mit einer Reihe Rand, BLOCK_CELLS + 3 je Seite. */
  heights: Int32Array;
  moved: [at: number, x: number, z: number][];
  /** Vorhandene Kacheln. */
  tiles: number[];
}
export const HEIGHT_ROW = BLOCK_CELLS + 3;

/** Kacheln eines Blocks, die nah genug an der Tour liegen. */
export function tilesOf(path: PathIndex, bx: number, bz: number): number[] {
  const side = TILE * CELL;
  const count = BLOCK / side;
  const rough = path.roughIn([bx * BLOCK, bz * BLOCK, (bx + 1) * BLOCK, (bz + 1) * BLOCK], REACH + 40);
  const tiles: number[] = [];
  for (let r = 0; r < count; r++) for (let c = 0; c < count; c++) if (rough(bx * BLOCK + (c + 0.5) * side, bz * BLOCK + (r + 0.5) * side) < REACH + 30) tiles.push(r * count + c);
  return tiles;
}

/** Liegt die Tour (am Boden) dazwischen? Dann endet die Böschung vor ihr und kommt drüben nicht wieder hoch. */
function beyondTour(path: PathIndex, x: number, z: number, px: number, pz: number): boolean {
  const { points } = path;
  const { best } = path.nearest(x, z, 40, false);
  if (best < 0) return false;
  for (let k = Math.max(1, best - 20); k < Math.min(points.length, best + 20); k++) {
    const [a, b] = [points[k - 1]!, points[k]!];
    if (!b.bridge && crossing(x, z, px, pz, a.x, a.z, b.x, b.z)) return true;
  }
  return false;
}

/** Durchgänge des Weichzeichners, je 2 Zellen weit. Zusammen mit den Nachbarn eines Eckpunkts bleibt das innerhalb von MARGIN. */
const PASSES = 6;

/** Rundet Böschungen und Kanten ab. fixed = Eckpunkte, die bleiben, wie sie sind: Wasser, Ufer, Widerlager. Sie zählen beim Mitteln mit. */
function rounded(heights: Float64Array, fixed: Uint8Array): void {
  const other = new Float64Array(heights.length);
  for (let pass = 0; pass < PASSES; pass++) {
    for (const [from, to, step] of [[heights, other, 1], [other, heights, WIDE]] as const) {
      for (let at = 0; at < from.length; at++) {
        const place = step === 1 ? at % WIDE : Math.floor(at / WIDE);
        to[at] = fixed[at] || place < 2 || place > WIDE - 3 ? from[at]! : (from[at - 2 * step]! + 4 * from[at - step]! + 6 * from[at]! + 4 * from[at + step]! + from[at + 2 * step]!) / 16;
      }
    }
  }
}

/** So weit rechnet shapeBlock über den Block hinaus, m. */
export const SHAPE_MARGIN = (MARGIN + 1) * CELL;

/** Formt den Boden eines Blocks: Dämme, Ufer, Widerlager und zuletzt die Fahrbahn. level = Straßen am Boden ringsum (Bridges.levelIn). */
export function shapeBlock(terrain: Terrain, bridges: Bridges, level: Bins<Part>, bx: number, bz: number): Shape {
  const { path } = terrain;
  const { points } = path;
  const [c0, r0] = [bx * BLOCK_CELLS - MARGIN, bz * BLOCK_CELLS - MARGIN];
  const box: Box = [c0 * CELL, r0 * CELL, (c0 + WIDE) * CELL, (r0 + WIDE) * CELL];
  const count = WIDE * WIDE;
  const rough = path.roughIn(box, REACH + 100);
  const away = new Float32Array(count);
  const ground = new Float64Array(count);
  const shaped = new Float64Array(count);
  const place = (at: number): Point2 => [(c0 + (at % WIDE)) * CELL, (r0 + Math.floor(at / WIDE)) * CELL];
  const REST = REACH + 80;

  for (let at = 0; at < count; at++) {
    const [x, z] = place(at);
    away[at] = rough(x, z);
    let y = (ground[at] = terrain.groundAt(x, z, away[at]));
    if (Number.isNaN(y)) y = ground[at] = 0;
    if (away[at]! <= REST) {
      const base = y;
      for (const part of Bridges.around(bridges.dams, x, z)) {
        const { d, y: top, half, x: px, z: pz } = beside(part, x, z);
        const slope = top - 0.1 - Math.max(0, d - half - 1.2) / 1.7;
        if (slope > y && !(away[at]! < 60 && beyondTour(path, x, z, px, pz))) y = slope;
      }
      if (y > base) {
        let free = Infinity;
        for (const part of Bridges.around(level, x, z)) {
          const { d, half } = beside(part, x, z);
          free = Math.min(free, d - half);
        }
        y = Math.min(y, base + Math.max(0, free - 2.5) * 0.9);
      }
      if (y > base && away[at]! < 60) {
        // Ein Damm darf die Tour nicht zuschütten.
        const near = path.nearest(x, z, 40, false);
        if (near.best >= 0 && !terrain.covered[near.best]) y = Math.max(base, Math.min(y, points[near.best]!.y + Math.max(0, near.away - 6) * 0.8));
      }
    }
    shaped[at] = y;
  }

  // Ufer
  /** Was hier 1 ist, rundet der Weichzeichner nicht ab. */
  const fixed = new Uint8Array(count);
  const shores = new Shores(terrain.waters, box);
  const moved = new Map<number, Point2>();
  /** Höhe, falls der Eckpunkt doch nicht ans Ufer rückt. */
  const unmoved = new Map<number, number>();
  if (shores.waters.length > 0) {
    for (let at = 0; at < count; at++) {
      if (away[at]! > REST) continue;
      const [x, z] = place(at);
      const shore = shores.near(x, z);
      const over = shores.over(x, z);
      if (shore && shore.away < CELL * 0.7) {
        // Eckpunkt genau auf das Ufer: Die Uferlinie bleibt glatt, obwohl das Gitter grob ist.
        moved.set(at, [round(shore.x), round(shore.z)]);
        const level = shore.water.levelAt(shore.x, shore.z);
        unmoved.set(at, over ? over.levelAt(x, z) - 0.12 : bank(shaped[at]!, level, shore.away));
        shaped[at] = clamp(shaped[at]!, level + 0.35, level + 1.1);
        fixed[at] = 1;
      } else if (over) {
        // Dicht am Ufer flach: Konnte kein Eckpunkt darauf rücken, zöge der Grund sonst auch das Land daneben unter den Spiegel.
        shaped[at] = over.levelAt(x, z) - (shore && shore.away < CELL * 1.5 ? 0.12 : 1.6);
        fixed[at] = 1;
      }
      else if (shore) [shaped[at], fixed[at]] = [bank(shaped[at]!, shore.water.levelAt(shore.x, shore.z), shore.away), 1];
    }
  }
  const spot = (at: number): Point2 => moved.get(at) ?? place(at);
  // Klappt ein Dreieck durch das Verschieben um, wäre es von oben unsichtbar: Dort bleibt der Eckpunkt, wo er war.
  for (let again = true; again; ) {
    again = false;
    for (const at of [...moved.keys()]) {
      for (const [dc, dr] of [[0, 0], [-1, 0], [0, -1], [-1, -1]] as const) {
        const [c, r] = [(at % WIDE) + dc, Math.floor(at / WIDE) + dr];
        if (!moved.has(at) || c < 0 || r < 0 || c >= WIDE - 1 || r >= WIDE - 1) continue;
        const a = r * WIDE + c;
        for (const face of [[a, a + WIDE, a + 1], [a + 1, a + WIDE, a + WIDE + 1]]) {
          if (!face.includes(at)) continue;
          const [p, q, s] = face.map(spot) as [Point2, Point2, Point2];
          if ((q[1] - p[1]) * (s[0] - p[0]) - (q[0] - p[0]) * (s[1] - p[1]) > 0.6) continue;
          moved.delete(at);
          shaped[at] = unmoved.get(at)!;
          again = true;
          break;
        }
      }
    }
  }

  // Widerlager: Wo eine Brücke endet, reicht fester Boden bis unter die Platte, auch wenn die Wasserfläche der Karte
  // weiter geht. Unter der Platte bleibt der Boden darunter. Was näher liegt, Zufahrt oder Brücke, entscheidet.
  const ends = abutments(bridges, path, box);
  for (let at = 0; at < count; at++) {
    if (away[at]! > REACH + 40) continue;
    const [x, z] = spot(at);
    const parts = ends.at(x, z);
    if (parts.length === 0) continue;
    const own = away[at]! < 60 ? path.nearest(x, z, 40, false) : { best: -1, away: 0 };
    /** Neben der Tour steigt auch ein Widerlager nur als Böschung an. */
    const most = own.best >= 0 && !terrain.covered[own.best] ? points[own.best]!.y + Math.max(0, own.away - 6) * 0.8 : Infinity;
    let land: ReturnType<typeof beside> | null = null;
    let over: ReturnType<typeof beside> | null = null;
    let cap = Infinity;
    for (const { part, bridge } of parts) {
      const hit = beside(part, x, z);
      if (bridge) {
        if (!over || hit.d < over.d) over = hit;
        if (hit.d < hit.half + CELL) cap = Math.min(cap, hit.y - 0.3);
      } else if (!land || hit.d - hit.half < land.d - land.half) land = hit;
    }
    const now = shaped[at]!;
    if (land && land.d < land.half + CELL * 1.5) fixed[at] = 1;
    if (cap < Infinity) fixed[at] = 1;
    // Dicht an der Zufahrt ist immer Land, auch wenn der Weg daneben laut Karte noch Brücke ist.
    if (land && (!over || land.d <= over.d + 0.3 || land.d <= land.half + 2.4)) {
      const beyond = land.d - land.half - 3;
      const top = land.y - 0.05;
      const wanted = beyond <= 0 ? top : clamp(now, top - beyond / 1.4, Math.max(top + beyond / 1.4, now - beyond));
      shaped[at] = wanted > now ? Math.max(now, Math.min(wanted, most)) : wanted;
    } else if (cap < now) shaped[at] = cap;
  }

  rounded(shaped, fixed);

  // Zuletzt gilt die Fahrbahn: Der Boden unter der Tour liegt genau auf ihrer Höhe und geht daneben fließend in das Gelände über.
  for (let at = 0; at < count; at++) {
    if (away[at]! > VERGE + 26) continue;
    const [x, z] = spot(at);
    const own = path.nearest(x, z, VERGE, false);
    if (own.best < 0 || terrain.covered[own.best] || path.nearest(x, z, VERGE, true).away < own.away) continue;
    const hold = 1 - smooth(5.2, VERGE, own.away);
    if (fixed[at] && own.away > 5.2) continue;
    shaped[at] = shaped[at]! + (path.heightNear(x, z, own.best) - 0.02 - shaped[at]!) * hold;
  }

  const heights = new Int32Array(HEIGHT_ROW * HEIGHT_ROW);
  for (let r = 0; r < HEIGHT_ROW; r++) for (let c = 0; c < HEIGHT_ROW; c++) heights[r * HEIGHT_ROW + c] = Math.round(shaped[(r + MARGIN - 1) * WIDE + c + MARGIN - 1]! * 100);
  const kept: Shape['moved'] = [];
  for (const [at, [x, z]] of moved) {
    const [c, r] = [(at % WIDE) - MARGIN, Math.floor(at / WIDE) - MARGIN];
    if (c >= 0 && r >= 0 && c <= BLOCK_CELLS && r <= BLOCK_CELLS) kept.push([r * (BLOCK_CELLS + 1) + c, x, z]);
  }
  return { heights, moved: kept.sort((a, b) => a[0] - b[0]), tiles: tilesOf(path, bx, bz) };
}

/** So weit reicht die Fahrbahn der Röhre vor das Portal, m: Dort fehlt der Boden, wo er steil zum Berg ansteigt. */
export const APRON = 5;

/** Dreiecke des Bodens, die vor einem Tunnelportal die Einfahrt versperrten (Block.cut). */
export function cutsIn({ bores }: Pick<Terrain, 'bores'>, { heights, moved }: Pick<Shape, 'heights' | 'moved'>, bx: number, bz: number): number[] {
  const cut = new Set<number>();
  const spots = new Map(moved.map(([at, x, z]) => [at, [x, z] as const]));
  for (const { sections } of bores) {
    for (const [[x, y, z], [ix, , iz]] of [[sections[0]!, sections[1]!], [sections.at(-1)!, sections.at(-2)!]] as const) {
      const size = Math.hypot(x! - ix!, z! - iz!) || 1;
      const [ox, oz] = [(x! - ix!) / size, (z! - iz!) / size];
      const [c0, r0] = [Math.floor(x! / CELL) - bx * BLOCK_CELLS, Math.floor(z! / CELL) - bz * BLOCK_CELLS];
      for (let r = Math.max(0, r0 - 4); r <= Math.min(BLOCK_CELLS - 1, r0 + 4); r++) {
        for (let c = Math.max(0, c0 - 4); c <= Math.min(BLOCK_CELLS - 1, c0 + 4); c++) {
          for (const [t, corners] of [[[0, 0], [0, 1], [1, 0]], [[1, 0], [0, 1], [1, 1]]].entries()) {
            const points = corners.map(([dc, dr]) => {
              const [column, row] = [c + dc!, r + dr!];
              const [px, pz] = spots.get(row * (BLOCK_CELLS + 1) + column) ?? [bx * BLOCK + column * CELL, bz * BLOCK + row * CELL];
              return { side: (px - x!) * -oz + (pz - z!) * ox, out: (px - x!) * ox + (pz - z!) * oz, y: heights[(row + 1) * HEIGHT_ROW + column + 1]! / 100 - y! };
            });
            const [least, most] = [(key: 'side' | 'out' | 'y') => Math.min(...points.map((point) => point[key])), (key: 'side' | 'out' | 'y') => Math.max(...points.map((point) => point[key]))];
            if (least('side') < BORE && most('side') > -BORE && least('out') < APRON && most('out') > -APRON && least('y') < VAULT + 0.3 && most('y') > 0.4) cut.add((r * BLOCK_CELLS + c) * 2 + t);
          }
        }
      }
    }
  }
  return [...cut].sort((a, b) => a - b);
}

/**
 * Fertiger Boden aller Blöcke. Gepackt braucht einer wenige KB statt 100; ausgepackt sind nur die, mit denen gerade
 * gearbeitet wird.
 */
export class Shapes {
  private readonly packed = new Map<number, { heights: ArrayBuffer; moved: Float64Array; tiles: number[] }>();
  private readonly ready = new Map<number, Int32Array>();

  constructor(private readonly most = 24) {}

  async put(bx: number, bz: number, { heights, moved, tiles }: Shape): Promise<void> {
    this.packed.set(cellKey(bx, bz), { heights: await packNumbers(heights), moved: Float64Array.from(moved.flat()), tiles });
  }

  /** Packt diese Blöcke aus, soweit es sie gibt; die ältesten anderen fallen dafür weg. */
  async open(blocks: Iterable<readonly [bx: number, bz: number]>): Promise<void> {
    const wanted = new Set([...blocks].map(([bx, bz]) => cellKey(bx, bz)).filter((key) => this.packed.has(key)));
    for (const key of wanted) {
      const heights = this.ready.get(key) ?? (await unpackNumbers(this.packed.get(key)!.heights));
      this.ready.delete(key);
      this.ready.set(key, heights);
    }
    for (const old of this.ready.keys()) {
      if (this.ready.size <= this.most) break;
      if (!wanted.has(old)) this.ready.delete(old);
    }
  }

  /** Nur nach open. */
  get(bx: number, bz: number): Shape {
    const { moved, tiles } = this.packed.get(cellKey(bx, bz))!;
    return { heights: this.ready.get(cellKey(bx, bz))!, moved: Array.from({ length: moved.length / 3 }, (_, i) => [moved[i * 3]!, moved[i * 3 + 1]!, moved[i * 3 + 2]!]), tiles };
  }

  /** NaN, wo es keinen Block gibt. */
  heightAt(x: number, z: number): number {
    const [bx, bz] = [Math.floor(x / BLOCK), Math.floor(z / BLOCK)];
    const key = cellKey(bx, bz);
    const heights = this.ready.get(key);
    if (heights) return heightIn(heights, bx, bz, x, z);
    if (this.packed.has(key)) throw new Error('Der Boden wurde nicht vorher ausgepackt');
    return NaN;
  }
}

/** Höhe des gezeichneten Bodens in einem Block, mit derselben Diagonale wie das Netz. */
export function heightIn(heights: Int32Array, bx: number, bz: number, x: number, z: number): number {
  const [u, v] = [x / CELL - bx * BLOCK_CELLS + 1, z / CELL - bz * BLOCK_CELLS + 1];
  const [c, r] = [clamp(Math.floor(u), 0, HEIGHT_ROW - 2), clamp(Math.floor(v), 0, HEIGHT_ROW - 2)];
  const [a, b, at] = [u - c, v - r, r * HEIGHT_ROW + c];
  const [h10, h01] = [heights[at + 1]!, heights[at + HEIGHT_ROW]!];
  if (a + b <= 1) return (heights[at]! + (h10 - heights[at]!) * a + (h01 - heights[at]!) * b) / 100;
  const h = heights[at + HEIGHT_ROW + 1]!;
  return (h + (h01 - h) * (1 - a) + (h10 - h) * (1 - b)) / 100;
}

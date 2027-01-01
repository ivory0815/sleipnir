import { ShapeUtils, Vector2 } from 'three';
import { BLOCK, type Block, type PathData, type Point2 } from '../../real/types';
import { HEIGHT_ROW, heightIn } from '../../real/shape';
import { City, type CityPart } from './city';
import { kerbs } from './lines';

/** Brücken, Bordsteine, Möbel, Wasser und Striche eines Blocks. Häuser, Bäume und Tafeln baut der Comic-Stil selbst. Alles zählt ab der Ecke des Blocks. */
export interface BlockScene {
  city: CityPart[];
  water: Float32Array<ArrayBuffer>;
  dashes: Float32Array<ArrayBuffer>;
}

/** Bodenhöhen in cm, mit einer Reihe Rand. */
export function heightsOf(block: Pick<Block, 'heights'>): Int32Array<ArrayBuffer> {
  const heights = new Int32Array(HEIGHT_ROW ** 2);
  let height = 0;
  for (const [at, by] of block.heights.entries()) heights[at] = height += by;
  return heights;
}

/** Ein Bit je Quadratmeter: Hier wächst Gras. */
export function greenOf(block: Pick<Block, 'green'>): Uint8Array<ArrayBuffer> {
  const green = new Uint8Array(BLOCK ** 2 / 8);
  let [at, on] = [0, false];
  for (const run of block.green) {
    if (on) for (let i = at; i < at + run; i++) green[i >> 3]! |= 1 << (i & 7);
    at += run;
    on = !on;
  }
  return green;
}

export function sceneOf(block: Block, path: Pick<PathData, 'xs' | 'zs' | 'bridge'>): BlockScene {
  const { bx, bz } = block;
  const heights = heightsOf(block);
  const city = new City((x, z) => heightIn(heights, bx, bz, x, z), bx, bz);
  const near: Point2[] = [];
  if (block.decks.length > 0) for (let i = 0; i < path.xs.length; i += 3) if (Math.abs(path.xs[i]! - (bx + 0.5) * BLOCK) < BLOCK && Math.abs(path.zs[i]! - (bz + 0.5) * BLOCK) < BLOCK) near.push([path.xs[i]!, path.zs[i]!]);
  const road = (x: number, z: number): boolean => near.some(([px, pz]) => (px - x) ** 2 + (pz - z) ** 2 < 25);
  city.setDecks(block.decks, block.fills);
  for (const deck of block.decks) city.deck(deck, road);
  for (const bore of block.bores ?? []) city.bore(bore);
  for (const item of block.furniture ?? []) city.furnish(item);
  const tour: Point2[] = [];
  const reach = BLOCK / 2 + 60;
  for (let i = 0; i < path.xs.length; i++) if (path.bridge[i] !== 2 && Math.abs(path.xs[i]! - (bx + 0.5) * BLOCK) < reach && Math.abs(path.zs[i]! - (bz + 0.5) * BLOCK) < reach) tour.push([path.xs[i]!, path.zs[i]!]);
  for (const { line, side } of kerbs(block.strokes, tour)) city.kerb(line, side);
  for (const { kind, high, line } of block.barriers) {
    if (kind === 'mauer') city.wall(line, high);
    else city.railing(line, high);
  }

  const water: number[] = [];
  for (const { level, rings, levels } of block.waters) {
    const heights = levels?.flat();
    const vectors = rings.map((ring) => ring.map(([x, z]) => new Vector2(x, z)));
    const all = vectors.flat();
    for (const face of ShapeUtils.triangulateShape(vectors[0]!, vectors.slice(1)) as number[][]) {
      const [a, b, c] = face.map((index) => all[index]!) as [Vector2, Vector2, Vector2];
      const up = (b.y - a.y) * (c.x - a.x) - (b.x - a.x) * (c.y - a.y) > 0;
      for (const index of up ? face : [face[0]!, face[2]!, face[1]!]) water.push(all[index]!.x, heights?.[index] ?? level, all[index]!.y);
    }
  }
  const dashes: number[] = [];
  for (const [x0, y0, z0, x1, y1, z1, wide = 0.14] of block.dashes) {
    const size = Math.hypot(x1 - x0, z1 - z0) || 1;
    const [nx, nz] = [(-(z1 - z0) / size) * (wide / 2), ((x1 - x0) / size) * (wide / 2)];
    const [a, b, c, d] = [[x0 - nx, y0 + 0.035, z0 - nz], [x0 + nx, y0 + 0.035, z0 + nz], [x1 + nx, y1 + 0.035, z1 + nz], [x1 - nx, y1 + 0.035, z1 - nz]] as const;
    dashes.push(...a, ...b, ...c, ...a, ...c, ...d);
  }
  /** Zählt ab der Ecke des Blocks, wie bei city. */
  const local = (values: readonly number[]): Float32Array<ArrayBuffer> => Float32Array.from(values, (value, index) => value - (index % 3 === 0 ? bx * BLOCK : index % 3 === 2 ? bz * BLOCK : 0));
  return { city: city.build(), water: local(water), dashes: local(dashes) };
}

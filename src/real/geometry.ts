import type { Point2 } from './types';

export const clamp = (value: number, least: number, most: number): number => Math.min(most, Math.max(least, value));
export const round = (value: number, by = 100): number => Math.round(value * by) / by;
export const smooth = (from: number, to: number, value: number): number => {
  const t = clamp((value - from) / (to - from), 0, 1);
  return t * t * (3 - 2 * t);
};
/** Fester Zufall 0..1 zu einem Ort. */
export function hash(x: number, z: number): number {
  let v = Math.imul(Math.round(x * 10), 374_761_393) + Math.imul(Math.round(z * 10), 668_265_263);
  v = Math.imul(v ^ (v >>> 13), 1_274_126_177);
  return ((v ^ (v >>> 16)) >>> 0) / 2 ** 32;
}
/** Eine Zahl je Rasterzelle, als Schlüssel für Map. */
export const cellKey = (column: number, row: number): number => (column + 1_048_576) * 2_097_152 + row + 1_048_576;

/** Glockenkurve, sigma in Schritten. loop: Hinter dem letzten Wert kommt wieder der erste. */
export function gauss(values: ArrayLike<number>, sigma: number, loop = false): Float64Array {
  const reach = Math.ceil(sigma * 3);
  const weights = Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-(((i - reach) / sigma) ** 2) / 2));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const count = values.length;
  return Float64Array.from({ length: count }, (_, at) => {
    let sum = 0;
    for (let i = -reach; i <= reach; i++) sum += values[loop ? (((at + i) % count) + count) % count : clamp(at + i, 0, count - 1)]! * weights[i + reach]!;
    return sum / total;
  });
}

export type Box = [x0: number, z0: number, x1: number, z1: number];
export function boxOf(points: readonly Point2[]): Box {
  const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, z] of points) {
    if (x < box[0]) box[0] = x;
    if (z < box[1]) box[1] = z;
    if (x > box[2]) box[2] = x;
    if (z > box[3]) box[3] = z;
  }
  return box;
}
export const touches = (a: Box, b: Box, by = 0): boolean => a[0] <= b[2] + by && a[2] >= b[0] - by && a[1] <= b[3] + by && a[3] >= b[1] - by;

export const closed = (points: readonly Point2[]): boolean => points.length > 3 && Math.hypot(points[0]![0] - points.at(-1)![0], points[0]![1] - points.at(-1)![1]) < 0.1;
/** Umriss ohne doppelten Schlusspunkt. */
export const ringOf = (points: Point2[]): Point2[] => (closed(points) ? points.slice(0, -1) : points);
/** Fläche mit Vorzeichen, m². */
export function area(ring: readonly Point2[]): number {
  let sum = 0;
  for (let i = 0; i < ring.length; i++) {
    const [[x, z], [u, v]] = [ring[i]!, ring[(i + 1) % ring.length]!];
    sum += x * v - u * z;
  }
  return sum / 2;
}
export const centre = (ring: readonly Point2[]): Point2 => [ring.reduce((sum, [x]) => sum + x, 0) / ring.length, ring.reduce((sum, [, z]) => sum + z, 0) / ring.length];

/** Liegt ein Ort in der Fläche? Löcher sind weitere Ringe. */
export function inside(rings: readonly (readonly Point2[])[], x: number, z: number): boolean {
  let odd = false;
  for (const ring of rings) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [a, b] = [ring[i]!, ring[j]!];
      if (a[1] > z !== b[1] > z && x < ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]) + a[0]) odd = !odd;
    }
  }
  return odd;
}

/** Schneidet einen Umriss auf ein Rechteck zu (Sutherland und Hodgman). Leer, wenn nichts übrig bleibt. */
export function clipRing(ring: Point2[], box: Box): Point2[] {
  const own = boxOf(ring);
  if (own[0] >= box[0] && own[1] >= box[1] && own[2] <= box[2] && own[3] <= box[3]) return ring;
  let points = ring;
  for (const [axis, limit, sign] of [[0, box[0], 1], [0, box[2], -1], [1, box[1], 1], [1, box[3], -1]] as const) {
    const next: Point2[] = [];
    for (let i = 0; i < points.length; i++) {
      const [a, b] = [points[i]!, points[(i + 1) % points.length]!];
      const [ina, inb] = [(a[axis] - limit) * sign >= 0, (b[axis] - limit) * sign >= 0];
      if (ina) next.push(a);
      if (ina === inb) continue;
      const t = (limit - a[axis]) / (b[axis] - a[axis]);
      next.push(axis === 0 ? [limit, a[1] + (b[1] - a[1]) * t] : [a[0] + (b[0] - a[0]) * t, limit]);
    }
    points = next;
    if (points.length < 3) return [];
  }
  return points;
}

/** Umriss samt Löchern auf ein Rechteck zugeschnitten; null = liegt ganz daneben. */
export function clipRings(rings: readonly Point2[][], box: Box): Point2[][] | null {
  const outer = clipRing(rings[0]!, box);
  if (outer.length < 3) return null;
  return [outer, ...rings.slice(1).map((ring) => clipRing(ring, box)).filter((ring) => ring.length > 2)];
}

/** Die Stücke einer Linie, deren Strecken das Rechteck berühren. */
export function cutLine<P extends readonly number[]>(line: readonly P[], box: Box, z: 1 | 2 = 1): P[][] {
  const parts: P[][] = [];
  let open: P[] | null = null;
  for (let i = 1; i < line.length; i++) {
    const [a, b] = [line[i - 1]!, line[i]!];
    const near = Math.min(a[0]!, b[0]!) <= box[2] && Math.max(a[0]!, b[0]!) >= box[0] && Math.min(a[z]!, b[z]!) <= box[3] && Math.max(a[z]!, b[z]!) >= box[1];
    if (!near) open = null;
    else if (open) open.push(b);
    else parts.push((open = [a, b]));
  }
  return parts;
}

/** Schneiden sich a-b und c-d? */
export function crossing(ax: number, az: number, bx: number, bz: number, cx: number, cz: number, dx: number, dz: number): boolean {
  const k = (bx - ax) * (dz - cz) - (bz - az) * (dx - cx);
  if (Math.abs(k) < 1e-9) return false;
  const t = ((cx - ax) * (dz - cz) - (cz - az) * (dx - cx)) / k;
  const u = ((cx - ax) * (bz - az) - (cz - az) * (bx - ax)) / k;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

/** Raster aus Zellen der Größe scale. Die Mitte der ersten Zelle liegt bei x, z. */
export class Raster {
  readonly cells: Uint8Array;
  constructor(readonly x: number, readonly z: number, readonly scale: number, readonly width: number, readonly height: number) {
    this.cells = new Uint8Array(width * height);
  }

  at(x: number, z: number): number {
    const [c, r] = [Math.round((x - this.x) / this.scale), Math.round((z - this.z) / this.scale)];
    return c < 0 || r < 0 || c >= this.width || r >= this.height ? 0 : this.cells[r * this.width + c]!;
  }

  get box(): Box {
    const { x, z, scale, width, height } = this;
    return [x - scale, z - scale, x + width * scale, z + height * scale];
  }

  /** Füllt eine Fläche mit Löchern. */
  fill(rings: readonly (readonly Point2[])[], value: number): void {
    const { cells, width, height, scale } = this;
    const edges: [Point2, Point2][] = [];
    let [low, high] = [Infinity, -Infinity];
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
        if (a[1] === b[1]) continue;
        edges.push([a, b]);
        low = Math.min(low, a[1], b[1]);
        high = Math.max(high, a[1], b[1]);
      }
    }
    for (let r = Math.max(0, Math.ceil((low - this.z) / scale)); r <= Math.min(height - 1, (high - this.z) / scale); r++) {
      const z = this.z + r * scale;
      const hits: number[] = [];
      for (const [a, b] of edges) if (a[1] > z !== b[1] > z) hits.push(a[0] + ((b[0] - a[0]) * (z - a[1])) / (b[1] - a[1]));
      hits.sort((p, q) => p - q);
      for (let i = 0; i + 1 < hits.length; i += 2) {
        const [from, to] = [Math.max(0, Math.ceil((hits[i]! - this.x) / scale)), Math.min(width - 1, Math.floor((hits[i + 1]! - this.x) / scale))];
        if (to >= from) cells.fill(value, r * width + from, r * width + to + 1);
      }
    }
  }

  /** Malt eine Linie mit der halben Breite half. */
  stroke(points: readonly Point2[], half: number, value: number): void {
    const { cells, width, height, scale } = this;
    for (let i = 1; i < points.length; i++) {
      const [a, b] = [points[i - 1]!, points[i]!];
      const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
      const size = dx * dx + dz * dz || 1;
      const [c0, c1] = [Math.max(0, Math.ceil((Math.min(a[0], b[0]) - half - this.x) / scale)), Math.min(width - 1, Math.floor((Math.max(a[0], b[0]) + half - this.x) / scale))];
      const [r0, r1] = [Math.max(0, Math.ceil((Math.min(a[1], b[1]) - half - this.z) / scale)), Math.min(height - 1, Math.floor((Math.max(a[1], b[1]) + half - this.z) / scale))];
      for (let r = r0; r <= r1; r++) {
        for (let c = c0; c <= c1; c++) {
          const [x, z] = [this.x + c * scale, this.z + r * scale];
          const t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / size, 0, 1);
          if ((a[0] + dx * t - x) ** 2 + (a[1] + dz * t - z) ** 2 < half * half) cells[r * width + c] = value;
        }
      }
    }
  }
}

/** Sammelt Dinge in Zellen, um nur Nahes zu prüfen. Was mehrere Zellen berührt, steht in jeder. */
export class Bins<T> {
  private readonly bins = new Map<number, T[]>();
  constructor(readonly size: number) {}

  put(box: Box, item: T): void {
    const { size } = this;
    for (let c = Math.floor(box[0] / size); c <= Math.floor(box[2] / size); c++) {
      for (let r = Math.floor(box[1] / size); r <= Math.floor(box[3] / size); r++) {
        const key = cellKey(c, r);
        const list = this.bins.get(key);
        if (list) list.push(item);
        else this.bins.set(key, [item]);
      }
    }
  }

  at(x: number, z: number): readonly T[] {
    return this.bins.get(cellKey(Math.floor(x / this.size), Math.floor(z / this.size))) ?? NONE;
  }

  /** Alles in Zellen, die das Rechteck berührt, jedes einmal. */
  within(box: Box): Set<T> {
    const { size } = this;
    const found = new Set<T>();
    for (let c = Math.floor(box[0] / size); c <= Math.floor(box[2] / size); c++) {
      for (let r = Math.floor(box[1] / size); r <= Math.floor(box[3] / size); r++) for (const item of this.bins.get(cellKey(c, r)) ?? NONE) found.add(item);
    }
    return found;
  }
}
const NONE: readonly never[] = [];

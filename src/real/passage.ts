import { area, boxOf, inside, type Box } from './geometry';
import type { PathIndex } from './path';
import type { House, Point2 } from './types';

/** So breit bleibt der Weg links und rechts der Linie frei, m: Fahrer, Lenker und etwas Luft. */
export const FREE = 1.1;
/** Und so hoch, m. */
export const HEADROOM = 2.6;
/** Ist das Haus höher als das über der Fahrbahn, bleibt es über der Durchfahrt stehen, m. */
const OVER = 3.4;
/** Kleinere Reste fallen weg, m². */
const SLIVER = 3;

/** Was von einem Haus bleibt, wenn die Tour hindurchführt. */
export interface Piece {
  ring: Point2[];
  holes: Point2[][];
  /** Unterkante, m; null = steht am Boden. */
  from: number | null;
}

/** Punkt mit Höhe und Nummer; nach der Linie der Tour. */
interface Hit { first: number; last: number }

/** Der Teil eines Umrisses auf einer Seite einer Geraden: Abstand nach rechts, von (x, z) aus gemessen, mindestens least mal side. */
function halfOf(ring: readonly Point2[], [x, z]: Point2, [rx, rz]: Point2, side: 1 | -1, least: number): Point2[] {
  const result: Point2[] = [];
  const away = ([px, pz]: Point2): number => ((px - x) * rx + (pz - z) * rz) * side - least;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
    const [u, v] = [away(a), away(b)];
    if (u >= 0) result.push(a);
    if (u >= 0 !== v >= 0) result.push([a[0] + ((b[0] - a[0]) * u) / (u - v), a[1] + ((b[1] - a[1]) * u) / (u - v)]);
  }
  return result;
}

const split = ({ ring, holes }: Pick<Piece, 'ring' | 'holes'>, clip: (ring: readonly Point2[]) => Point2[]): Pick<Piece, 'ring' | 'holes'> | null => {
  const outer = clip(ring);
  if (outer.length < 3 || Math.abs(area(outer)) < SLIVER) return null;
  return { ring: outer, holes: holes.map(clip).filter((hole) => hole.length > 2 && Math.abs(area(hole)) > 0.5) };
};

/** Abstand eines Orts zum Umriss, 0 = darin. */
export function awayFrom(rings: readonly (readonly Point2[])[], x: number, z: number): number {
  if (inside(rings, x, z)) return 0;
  let least = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
      const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
      const t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1)));
      least = Math.min(least, Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z));
    }
  }
  return least;
}

/** Punkte der Tour, die dem Umriss näher kommen als by, ohne Tunnel. */
export function passing(path: PathIndex, covered: Uint8Array, ring: readonly Point2[], by: number): number[] {
  const box = boxOf(ring);
  const wide: Box = [box[0] - by, box[1] - by, box[2] + by, box[3] + by];
  const found: number[] = [];
  for (let c = Math.floor(wide[0] / 40); c <= Math.floor(wide[2] / 40); c++) {
    for (let r = Math.floor(wide[1] / 40); r <= Math.floor(wide[3] / 40); r++) {
      for (const i of path.bin(c, r)) {
        const { x, z } = path.points[i]!;
        if (!covered[i] && x > wide[0] && x < wide[2] && z > wide[1] && z < wide[3] && awayFrom([ring], x, z) < by) found.push(i);
      }
    }
  }
  return found.sort((a, b) => a - b);
}

/**
 * Schneidet die Tour aus einem Haus: Übrig bleiben die Teile links und rechts der Durchfahrt und, wo das Haus hoch genug ist,
 * das Stück darüber. So steht nie eine Wand im Weg, gleich ob die Karte einen Durchgang meint oder ungenau ist.
 * bottom, top = Unter- und Oberkante des Hauses. null = die Tour kommt nicht hindurch, alles bleibt, wie es ist.
 */
export function opened(path: PathIndex, covered: Uint8Array, ring: readonly Point2[], holes: readonly Point2[][], bottom: number, top: number): Piece[] | null {
  const { points } = path;
  const reach = FREE + 0.15;
  const blocked = (piece: Pick<Piece, 'ring' | 'holes'>): Hit | null => {
    const hits = passing(path, covered, piece.ring, reach).filter((i) => points[i]!.y + HEADROOM > bottom && points[i]!.y + 0.3 < top && awayFrom([piece.ring, ...piece.holes], points[i]!.x, points[i]!.z) < reach);
    if (hits.length === 0) return null;
    // Ein zusammenhängendes Stück der Tour, höchstens 12 m: In Kurven schneidet erst der nächste Durchgang weiter.
    let last = 0;
    while (last + 1 < hits.length && hits[last + 1]! - hits[last]! <= 2 && hits[last + 1]! - hits[0]! <= 6) last++;
    return { first: hits[0]!, last: hits[last]! };
  };
  if (!blocked({ ring: [...ring], holes: [...holes] })) return null;
  const done: Piece[] = [];
  const queue: { piece: Pick<Piece, 'ring' | 'holes'>; tries: number }[] = [{ piece: { ring: [...ring], holes: [...holes] }, tries: 0 }];
  for (let next = queue.pop(); next; next = queue.pop()) {
    const { piece, tries } = next;
    const hit = blocked(piece);
    if (!hit) {
      done.push({ ...piece, from: null });
      continue;
    }
    // Mehrmals zerschnitten und immer noch im Weg: Dann bleibt dieser Rest weg.
    if (tries > 7) continue;
    const [a, b] = [points[Math.max(0, hit.first - 1)]!, points[Math.min(points.length - 1, hit.last + 1)]!];
    const size = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const right: Point2 = [-(b.z - a.z) / size, (b.x - a.x) / size];
    const at: Point2 = [(a.x + b.x) / 2, (a.z + b.z) / 2];
    // So weit weicht die Tour dazwischen von der Geraden ab.
    let [low, high] = [0, 0];
    for (let i = hit.first; i <= hit.last; i++) {
      const off = (points[i]!.x - at[0]) * right[0] + (points[i]!.z - at[1]) * right[1];
      [low, high] = [Math.min(low, off), Math.max(high, off)];
    }
    const [left, other] = [reach + 0.05 - low, reach + 0.05 + high];
    for (const [side, by] of [[-1, left], [1, other]] as const) {
      const part = split(piece, (list) => halfOf(list, at, right, side, by));
      if (part) queue.push({ piece: part, tries: tries + 1 });
    }
    let most = -Infinity;
    for (let i = hit.first; i <= hit.last; i++) most = Math.max(most, points[i]!.y);
    if (top < most + HEADROOM + OVER) continue;
    const above = split(piece, (list) => halfOf(halfOf(list, at, right, 1, -left), at, right, -1, -other));
    if (above) done.push({ ...above, from: Math.max(bottom, most + HEADROOM + 0.8) });
  }
  return done;
}

/** Ein Dach ohne Wände über der Tour liegt so hoch, dass man darunter hindurchfährt, und hat dort keine Stützen. */
export function raisedRoof(house: House, path: PathIndex, covered: Uint8Array): House {
  const near = passing(path, covered, house.ring, FREE + 0.3).filter((i) => path.points[i]!.y < house.top);
  if (near.length === 0) return house;
  const most = near.reduce((height, i) => Math.max(height, path.points[i]!.y), -Infinity);
  const bare = house.ring.flatMap(([x, z], at) => (path.nearest(x, z, FREE + 0.3).best >= 0 ? [at] : []));
  return { ...house, top: Math.round(Math.max(house.top, most + HEADROOM + 0.5) * 100) / 100, ...(bare.length > 0 && { bare }) };
}

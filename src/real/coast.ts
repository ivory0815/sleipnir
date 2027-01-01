import { area, clamp, inside, type Box } from './geometry';
import type { Point2, Thing } from './types';

/**
 * Meer. OpenStreetMap kennt dafür keine Flächen, nur die Küstenlinie: In ihrer Richtung liegt links Land und rechts
 * Wasser. Daraus entstehen Flächen, zugeschnitten auf die Quadrate der Karte.
 */

/** Anfrage nach der Küste in mehreren Rechtecken zugleich, je (Süd, West, Nord, Ost). */
export const coastQuery = (boxes: readonly { south: number; west: number; north: number; east: number }[]): string =>
  `[out:json][timeout:55][maxsize:268435456];\n(${boxes.map(({ south, west, north, east }) => `way["natural"="coastline"](${[south, west, north, east].map((value) => value.toFixed(5)).join(',')});`).join('\n')});\nout tags geom qt;`;

const same = (a: Point2, b: Point2): boolean => a[0] === b[0] && a[1] === b[1];
const name = ([x, z]: Point2): string => `${x} ${z}`;

/** Hängt die Stücke aneinander, ohne ihre Richtung zu ändern. */
export function joinCoast(lines: readonly Point2[][]): Point2[][] {
  const starts = new Map(lines.map((line) => [name(line[0]!), line]));
  const ends = new Set(lines.map((line) => name(line.at(-1)!)));
  const used = new Set<Point2[]>();
  const result: Point2[][] = [];
  // Erst alles, was einen Anfang hat, dann die Ringe
  for (const first of [...lines.filter((line) => !ends.has(name(line[0]!))), ...lines]) {
    if (used.has(first)) continue;
    used.add(first);
    const line = [...first];
    for (let next = starts.get(name(line.at(-1)!)); next && !used.has(next); next = starts.get(name(line.at(-1)!))) {
      used.add(next);
      for (const point of next.slice(1)) line.push(point);
    }
    result.push(line);
  }
  return result;
}

/** Der Teil der Strecke a-b im Rechteck, als Anteile 0..1; null = keiner. */
function within(a: Point2, b: Point2, box: Box): [from: number, to: number] | null {
  let [from, to] = [0, 1];
  for (const axis of [0, 1] as const) {
    const by = b[axis] - a[axis];
    const [low, high] = [box[axis]! - a[axis], box[axis + 2]! - a[axis]];
    if (by === 0) {
      if (low > 0 || high < 0) return null;
      continue;
    }
    from = Math.max(from, Math.min(low / by, high / by));
    to = Math.min(to, Math.max(low / by, high / by));
  }
  return from < to ? [from, to] : null;
}

/** Stücke der Linien im Rechteck. Was darin anfängt oder aufhört, ohne ein Ring zu sein, fehlt in den Daten und zählt nicht. */
function cut(lines: readonly Point2[][], box: Box): { open: Point2[][]; rings: Point2[][] } {
  const [open, rings]: [Point2[][], Point2[][]] = [[], []];
  const on = ([x, z]: Point2): boolean => x === box[0] || x === box[2] || z === box[1] || z === box[3];
  /** Genau auf den Rand, trotz Rundung beim Teilen. */
  const snap = ([x, z]: Point2): Point2 => {
    const [px, pz] = [clamp(x, box[0], box[2]), clamp(z, box[1], box[3])];
    const near = (value: number, edges: readonly number[]): number => edges.find((edge) => Math.abs(value - edge) < 1e-6) ?? value;
    return [near(px, [box[0], box[2]]), near(pz, [box[1], box[3]])];
  };
  for (const line of lines) {
    const parts: Point2[][] = [];
    let last: Point2[] | null = null;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      const hit = within(a, b, box);
      if (!hit) {
        last = null;
        continue;
      }
      const at = (t: number): Point2 => (t === 0 ? a : t === 1 ? b : snap([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]));
      if (!last || hit[0] > 0) parts.push((last = [at(hit[0])]));
      last.push(at(hit[1]));
      if (hit[1] < 1) last = null;
    }
    const closed = same(line[0]!, line.at(-1)!);
    if (closed && parts.length === 1 && same(parts[0]![0]!, parts[0]!.at(-1)!)) {
      rings.push(parts[0]!.slice(0, -1));
      continue;
    }
    // Ein Ring, der mitten im Rechteck beginnt: Ende und Anfang gehören zusammen.
    if (closed && parts.length > 1 && same(parts[0]![0]!, parts.at(-1)!.at(-1)!)) {
      const end = parts.pop()!;
      parts[0] = [...end, ...parts[0]!.slice(1)];
    }
    for (const part of parts) if (part.length > 1 && on(part[0]!) && on(part.at(-1)!)) open.push(part);
  }
  return { open, rings };
}

export interface Sea {
  line: Point2[];
  holes: Point2[][];
}

/** Meeresflächen im Rechteck; null = keine Küste darin, es ist ganz Land oder ganz Wasser. lines aus joinCoast. */
export function seaIn(lines: readonly Point2[][], box: Box): Sea[] | null {
  const { open, rings } = cut(lines, box);
  if (open.length === 0 && rings.length === 0) return null;
  const [x0, z0, x1, z1] = box;
  const [wide, tall] = [x1 - x0, z1 - z0];
  const around = (wide + tall) * 2;
  /** Weg am Rand, auf der Karte im Uhrzeigersinn ab der Nordwestecke. */
  const place = ([x, z]: Point2): number => (z === z0 ? x - x0 : x === x1 ? wide + z - z0 : z === z1 ? wide + tall + x1 - x : (wide * 2 + tall + z1 - z) % around);
  const corners: readonly (readonly [number, Point2])[] = [[0, [x0, z0]], [wide, [x1, z0]], [wide + tall, [x1, z1]], [wide * 2 + tall, [x0, z1]]];
  const ahead = (from: number, to: number): number => (((to - from) % around) + around) % around;

  const seas: Sea[] = [];
  const free = new Set(open);
  for (const first of open) {
    if (!free.has(first)) continue;
    const ring: Point2[] = [];
    let piece = first;
    do {
      free.delete(piece);
      ring.push(...piece);
      // Das Wasser liegt rechts: am Rand im Uhrzeigersinn weiter bis zur nächsten Stelle, an der die Küste hereinkommt
      const here = place(piece.at(-1)!);
      const next = [first, ...free].reduce((p, q) => (ahead(here, place(q[0]!)) < ahead(here, place(p[0]!)) ? q : p));
      const far = ahead(here, place(next[0]!));
      ring.push(...corners.map(([at, corner]) => ({ by: ahead(here, at), corner })).filter(({ by }) => by > 0 && by < far).sort((a, b) => a.by - b.by).map(({ corner }) => corner));
      piece = next;
    } while (piece !== first);
    seas.push({ line: ring, holes: [] });
  }
  // z zeigt nach Süden: Positive Fläche heißt auf der Karte im Uhrzeigersinn, also Wasser innen.
  const islands = rings.filter((ring) => area(ring) < 0);
  for (const ring of rings) if (area(ring) > 0) seas.push({ line: ring, holes: [] });
  if (seas.length === 0 && islands.length > 0) seas.push({ line: corners.map(([, corner]) => corner), holes: [] });
  for (const island of islands) seas.find(({ line }) => inside([line], ...island[0]!))?.holes.push(island);
  return seas;
}

/** Meer in allen Quadraten der Kantenlänge side. Quadrate ohne Küste sind Wasser, wenn das Meer eines Nachbarn an der ganzen gemeinsamen Kante liegt. */
export function seaOf(coast: readonly Point2[][], squares: readonly (readonly [cx: number, cz: number])[], side: number): Thing[] {
  const lines = joinCoast(coast);
  const boxOf = (cx: number, cz: number): Box => [cx * side, cz * side, (cx + 1) * side, (cz + 1) * side];
  const known = new Map(squares.map(([cx, cz]) => [`${cx}/${cz}`, { cx, cz, seas: seaIn(lines, boxOf(cx, cz)) }]));
  const queue = [...known.values()].filter(({ seas }) => seas !== null);
  for (let at = 0; at < queue.length; at++) {
    const { cx, cz, seas } = queue[at]!;
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const other = known.get(`${cx + dx}/${cz + dz}`);
      if (!other || other.seas !== null) continue;
      const wet = [0.02, 0.25, 0.5, 0.75, 0.98].every((t) => {
        const [x, z] = [(cx + (dx === 0 ? t : dx > 0 ? 1 : 0)) * side - dx, (cz + (dz === 0 ? t : dz > 0 ? 1 : 0)) * side - dz];
        return seas!.some(({ line, holes }) => inside([line, ...holes], x, z));
      });
      const [x0, z0, x1, z1] = boxOf(other.cx, other.cz);
      if (!wet) continue;
      other.seas = [{ line: [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], holes: [] }];
      queue.push(other);
    }
  }
  return [...known].flatMap(([key, { seas }]) => (seas ?? []).map(({ line, holes }, at): Thing => ({ id: `meer/${key}/${at}`, tags: { natural: 'water', meer: 'ja' }, line: [...line, line[0]!], holes })));
}

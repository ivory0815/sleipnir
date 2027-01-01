import { Bins, boxOf } from '../../real/geometry';
import type { Point2, Stroke } from '../../real/types';

/** So weit vor und hinter einem Knick beginnt die gemalte Kurve höchstens, m. */
export const CURVE = 6;

/** Straßen bestehen in der Karte aus vielen Stücken. Wo genau zwei gleich breite zusammenstoßen, wird daraus eine Linie, die auch dort eine Kurve macht. */
export function chained(strokes: readonly Stroke[]): { line: readonly Point2[]; width: number }[] {
  const nameOf = ([x, z]: Point2, width: number): string => `${x} ${z} ${width}`;
  const ends = new Map<string, number[]>();
  for (const [at, { line, width }] of strokes.entries()) {
    for (const end of [line[0]!, line.at(-1)!]) {
      const list = ends.get(nameOf(end, width));
      if (list) list.push(at);
      else ends.set(nameOf(end, width), [at]);
    }
  }
  const used = new Set<number>();
  const result: { line: readonly Point2[]; width: number }[] = [];
  for (const [first, { line: own, width }] of strokes.entries()) {
    if (used.has(first)) continue;
    used.add(first);
    let line: readonly Point2[] = own;
    // Erst am Ende weiter, dann umgedreht am Anfang
    for (let side = 0; side < 2; side++) {
      for (;;) {
        const meeting = ends.get(nameOf(line.at(-1)!, width))!;
        const next = meeting.length === 2 ? meeting.find((at) => !used.has(at)) : undefined;
        if (next === undefined) break;
        used.add(next);
        const other = strokes[next]!.line;
        const [x, z] = line.at(-1)!;
        line = [...line, ...(other[0]![0] === x && other[0]![1] === z ? other : [...other].reverse()).slice(1)];
      }
      line = [...line].reverse();
    }
    result.push({ line, width });
  }
  return result;
}

/** Dieselbe Kurve wie die gemalte (PaintedGround.collect), als Punkte. */
export function rounded(line: readonly Point2[]): Point2[] {
  const result: Point2[] = [line[0]!];
  for (let i = 1; i < line.length - 1; i++) {
    const [[ax, az], [x, z], [bx, bz]] = [line[i - 1]!, line[i]!, line[i + 1]!];
    const [before, after] = [Math.hypot(x - ax, z - az), Math.hypot(bx - x, bz - z)];
    const [s, t] = [Math.min(CURVE, before / 2) / (before || 1), Math.min(CURVE, after / 2) / (after || 1)];
    const [px, pz, qx, qz] = [x + (ax - x) * s, z + (az - z) * s, x + (bx - x) * t, z + (bz - z) * t];
    const bend = Math.abs((x - ax) * (bz - z) - (z - az) * (bx - x)) / (before * after || 1);
    const steps = bend < 0.05 ? 1 : bend < 0.4 ? 2 : 4;
    result.push([px, pz]);
    for (let k = 1; k <= steps; k++) {
      const u = k / steps;
      result.push([px * (1 - u) ** 2 + x * 2 * u * (1 - u) + qx * u * u, pz * (1 - u) ** 2 + z * 2 * u * (1 - u) + qz * u * u]);
    }
  }
  result.push(line.at(-1)!);
  return result;
}

/** Bordsteine stehen nur nah an der Tour, m. Weiter weg genügt der gemalte Rand. */
const KERBED = 45;
/** Wo die Tour ihn überquert, ist der Bordstein abgesenkt, m. */
const LOWERED = 0.7;
const PIECE = 1.5;

const away = (x: number, z: number, [ax, az]: Point2, [bx, bz]: Point2): number => {
  const [dx, dz] = [bx - ax, bz - az];
  const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
  return Math.hypot(ax + dx * t - x, az + dz * t - z);
};

/** Bordsteinkanten eines Blocks: Linien am Rand der Straßen mit Gehweg, unterbrochen an Einmündungen. side = 1: Fahrbahn links der Linie. */
export function kerbs(strokes: readonly Stroke[], tour: readonly Point2[]): { line: Point2[]; side: 1 | -1 }[] {
  const near = new Bins<readonly [Point2, Point2]>(KERBED);
  // Wo Stücke fehlen (Tunnel, Nachbarblock), liegen zwei Punkte weiter auseinander als sonst.
  for (let i = 1; i < tour.length; i++) if (Math.hypot(tour[i]![0] - tour[i - 1]![0], tour[i]![1] - tour[i - 1]![1]) < 5) near.put(boxOf([tour[i - 1]!, tour[i]!]), [tour[i - 1]!, tour[i]!]);
  const close = (x: number, z: number, most: number): boolean => {
    for (const [a, b] of near.within([x - most, z - most, x + most, z + most])) if (away(x, z, a, b) < most) return true;
    return false;
  };
  const roads = strokes.filter(({ kind, walk }) => walk && (kind === 'asphalt' || kind === 'pflaster'));
  if (roads.length === 0 || tour.length === 0) return [];
  const chains = chained(roads).map(({ line, width }) => ({ line: rounded(line), width }));
  /** Alles, was den Bordstein unterbricht. own = Nummer der eigenen Kette. */
  const crossing = new Bins<{ a: Point2; b: Point2; half: number; own: number }>(20);
  const block = (line: readonly Point2[], half: number, own: number): void => {
    for (let i = 1; i < line.length; i++) {
      const [x0, z0, x1, z1] = boxOf([line[i - 1]!, line[i]!]);
      crossing.put([x0 - half, z0 - half, x1 + half, z1 + half], { a: line[i - 1]!, b: line[i]!, half, own });
    }
  };
  chains.forEach(({ line, width }, own) => block(line, width / 2 - 0.02, own));
  for (const { kind, walk, width, line } of strokes) if (!walk && ['asphalt', 'pflaster', 'kiesweg', 'radweg', 'gleis'].includes(kind)) block(line, width / 2 + 0.2, -1);

  const result: { line: Point2[]; side: 1 | -1 }[] = [];
  for (const [own, { line, width }] of chains.entries()) {
    for (const side of [1, -1] as const) {
      let open: Point2[] | null = null;
      const off = (width / 2) * side;
      const edge = line.map((point, i): Point2 => {
        const [a, b] = [line[Math.max(0, i - 1)]!, line[Math.min(line.length - 1, i + 1)]!];
        const size = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
        return [point[0] - ((b[1] - a[1]) / size) * off, point[1] + ((b[0] - a[0]) / size) * off];
      });
      for (let i = 1; i < edge.length; i++) {
        const [a, b] = [edge[i - 1]!, edge[i]!];
        const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / PIECE));
        const at = (k: number): Point2 => [a[0] + ((b[0] - a[0]) * k) / count, a[1] + ((b[1] - a[1]) * k) / count];
        for (let k = 0; k < count; k++) {
          const [p, q] = [at(k), at(k + 1)];
          const [x, z] = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
          const free = close(x, z, KERBED) && [p, [x, z] as const, q].every(([u, v]) => !close(u, v, LOWERED) && !crossing.at(u, v).some((other) => other.own !== own && away(u, v, other.a, other.b) < other.half));
          if (!free) open = null;
          else if (!open) result.push({ line: (open = [p, q]), side });
          else {
            // Gerades Stück: verlängern statt anstückeln
            const [from, last] = [open.at(-2)!, open.at(-1)!];
            const long = Math.hypot(q[0] - from[0], q[1] - from[1]);
            if (long < 12 && away(last[0], last[1], from, q) < 0.02) open[open.length - 1] = q;
            else open.push(q);
          }
        }
      }
    }
  }
  return result;
}

import { Bins, boxOf, gauss, inside, ringOf } from './geometry';
import { yes } from './osm';
import type { Point2, Tags, Thing } from './types';

/** So viel Platz soll neben der Linie der Tour bis zur nächsten Wand oder Mauer bleiben, m. Wo beide Seiten eng sind, gilt die Mitte. */
const WANTED = 1.6;
/** Weiter rückt die Linie nie zur Seite, m. */
const MOST = 3.5;
/** Tiefer im Haus als so weit ist es ein Durchgang, keine verrutschte Linie, m. */
const DEEP = 2.5;

/**
 * Liegt ein Bauteil eine Ebene höher oder auf einer Brücke? Dann steht es nicht auf dem Boden: Geländer und Stützmauern von
 * Brücken sperrten sonst den Weg darunter.
 */
export const isRaised = (tags: Tags): boolean => Number(tags['layer']) > 0 || yes(tags['bridge']);

const isWall = ({ tags, line }: Thing): boolean => line.length > 1 && ['wall', 'fence', 'retaining_wall', 'guard_rail'].includes(tags['barrier'] ?? '') && !isRaised(tags);
const isSolid = ({ tags, line }: Thing): boolean =>
  line.length > 3 && tags['building'] !== undefined && !['no', 'roof', 'carport', 'bridge', 'balcony', 'demolished', 'collapsed', 'razed', 'ruins'].includes(tags['building']) && tags['location'] !== 'underground' && !(Number(tags['layer']) < 0) && !isRaised(tags) && !tags['min_height'] && !tags['building:min_level'];

/** Woran die Linie der Tour nicht entlangschrammen soll. */
export const isObstacle = (thing: Thing): boolean => isWall(thing) || isSolid(thing);

type Spot = { x: number; z: number; tags: Tags };

/**
 * Rückt die Linie von Hauswänden und Mauern ab. Die Karte kennt nur die Mitte einer Straße und selten ihre Breite: Der Platz
 * rechts der Mitte ist geschätzt und reichte sonst in engen Straßen bis in die Häuser. samples = alle 1 m ein Punkt.
 */
export function keepClear<S extends Spot>(samples: readonly S[], things: readonly Thing[], loop: boolean): S[] {
  const walls = new Bins<readonly [Point2, Point2]>(8);
  const houses = new Bins<Point2[][]>(16);
  for (const { line, holes = [], tags } of things) {
    const solid = tags['building'] !== undefined;
    for (const part of [line, ...holes]) for (let i = 1; i < part.length; i++) walls.put(boxOf([part[i - 1]!, part[i]!]), [part[i - 1]!, part[i]!]);
    if (solid) houses.put(boxOf(line), [line, ...holes].map(ringOf));
  }
  const count = samples.length;
  const spots = samples.map((sample) => ({ ...sample }));
  const moved = new Float64Array(count);
  const at = (i: number): S => spots[loop ? (i + count) % count : Math.max(0, Math.min(count - 1, i))]!;
  /** So weit muss der Punkt nach rechts, m. */
  const push = (i: number): number => {
    const { x, z, tags } = spots[i]!;
    // Unter und auf Brücken und in Tunneln steht das Haus auf einer anderen Höhe.
    if (yes(tags['bridge']) || yes(tags['tunnel'])) return 0;
    const near = walls.within([x - DEEP, z - DEEP, x + DEEP, z + DEEP]);
    if (near.size === 0) return 0;
    const [a, b] = [at(i - 2), at(i + 2)];
    const size = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    const [rx, rz] = [-(b.z - a.z) / size, (b.x - a.x) / size];
    let [left, right] = [Infinity, Infinity];
    for (const [p, q] of near) {
      const [dx, dz] = [q[0] - p[0], q[1] - p[1]];
      const t = Math.max(0, Math.min(1, ((x - p[0]) * dx + (z - p[1]) * dz) / (dx * dx + dz * dz || 1)));
      const [ox, oz] = [p[0] + dx * t - x, p[1] + dz * t - z];
      const away = Math.hypot(ox, oz);
      const side = ox * rx + oz * rz;
      // Was quer im Weg steht, ist ein Tor: Ausweichen hilft dort nicht.
      if (away > DEEP || Math.abs(side) < away * 0.6) continue;
      if (side > 0) right = Math.min(right, away);
      else left = Math.min(left, away);
    }
    if (houses.at(x, z).some((rings) => inside(rings, x, z))) {
      if (Math.min(left, right) > DEEP) return 0;
      return left < right ? -left - WANTED : right + WANTED;
    }
    if (left < WANTED && right < WANTED) return (right - left) / 2;
    if (right < WANTED) return -Math.min(WANTED - right, Math.max(0, (left - right) / 2));
    return left < WANTED ? Math.min(WANTED - left, Math.max(0, (right - left) / 2)) : 0;
  };
  for (let pass = 0; pass < 10; pass++) {
    const wanted = spots.map((_, i) => push(i));
    if (wanted.every((by) => Math.abs(by) < 0.05)) break;
    // Weich hinein und hinaus. Die Nachbarn halten dagegen, dafür mehrere Durchgänge.
    const soft = gauss(wanted, 3, loop);
    const steps = spots.map((_, i) => {
      const [a, b] = [at(i - 2), at(i + 2)];
      const size = Math.hypot(b.x - a.x, b.z - a.z) || 1;
      const by = Math.max(-MOST, Math.min(MOST, moved[i]! + soft[i]!)) - moved[i]!;
      moved[i]! += by;
      return [(-(b.z - a.z) / size) * by, ((b.x - a.x) / size) * by] as const;
    });
    for (const [i, [dx, dz]] of steps.entries()) {
      spots[i]!.x += dx;
      spots[i]!.z += dz;
    }
  }
  return spots;
}

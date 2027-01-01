import { Bins, boxOf, cellKey, clamp, type Box } from './geometry';
import type { PathIndex } from './path';
import type { Point2 } from './types';

/** Wasserfläche mit ihrem Spiegel. */
export interface Water {
  rings: Point2[][];
  box: Box;
  /** Höhe des Spiegels an einem Ort. Ein Fluss fällt mit dem Gelände, ein See liegt überall gleich hoch. */
  levelAt(x: number, z: number): number;
  /** Meer: überall gleich hoch. Seine Flächen stoßen an den Quadraten der Karte aneinander, dort ist kein Ufer. */
  sea: boolean;
}

/** Gemessene Höhe des Spiegels an einer Stelle, weight = wie viel Wasser dort gemessen wurde. */
export interface Gauge {
  x: number;
  z: number;
  level: number;
  weight: number;
}

/** So hoch über dem Wasser fährt die Tour mindestens, m: am Ufer, und auf einer Brücke darüber. */
export const FREEBOARD = 0.9;
const [BELOW_BRIDGE, LEAST] = [2.4, 0.6] as const;
/** Näher am Wasser als so weit darf die Tour nicht tiefer liegen als sein Spiegel, m. */
const BESIDE = 150;
/** Verbundene Gewässer bis zu dieser Ausdehnung liegen ganz eben, m. */
const LAKE = 1200;
/** Knoten des Spiegels, m. Dazwischen wird gemittelt. */
const NODE = 64;
/** So weit gleicht sich ein Fluss an den Messstellen aus, m. */
const SPREAD = 500;
/** Steiler steigt der Spiegel neben einer tief liegenden Tour nicht wieder an. */
const SLOPE = 0.01;

/**
 * Wasserspiegel zusammenhängender Gewässer. Die Höhendaten taugen über Wasser wenig, und die Höhen der Tour schwanken: Eine
 * Höhe für einen ganzen Fluss lag streckenweise Meter über dem Boden. Deshalb folgt der Spiegel den Messstellen
 * ringsum und bleibt überall unter der Tour, die daneben oder darüber fährt.
 */
export class Level {
  private readonly nodes = new Map<number, number>();
  private readonly limits = new Bins<{ x: number; z: number; most: number }>(256);
  private readonly even: number | null;

  constructor(private readonly gauges: readonly Gauge[], waters: readonly { rings: readonly Point2[][]; box: Box }[], path: PathIndex, covered: Uint8Array, sea = false) {
    let lowest = Infinity;
    const limit = (i: number, by: number): void => {
      const { x, y, z } = path.points[i]!;
      lowest = Math.min(lowest, y - by);
      this.limits.put([x, z, x, z], { x, z, most: y - by });
    };
    const edges = new Bins<true>(16);
    const box: Box = [Infinity, Infinity, -Infinity, -Infinity];
    for (const { rings, box: own } of waters) {
      for (const ring of rings) {
        ring.forEach((a, i) => {
          const b = ring[(i + 1) % ring.length]!;
          const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 16));
          for (let k = 0; k < count; k++) {
            const at = (t: number): Point2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            edges.put(boxOf([at(k / count), at((k + 1) / count)]), true);
          }
        });
      }
      [box[0], box[1], box[2], box[3]] = [Math.min(box[0], own[0]), Math.min(box[1], own[1]), Math.max(box[2], own[2]), Math.max(box[3], own[3])];
      // Über dem Wasser: Brücke, Fähre oder Furt
      for (const i of path.through(rings, covered, true)) limit(i, path.points[i]!.bridge ? BELOW_BRIDGE : LEAST);
    }
    for (let i = 0; i < path.points.length; i += 2) {
      const { x, z, bridge } = path.points[i]!;
      if (covered[i] || bridge || x < box[0] - BESIDE || x > box[2] + BESIDE || z < box[1] - BESIDE || z > box[3] + BESIDE) continue;
      if (edges.within([x - BESIDE, z - BESIDE, x + BESIDE, z + BESIDE]).size > 0) limit(i, FREEBOARD);
    }
    if (sea || Math.max(box[2] - box[0], box[3] - box[1]) <= LAKE) {
      const [sum, weight] = gauges.reduce(([total, all], gauge) => [total + gauge.level * gauge.weight, all + gauge.weight], [0, 0]);
      this.even = Math.min(sum / weight, lowest);
    } else this.even = null;
  }

  at(x: number, z: number): number {
    if (this.even !== null) return this.even;
    const [u, v] = [x / NODE, z / NODE];
    const [c, r] = [Math.floor(u), Math.floor(v)];
    const [a, b] = [u - c, v - r];
    return (this.node(c, r) * (1 - a) + this.node(c + 1, r) * a) * (1 - b) + (this.node(c, r + 1) * (1 - a) + this.node(c + 1, r + 1) * a) * b;
  }

  private node(column: number, row: number): number {
    const key = cellKey(column, row);
    const known = this.nodes.get(key);
    if (known !== undefined) return known;
    const [x, z] = [column * NODE, row * NODE];
    let [sum, all] = [0, 0];
    for (const gauge of this.gauges) {
      const away = Math.hypot(gauge.x - x, gauge.z - z);
      const g = gauge.weight * (Math.exp(-((away / SPREAD) ** 2) / 2) + 1e-4 * Math.exp(-away / 3000) + 1e-12);
      sum += gauge.level * g;
      all += g;
    }
    let level = sum / all;
    // Alle vier Knoten um eine Stelle der Tour halten die Grenze ein, also auch der Spiegel dort.
    const flat = NODE * 1.5 + BESIDE;
    const reach = flat + 600;
    for (const { x: px, z: pz, most } of this.limits.within([x - reach, z - reach, x + reach, z + reach])) level = Math.min(level, most + SLOPE * Math.max(0, Math.hypot(px - x, pz - z) - flat));
    this.nodes.set(key, level);
    return level;
  }
}

/** Nummer der Gruppe je Fläche: Flächen mit gemeinsamen Eckpunkten gehören zusammen. */
export function joined(waters: readonly { rings: readonly Point2[][] }[]): number[] {
  const parent = waters.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) i = parent[i] = parent[parent[i]!]!;
    return i;
  };
  const corners = new Map<string, number>();
  waters.forEach(({ rings }, i) => {
    for (const ring of rings) {
      for (const [x, z] of ring) {
        const key = `${x} ${z}`;
        const other = corners.get(key);
        if (other === undefined) corners.set(key, i);
        else parent[find(i)] = find(other);
      }
    }
  });
  return parent.map((_, i) => find(i));
}

/** Vom Wasser steigt das Ufer gleichmäßig an, away = Abstand zum Ufer, m. */
export const bank = (y: number, level: number, away: number): number => clamp(y, level + 0.4, level + 1.1 + away * 0.55);

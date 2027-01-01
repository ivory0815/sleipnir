import type { CoursePoint } from '../ride/course';
import type { Track } from '../ride/route';
import type { ThemeName } from '../ride/sections';
import { noise, smoothstep } from '../scene/random';
import { Waters } from './wasser';

/** Boden an einem Ort der erfundenen Landschaft. */
export interface Boden {
  height: number;
  /** Abstand zur Straßenmitte, m. */
  road: number;
  /** Streckenmeter des nächsten Straßenpunkts. */
  along: number;
  /** road mit Vorzeichen: rechts der Fahrtrichtung positiv. */
  side: number;
  /** 0 = trocken, 1 = Bett von Bach oder See. */
  wet: number;
  /** Wasserspiegel, wo es nass ist, sonst -Infinity. */
  level: number;
}

/** Punkt neben der Strecke. side > 0 liegt rechts der Fahrtrichtung. */
export function beside(point: CoursePoint, side: number): { x: number; z: number } {
  return { x: point.x - point.dirZ * side, z: point.z + point.dirX * side };
}

/** Querversatz der Bachmitte in Streckenrichtung. An der Straße 0, damit die Brücke passt. */
export function streamBend(side: number): number {
  return 9 * Math.sin(side * 0.045) * smoothstep(14, 60, Math.abs(side));
}

/** Halbe Breite der Fahrbahn, m. */
export const ROAD_HALF = 3.2;
/** Querschnitt neben der Straße: Der Boden ist die Fahrbahn, daneben fällt er flach ab. Eben ist er so weit, dass auch die Zellen des Bodens (CELL) noch ganz darauf liegen. */
export const saum = (road: number): number => -0.02 - 0.28 * smoothstep(6.4, 10.5, road);
/** Kleine Wellen der Wiese, m. Weit genug, dass das Raster des Bodens sie rund zeichnet. */
export const unruhe = (x: number, z: number): number => (noise(x * 0.028, z * 0.028) - 0.45) * 2.2;

/** Abstand der gemerkten Straßenpunkte, m. */
const SAMPLE = 5;
const BLOCK = 40;

interface Relief {
  /** Höhe und Unruhe der Hügel neben der Straße, m. */
  base: number;
  hills: number;
  /** Berge am Rand: Höhe, Beginn in m neben der Straße. */
  peaks: number;
  from: number;
  /** Querneigung des Hangs, m auf 50 m. */
  slope: number;
}
const RELIEF: Readonly<Record<ThemeName, Relief>> = {
  flach: { base: 1.5, hills: 0.16, peaks: 90, from: 900, slope: 0 },
  huegel: { base: 12, hills: 0.8, peaks: 170, from: 600, slope: 2 },
  berg: { base: 16, hills: 1, peaks: 520, from: 330, slope: 9 },
};

/** Geländehöhe an einer Strecke ohne Ende. Weil die Straße immer nach +x läuft, genügt die Suche in der Nähe. */
export class StreckenGelaende {
  readonly waters: Waters;
  private readonly blocks = new Map<number, Float64Array>();
  private readonly calm: Float64Array;
  private readonly relief: Relief;
  private hint = 0;

  constructor(private readonly track: Track) {
    this.relief = RELIEF[track.theme];
    this.waters = new Waters(track);
    // Mittlere Höhe der Umgebung, ohne die kurzen Kuppen der Straße
    const count = Math.ceil(track.length / 50);
    this.calm = Float64Array.from({ length: count + 1 }, (_, index) => {
      let sum = 0;
      let weights = 0;
      for (let step = -6; step <= 6; step++) {
        const weight = Math.exp(-((step / 3) ** 2) / 2);
        sum += track.heightAt((index / count) * track.length + step * 50) * weight;
        weights += weight;
      }
      return sum / weights;
    });
  }

  /** Streckenmeter, an dem die Straße x erreicht. */
  alongAt(x: number): number {
    let along = this.hint;
    for (let tries = 0; tries < 60; tries++) {
      const point = this.track.at(along);
      const miss = x - point.x;
      if (Math.abs(miss) < 0.001) break;
      along += miss / Math.max(0.64, point.dirX);
    }
    return (this.hint = along);
  }

  at(x: number, z: number): Boden & { here: number } {
    const here = this.alongAt(x);
    const away = Math.abs(z - this.track.at(here).z);
    // Der nächste Punkt liegt in x höchstens so weit weg wie die Straße in z.
    let center = Math.round(here / SAMPLE);
    let step = Math.max(1, Math.round(away / 12 / SAMPLE));
    let reach = Math.ceil((away * 1.6) / SAMPLE / step) + 1;
    let best = Infinity;
    for (;;) {
      const middle = center;
      for (let offset = -reach; offset <= reach; offset++) {
        const squared = this.squared(middle + offset * step, x, z);
        if (squared < best) {
          best = squared;
          center = middle + offset * step;
        }
      }
      // Weit draußen genügt die grobe Suche.
      if (step === 1 || (away > 500 && step * SAMPLE < away / 20)) break;
      step = Math.max(1, step >> 1);
      reach = 2;
    }
    const { along, side } = this.project(x, z, center);
    const road = Math.abs(side);
    const { base, hills, peaks, from, slope } = this.relief;
    let height = this.track.heightAt(along);
    height += (this.calmAt(along + (here - along) * smoothstep(60, 260, road)) - height) * smoothstep(10, 60, road) + saum(road);
    height += unruhe(x, z) * smoothstep(8, 22, road);
    const waves = 16 * Math.sin(x * 0.011 + 0.6) * Math.cos(z * 0.009) + 9 * Math.sin(x * 0.023 - z * 0.019) + 4 * Math.sin(x * 0.061 + z * 0.053);
    height += smoothstep(14, 200, road) * (base + hills * waves);
    // Am Hang steigt es auf einer Seite an und fällt auf der anderen ab, im Wechsel.
    height += Math.sign(side) * Math.sin(x * 0.0021) * slope * smoothstep(8, 48, road) * (1 - smoothstep(80, 185, road));
    const { height: shaped, wet, level } = this.waters.shape(height, along, here, side, road);
    const rise = smoothstep(from, from + 1300, away);
    const lift = rise === 0 ? 0 : rise * peaks * (0.35 + 0.65 * noise(x * 0.0011 + 9, z * 0.0011)) * (0.5 + 0.75 * (1 - Math.abs(noise(x * 0.0043 + 31, z * 0.0043) * 2 - 1)) + 0.12 * noise(x * 0.016, z * 0.016));
    return { height: shaped + lift, road, along, side, wet, level, here };
  }

  private calmAt(along: number): number {
    const { track, calm } = this;
    if (!track.loop && (along < 0 || along > track.length)) return track.heightAt(along) + calm[along < 0 ? 0 : calm.length - 1]! - track.heightAt(along < 0 ? 0 : track.length);
    const at = (track.wrap(along) / track.length) * (calm.length - 1);
    const index = Math.min(calm.length - 2, Math.floor(at));
    return calm[index]! + (calm[index + 1]! - calm[index]!) * (at - index);
  }

  private sample(index: number): readonly [x: number, z: number] {
    const key = Math.floor(index / BLOCK);
    let block = this.blocks.get(key);
    if (!block) {
      block = new Float64Array(BLOCK * 2);
      for (let step = 0; step < BLOCK; step++) {
        const point = this.track.at((key * BLOCK + step) * SAMPLE);
        block[step * 2] = point.x;
        block[step * 2 + 1] = point.z;
      }
      this.blocks.set(key, block);
    }
    const step = (index - key * BLOCK) * 2;
    return [block[step]!, block[step + 1]!];
  }

  private squared(index: number, x: number, z: number): number {
    const [px, pz] = this.sample(index);
    return (px - x) ** 2 + (pz - z) ** 2;
  }

  private project(x: number, z: number, nearest: number): { along: number; side: number } {
    let best = Infinity;
    let along = 0;
    let side = 0;
    for (const start of [nearest - 1, nearest]) {
      const [ax, az] = this.sample(start);
      const [bx, bz] = this.sample(start + 1);
      const [dx, dz] = [bx - ax, bz - az];
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
      const distance = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (distance >= best) continue;
      best = distance;
      along = (start + t) * SAMPLE;
      side = ((z - az) * dx - (x - ax) * dz < 0 ? -1 : 1) * distance;
    }
    return { along, side };
  }
}

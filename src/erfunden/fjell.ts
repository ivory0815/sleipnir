import type { Course } from '../ride/course';
import { noise, smoothstep } from '../scene/random';
import { beside, saum, streamBend, unruhe, type Boden } from './gelaende';

const SAMPLE_SPACING = 13;

/** Hier überquert die Straße den Bach, der rechts in den See mündet. */
export const BRIDGE_AT = 4230;
/** So weit liegt der Wasserspiegel unter der Fahrbahn der Brücke. */
const WATER_BELOW_ROAD = 2.2;
const LAKE_SIDE = 125;
const LAKE_RADIUS = 95;
export const STREAM_FROM = -232;
export const STREAM_TO = 46;

/** Geländehöhe rund um die Strecke. Der Hang, der See und der Bach mit der Brücke liegen fest. */
export class FjellGelaende {
  readonly water: number;
  readonly lake: { x: number; z: number };
  private readonly samples: Float64Array;
  private readonly count: number;

  constructor(private readonly course: Course) {
    this.count = Math.round(course.length / SAMPLE_SPACING);
    this.samples = new Float64Array(this.count * 3);
    for (let index = 0; index < this.count; index++) {
      const point = course.at((index / this.count) * course.length);
      this.samples.set([point.x, point.z, point.height], index * 3);
    }
    const bridge = course.at(BRIDGE_AT);
    this.water = bridge.height - WATER_BELOW_ROAD;
    this.lake = beside(bridge, LAKE_SIDE);
  }

  at(x: number, z: number): Boden {
    const { samples, count } = this;
    // Nach Abstand gewichtetes Mittel aller Straßenhöhen: dazwischen weich.
    let weights = 0;
    let sum = 0;
    let best = Infinity;
    let nearest = 0;
    for (let index = 0; index < count; index++) {
      const dx = samples[index * 3]! - x;
      const dz = samples[index * 3 + 1]! - z;
      const squared = dx * dx + dz * dz;
      if (squared < best) {
        best = squared;
        nearest = index;
      }
      const weight = 1 / ((squared + 30) * (squared + 30));
      weights += weight;
      sum += samples[index * 3 + 2]! * weight;
    }
    const { along, side } = this.project(x, z, nearest);
    const road = Math.abs(side);
    const wide = sum / weights;
    let height = this.course.heightAt(along);
    height += (wide - height) * smoothstep(10, 60, road) + saum(road);

    // Unruhe beginnt gleich hinter dem Graben, die Hügel wachsen mit dem Abstand.
    height += unruhe(x, z) * smoothstep(8, 22, road);
    const hills =
      20 +
      16 * Math.sin(x * 0.011 + 0.6) * Math.cos(z * 0.009) +
      9 * Math.sin(x * 0.023 - z * 0.019) +
      4 * Math.sin(x * 0.061 + z * 0.053);
    height += smoothstep(14, 200, road) * hills;
    // Hang: Auf Anstieg und Abfahrt steigt es innen an und fällt außen ab.
    const slope = smoothstep(950, 1300, along) - smoothstep(1750, 2050, along) * 0.35 - smoothstep(3300, 3700, along) * 0.65;
    height += Math.sign(side) * slope * 7 * smoothstep(8, 48, road) * (1 - smoothstep(80, 185, road));

    const { height: shaped, wet } = this.addWater(x, z, along, side, height);
    return { height: shaped + this.mountain(x, z), wet, level: wet > 0 ? this.water : -Infinity, road, along, side };
  }

  /** Höhe der Berge hinter der Runde; geht am Rand weich ins Gelände über. */
  private mountain(x: number, z: number): number {
    const radius = Math.hypot(x, z);
    const rise = smoothstep(1330, 2350, radius);
    if (rise === 0) return 0;
    const ridge = (scale: number, shift: number): number => 1 - Math.abs(noise(x * scale + shift, z * scale - shift) * 2 - 1);
    const angle = Math.atan2(z, x);
    const massif = 0.62 + 0.24 * Math.sin(angle * 2 + 0.9) + 0.14 * Math.sin(angle * 5 + 2);
    return rise * massif * (110 + 330 * ridge(0.0021, 7) + 130 * ridge(0.0058, 31) + 45 * ridge(0.015, 3));
  }

  private project(x: number, z: number, nearest: number): { along: number; side: number } {
    const { samples, count } = this;
    let best = Infinity;
    let along = 0;
    let side = 0;
    for (const start of [(nearest + count - 1) % count, nearest]) {
      const end = (start + 1) % count;
      const ax = samples[start * 3]!;
      const az = samples[start * 3 + 1]!;
      const dx = samples[end * 3]! - ax;
      const dz = samples[end * 3 + 1]! - az;
      const squared = dx * dx + dz * dz;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (z - az) * dz) / squared));
      const distance = Math.hypot(x - ax - dx * t, z - az - dz * t);
      if (distance >= best) continue;
      best = distance;
      along = ((start + t) / count) * this.course.length;
      side = ((z - az) * dx - (x - ax) * dz < 0 ? -1 : 1) * distance;
    }
    return { along: this.course.wrap(along), side };
  }

  private addWater(x: number, z: number, along: number, side: number, dry: number): { height: number; wet: number } {
    const dx = x - this.lake.x;
    const dz = z - this.lake.z;
    const distance = Math.hypot(dx, dz);
    const offset = Math.abs(along - BRIDGE_AT - streamBend(side));
    const inStream = side > STREAM_FROM - 20 && side < STREAM_TO + 20;
    if (distance > 190 && !(inStream && offset < 40)) return { height: dry, wet: 0 };
    const angle = Math.atan2(dz, dx);
    const shore = LAKE_RADIUS * (1 + 0.1 * Math.sin(3 * angle + 1) + 0.05 * Math.sin(5 * angle));
    const lake = (1 - smoothstep(shore - 14, shore + 9, distance)) * smoothstep(7, 14, side);
    const stream = inStream
      ? (1 - smoothstep(4, 10.5, offset)) * smoothstep(STREAM_FROM + 4, STREAM_FROM + 26, side) * (1 - smoothstep(STREAM_TO - 8, STREAM_TO, side))
      : 0;
    // Rundum muss das Ufer über dem Wasser liegen, sonst schwebt der Rand der Wasserfläche frei.
    const near = Math.max(1 - smoothstep(140, 190, distance), inStream ? 1 - smoothstep(20, 40, offset) : 0);
    let height = dry + (Math.max(dry, this.water + 1.1) - dry) * near;
    // Flaches Ufer: Sonst verdecken Kuppen den See vom Rad aus.
    const flat = (1 - smoothstep(shore + 18, shore + 60, distance)) * smoothstep(5, 12, side);
    height += (Math.min(height, this.water + 1.3) - height) * flat;
    height += (this.water - 1.2 - height) * stream;
    height += (Math.min(height, this.water - 2.4) - height) * lake;
    return { height, wet: Math.max(lake, stream) };
  }
}

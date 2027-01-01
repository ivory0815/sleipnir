/**
 * Rundkurs als reine Mathematik, ohne Three.js: Physik, Höhenprofil und 3D-Welt lesen
 * dieselbe Strecke. Distanzen sind in der Ebene gemessen; bei höchstens 8 % Steigung
 * weicht das um weniger als 0,4 % von der Weglänge ab.
 */

import type { PlanPoint, Route } from './route';

export interface CoursePoint {
  x: number;
  z: number;
  height: number;
  /** Fahrtrichtung in der Ebene, Länge 1. */
  dirX: number;
  dirZ: number;
}

/** Stützstellen des Höhenprofils: Distanz in m, Höhe in m. Die letzte Höhe = die erste. */
const PROFILE: readonly (readonly [at: number, height: number])[] = [
  [0, 2],
  [450, 2],
  [900, 5],
  [1300, 17],
  [1800, 47],
  [2300, 65],
  [2700, 63],
  [3300, 34],
  [3900, 7],
  [4300, 5],
  [4600, 11],
  [4900, 4],
  [5200, 2],
];

const TABLE_STEPS = 2000;

/** Umriss in Polarform; sternförmig, die Strecke kommt sich also nirgends selbst nahe. */
function radius(angle: number): number {
  return 1 + 0.2 * Math.sin(2 * angle + 0.4) + 0.1 * Math.sin(3 * angle + 1) + 0.035 * Math.sin(6 * angle);
}
function radiusSlope(angle: number): number {
  return 0.4 * Math.cos(2 * angle + 0.4) + 0.3 * Math.cos(3 * angle + 1) + 0.21 * Math.cos(6 * angle);
}

export class Course implements Route {
  readonly id = 'fjellrunde';
  readonly name = 'Fjellrunde';
  readonly loop = true;
  readonly length: number;
  readonly ascent: number;
  readonly minHeight: number;
  readonly maxHeight: number;
  private readonly scale: number;
  /** Zurückgelegte Distanz (Einheitsgröße) je Winkelschritt. */
  private readonly arc: Float64Array;
  /** Steigung an den Stützstellen des Höhenprofils. */
  private readonly slopes: number[];

  constructor() {
    this.length = PROFILE.at(-1)![0];
    this.arc = new Float64Array(TABLE_STEPS + 1);
    const width = (Math.PI * 2) / TABLE_STEPS;
    for (let step = 1; step <= TABLE_STEPS; step++) {
      const angle = (step - 0.5) * width;
      this.arc[step] = this.arc[step - 1]! + Math.hypot(radius(angle), radiusSlope(angle)) * width;
    }
    this.scale = this.length / this.arc[TABLE_STEPS]!;
    this.slopes = monotoneSlopes();
    const heights = PROFILE.map(([, height]) => height);
    this.minHeight = Math.min(...heights);
    this.maxHeight = Math.max(...heights);
    this.ascent = heights.reduce((sum, height, index) => sum + Math.max(0, height - (heights[index - 1] ?? height)), 0);
  }

  wrap(distance: number): number {
    const rest = distance % this.length;
    return rest < 0 ? rest + this.length : rest;
  }

  heightAt(distance: number): number {
    const { t, span, h0, h1, m0, m1 } = this.segment(distance);
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * h0 + (t3 - 2 * t2 + t) * span * m0 + (3 * t2 - 2 * t3) * h1 + (t3 - t2) * span * m1;
  }

  /** Steigung als Verhältnis, 0,05 = 5 %. */
  gradeAt(distance: number): number {
    const { t, span, h0, h1, m0, m1 } = this.segment(distance);
    const t2 = t * t;
    return ((6 * t2 - 6 * t) * (h0 - h1)) / span + (3 * t2 - 4 * t + 1) * m0 + (3 * t2 - 2 * t) * m1;
  }

  at(distance: number): CoursePoint {
    const wrapped = this.wrap(distance);
    const target = wrapped / this.scale;
    let low = 0;
    let high = TABLE_STEPS;
    while (high - low > 1) {
      const middle = (low + high) >> 1;
      if (this.arc[middle]! <= target) low = middle;
      else high = middle;
    }
    const start = this.arc[low]!;
    const angle = ((low + (target - start) / (this.arc[high]! - start)) / TABLE_STEPS) * Math.PI * 2;
    const r = radius(angle);
    const slope = radiusSlope(angle);
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const dirX = slope * cos - r * sin;
    const dirZ = slope * sin + r * cos;
    const norm = Math.hypot(dirX, dirZ);
    return {
      x: r * cos * this.scale,
      z: r * sin * this.scale,
      height: this.heightAt(wrapped),
      dirX: dirX / norm,
      dirZ: dirZ / norm,
    };
  }

  /** Karte und 3D-Welt sind hier dasselbe. */
  plan(distance: number): PlanPoint {
    return this.at(distance);
  }

  private segment(distance: number) {
    const at = this.wrap(distance);
    let index = 0;
    while (index < PROFILE.length - 2 && PROFILE[index + 1]![0] <= at) index++;
    const [start, h0] = PROFILE[index]!;
    const [end, h1] = PROFILE[index + 1]!;
    const span = end - start;
    return { t: (at - start) / span, span, h0, h1, m0: this.slopes[index]!, m1: this.slopes[index + 1]! };
  }
}

/**
 * Tangenten nach Fritsch-Butland (harmonisches Mittel): Die Steigung hat keine Sprünge,
 * und zwischen den Stützstellen entstehen keine ungewollten Buckel.
 */
function monotoneSlopes(): number[] {
  const secants = PROFILE.slice(1).map(([at, height], index) => {
    const [previousAt, previousHeight] = PROFILE[index]!;
    return (height - previousHeight) / (at - previousAt);
  });
  const join = (a: number, b: number): number => (a * b <= 0 ? 0 : (2 * a * b) / (a + b));
  const seam = join(secants.at(-1)!, secants[0]!);
  return [seam, ...secants.slice(1).map((secant, index) => join(secants[index]!, secant)), seam];
}

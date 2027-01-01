import type { CoursePoint } from './course';
import { birdsOf, planSections, spanAt, type SectionSpan, type ThemeName } from './sections';
import { gauss, limitSlope } from './smoothing';
import { planSide, type Origin, type Surroundings } from './surroundings';

/** Lage auf der Karte. */
export interface PlanPoint {
  x: number;
  z: number;
  dirX: number;
  dirZ: number;
}

/** Eine Strecke, wie Physik, Anzeigen und 3D-Welt sie lesen. */
export interface Route {
  readonly id: string;
  readonly name: string;
  readonly length: number;
  readonly ascent: number;
  readonly minHeight: number;
  readonly maxHeight: number;
  /** true = Rundkurs ohne Ende, false = von Punkt zu Punkt, die Fahrt endet am Ziel. */
  readonly loop: boolean;
  /** Streckenmeter zur gefahrenen Distanz. */
  wrap(distance: number): number;
  heightAt(distance: number): number;
  /** Steigung als Verhältnis, 0,05 = 5 %. */
  gradeAt(distance: number): number;
  /** Lage in der 3D-Welt. */
  at(distance: number): CoursePoint;
  /** Lage auf der Karte. */
  plan(distance: number): PlanPoint;
}

/** Gespeicherte Strecke: alles gleichmäßig abgetastet, Start und Ziel eingeschlossen. */
export interface TrackData {
  id: string;
  name: string;
  theme: ThemeName;
  loop: boolean;
  length: number;
  heights: number[];
  /** Karte in m, x nach Osten, z nach Süden. */
  xs: number[];
  zs: number[];
  /** Zeitpunkt des Imports, 0 = eingebaut. */
  createdAt: number;
  /** Bewegte Zeit der aufgezeichneten Tour an jedem Punkt, s. Fehlt ohne Zeiten in der Datei und bei älteren Importen. */
  times?: number[];
  /** Wo der Kartennullpunkt liegt. Fehlt bei älteren Importen. */
  origin?: Origin;
  /** Echte Umgebung aus OpenStreetMap. Fehlt, solange sie nicht abgefragt ist. */
  surroundings?: Surroundings;
}

/** Engster Bogen der 3D-Straße, m. Weiter als der feine Bodenstreifen daneben, der sonst gefaltet wäre. */
export const MIN_RADIUS = 70;
/** Größte Abweichung der 3D-Straße von ihrer Hauptrichtung. Unter 90° kann sie sich nie selbst begegnen. */
export const MAX_HEADING = (50 / 180) * Math.PI;
/** Richtungsänderungen über längere Strecken als etwa das Doppelte gehen in die Hauptrichtung ein, m. */
const DRIFT = 320;
/** Auslauf der Steigung hinter Start und Ziel, m. */
const EASE = 60;

/**
 * Strecke aus Messpunkten. Die Karte zeigt den echten Verlauf. Die 3D-Welt behält Kurven und Kehren, aber nicht
 * die Himmelsrichtung: Dort läuft die Straße immer grob nach +x. So schneidet sie sich nie selbst, auch wenn
 * die Tour auf derselben Straße zurückführt, und die Welt kann stückweise entstehen.
 * Distanzen dürfen über das Ende hinausgehen: Runden setzen sich fort, sonst läuft die Straße gerade aus.
 */
export class Track implements Route {
  readonly id: string;
  readonly name: string;
  readonly theme: ThemeName;
  readonly loop: boolean;
  readonly length: number;
  readonly ascent: number;
  readonly minHeight: number;
  readonly maxHeight: number;
  /** Landschaft rechts der Straße; ohne echte Umgebung auf beiden Seiten dieselbe. */
  readonly sections: readonly SectionSpan[];
  readonly leftSections: readonly SectionSpan[];
  private readonly step: number;
  private readonly count: number;
  private readonly heights: Float64Array;
  private readonly slopes: Float64Array;
  private built: { headings: Float64Array; xs: Float64Array; zs: Float64Array } | null = null;

  constructor(readonly data: TrackData) {
    const { heights, length, loop } = data;
    this.id = data.id;
    this.name = data.name;
    this.theme = data.theme;
    this.loop = loop;
    this.length = length;
    const count = (this.count = heights.length - 1);
    const step = (this.step = length / count);
    this.heights = Float64Array.from(heights);
    if (loop) this.heights[count] = this.heights[0]!;
    const height = (index: number): number => this.heights[loop ? (index + count) % count : Math.min(count, Math.max(0, index))]!;
    this.slopes = Float64Array.from({ length: count + 1 }, (_, index) => {
      const span = loop || (index > 0 && index < count) ? 2 : 1;
      return (height(index + 1) - height(index - 1)) / (span * step);
    });
    this.minHeight = this.heights.reduce((least, value) => Math.min(least, value), Infinity);
    this.maxHeight = this.heights.reduce((most, value) => Math.max(most, value), -Infinity);
    this.ascent = this.heights.reduce((sum, value, index) => sum + Math.max(0, value - (this.heights[index - 1] ?? value)), 0);
    const range = Math.max(1, this.maxHeight - this.minHeight);
    const invented = planSections(data.theme, length, (along) => (this.heightAt(along) - this.minHeight) / range);
    const { surroundings } = data;
    const inventedAt = (along: number): SectionSpan['kind'] => invented[spanAt(invented, along)]!.kind;
    this.sections = surroundings ? planSide(surroundings.right, data.theme, length, inventedAt) : invented;
    this.leftSections = surroundings ? planSide(surroundings.left, data.theme, length, inventedAt) : invented;
  }

  /** Verlauf in der 3D-Welt. Erst bei Bedarf: Die Auswahl zeigt viele Strecken, gefahren wird eine. */
  private get scene(): { headings: Float64Array; xs: Float64Array; zs: Float64Array } {
    if (this.built) return this.built;
    const { count, step } = this;
    const headings = sceneHeadings(this.data, step);
    const [xs, zs] = [new Float64Array(count + 1), new Float64Array(count + 1)];
    for (let index = 0; index < count; index++) {
      const middle = (headings[index]! + headings[index + 1]!) / 2;
      xs[index + 1] = xs[index]! + Math.cos(middle) * step;
      zs[index + 1] = zs[index]! + Math.sin(middle) * step;
    }
    return (this.built = { headings, xs, zs });
  }

  wrap(distance: number): number {
    if (!this.loop) return Math.min(this.length, Math.max(0, distance));
    const rest = distance % this.length;
    return rest < 0 ? rest + this.length : rest;
  }

  heightAt(distance: number): number {
    const beyond = this.beyond(distance);
    if (beyond !== 0) return this.heights[beyond < 0 ? 0 : this.count]! + this.endSlope(beyond) * EASE * Math.sign(beyond) * (1 - Math.exp(-Math.abs(beyond) / EASE));
    const { index, t } = this.cell(distance);
    const [h0, h1] = [this.heights[index]!, this.heights[index + 1]!];
    const [m0, m1] = [this.slopes[index]! * this.step, this.slopes[index + 1]! * this.step];
    const t2 = t * t;
    const t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * h0 + (t3 - 2 * t2 + t) * m0 + (3 * t2 - 2 * t3) * h1 + (t3 - t2) * m1;
  }

  gradeAt(distance: number): number {
    const beyond = this.beyond(distance);
    if (beyond !== 0) return this.endSlope(beyond) * Math.exp(-Math.abs(beyond) / EASE);
    const { index, t } = this.cell(distance);
    const rise = (this.heights[index + 1]! - this.heights[index]!) / this.step;
    const t2 = t * t;
    return (6 * t - 6 * t2) * rise + (3 * t2 - 4 * t + 1) * this.slopes[index]! + (3 * t2 - 2 * t) * this.slopes[index + 1]!;
  }

  at(distance: number): CoursePoint {
    const { headings, xs, zs } = this.scene;
    const height = this.heightAt(distance);
    const beyond = this.beyond(distance);
    if (beyond !== 0) {
      const end = beyond < 0 ? 0 : this.count;
      const [dirX, dirZ] = [Math.cos(headings[end]!), Math.sin(headings[end]!)];
      return { x: xs[end]! + dirX * beyond, z: zs[end]! + dirZ * beyond, height, dirX, dirZ };
    }
    const lap = this.loop ? Math.floor(distance / this.length) : 0;
    const { index, t } = this.cell(distance);
    const [a, b] = [headings[index]!, headings[index + 1]!];
    const t2 = t * t;
    const t3 = t2 * t;
    const curve = (from: number, to: number, start: number, end: number): number =>
      (2 * t3 - 3 * t2 + 1) * from + (t3 - 2 * t2 + t) * this.step * start + (3 * t2 - 2 * t3) * to + (t3 - t2) * this.step * end;
    const heading = a + (b - a) * t;
    return {
      x: lap * xs[this.count]! + curve(xs[index]!, xs[index + 1]!, Math.cos(a), Math.cos(b)),
      z: lap * zs[this.count]! + curve(zs[index]!, zs[index + 1]!, Math.sin(a), Math.sin(b)),
      height,
      dirX: Math.cos(heading),
      dirZ: Math.sin(heading),
    };
  }

  plan(distance: number): PlanPoint {
    const { xs, zs } = this.data;
    const { index, t } = this.cell(this.wrap(distance));
    // Richtung über einige Meter, damit der Pfeil auf der Karte nicht zittert.
    const [from, to] = [Math.max(0, index - 1), Math.min(this.count, index + 2)];
    const [dx, dz] = [xs[to]! - xs[from]!, zs[to]! - zs[from]!];
    const size = Math.hypot(dx, dz) || 1;
    return { x: xs[index]! + (xs[index + 1]! - xs[index]!) * t, z: zs[index]! + (zs[index + 1]! - zs[index]!) * t, dirX: dx / size, dirZ: dz / size };
  }

  birdsAt(distance: number): number {
    const at = this.wrap(distance);
    return (birdsOf(this.sections, at) + birdsOf(this.leftSections, at)) / 2;
  }

  /** Meter vor dem Start (negativ) oder hinter dem Ziel. Eine Runde hat beides nicht. */
  private beyond(distance: number): number {
    if (this.loop) return 0;
    return distance < 0 ? distance : Math.max(0, distance - this.length);
  }

  private endSlope(beyond: number): number {
    return this.slopes[beyond < 0 ? 0 : this.count]!;
  }

  private cell(distance: number): { index: number; t: number } {
    const at = this.wrap(distance) / this.step;
    const index = Math.min(this.count - 1, Math.floor(at));
    return { index, t: Math.min(1, at - index) };
  }
}

/** Fahrtrichtung in der 3D-Welt: echte Kurven ohne die langsame Drehung der ganzen Tour, gekappt und geglättet. */
function sceneHeadings({ xs, zs, loop }: TrackData, step: number): Float64Array {
  const count = xs.length - 1;
  const real = new Float64Array(count + 1);
  let before = 0;
  for (let index = 0; index <= count; index++) {
    const from = index > 0 ? index - 1 : loop ? count - 1 : 0;
    const to = index < count ? index + 1 : loop ? 1 : count;
    const [dx, dz] = [xs[to]! - xs[from]!, zs[to]! - zs[from]!];
    let heading = Math.hypot(dx, dz) < step * 0.05 ? before : Math.atan2(dz, dx);
    if (index > 0) heading += Math.round((before - heading) / (Math.PI * 2)) * Math.PI * 2;
    real[index] = before = heading;
  }
  const bend = (values: Float64Array): Float64Array => {
    const drift = gauss(values, DRIFT / step);
    const curves = values.map((value, index) => MAX_HEADING * Math.tanh((value - drift[index]!) / MAX_HEADING));
    return gauss(limitSlope(gauss(curves, 15 / step), step / MIN_RADIUS), 15 / step);
  };
  if (!loop) return bend(real);
  // Zuwachs einer Runde in vollen Umdrehungen; er fällt mit der Hauptrichtung heraus.
  real[count] = real[0]! + Math.round((real[count]! - real[0]!) / (Math.PI * 2)) * Math.PI * 2;
  const pad = Math.ceil((DRIFT * 3 + 400) / step);
  const lap = real[count]! - real[0]!;
  const wide = Float64Array.from({ length: count + 1 + pad * 2 }, (_, index) => {
    const turns = Math.floor((index - pad) / count);
    return real[index - pad - turns * count]! + turns * lap;
  });
  const result = bend(wide).slice(pad, pad + count + 1);
  result[count] = result[0]!;
  return result;
}


import type { CoursePoint } from '../ride/course';
import { clamp, gauss, smooth } from './geometry';
import type { PathData } from './types';

/** Halbmesser der Wende am Ende eines Pendels, m. Der halbe Kreis ist so lang wie die Strecke, die er ersetzt. */
const TURN = 4;
const RADIUS = (TURN * 2) / Math.PI;
/** So hoch liegt das Band der Tour über der Brückenplatte, m. */
export const DECK_LIFT = 0.05;
/** Nach der Wende zurück auf die Linie, m. */
const MERGE = 40;

/**
 * Lage auf der echten Linie zu Streckenmetern der App. Physik, Anzeigen und Geist rechnen weiter mit der Strecke aus
 * der GPX-Datei; die Linie auf den Wegen der Karte ist meist etwas länger oder kürzer. along übersetzt.
 */
export class RealRoad {
  /** Länge der Linie, m. */
  readonly total: number;
  /** Hin und zurück auf derselben Linie (Training auf einer Strecke von A nach B). */
  private readonly pendulum: boolean;
  /** Offene Linie eines Rundkurses, die viele Runden enthält (src/erfunden/): Hinter der letzten beginnt sie wieder vorn. */
  private readonly laps: boolean;
  private readonly ys: Float64Array;

  constructor(private readonly path: PathData, private readonly length: number, private readonly loop: boolean, course: { length: number; loop: boolean }) {
    this.total = (path.xs.length - 1) * path.step;
    // Auf Brücken liegt das Band der Tour etwas über der Platte (city.ts), sonst steckten Reifen und Schatten darin.
    const lift = gauss(path.bridge.map((kind) => (kind === 1 ? 1 : 0)), 1.2);
    this.ys = path.ys.map((y, i) => y + lift[i]! * DECK_LIFT);
    this.pendulum = course.loop && !loop && course.length > length * 1.5;
    this.laps = course.loop && !loop && !this.pendulum;
  }

  /** Linienmeter zu einem Streckenmeter zwischen Start und Ziel. */
  meterAt(distance: number): number {
    const { along } = this.path;
    const last = along.length - 1;
    const on = (clamp(distance, 0, this.length) / this.length) * last;
    const index = Math.min(last - 1, Math.floor(on));
    return along[index]! + (along[index + 1]! - along[index]!) * (on - index);
  }

  /** Lage zu einem Linienmeter. */
  pointAt(meter: number): CoursePoint {
    const { xs, zs, step } = this.path;
    const last = xs.length - 1;
    const on = clamp(meter, 0, this.total) / step;
    const index = Math.min(last - 1, Math.floor(on));
    const t = on - index;
    // Catmull-Rom: weiche Lage und Richtung zwischen den Punkten. Auf Runden geht es über die Naht hinweg weiter.
    const at = (i: number): number => (this.loop ? (i + last) % last : clamp(i, 0, last));
    const [i0, i1, i2, i3] = [at(index - 1), at(index), at(index + 1), at(index + 2)];
    const [t2, t3] = [t * t, t * t * t];
    const place = (v: Float64Array): number => 0.5 * (2 * v[i1]! + (v[i2]! - v[i0]!) * t + (2 * v[i0]! - 5 * v[i1]! + 4 * v[i2]! - v[i3]!) * t2 + (3 * v[i1]! - v[i0]! - 3 * v[i2]! + v[i3]!) * t3);
    const slope = (v: Float64Array): number => 0.5 * (v[i2]! - v[i0]! + 2 * (2 * v[i0]! - 5 * v[i1]! + 4 * v[i2]! - v[i3]!) * t + 3 * (3 * v[i1]! - v[i0]! - 3 * v[i2]! + v[i3]!) * t2);
    const [dx, dz] = [slope(xs), slope(zs)];
    const size = Math.hypot(dx, dz) || 1;
    return { x: place(xs), z: place(zs), height: place(this.ys), dirX: dx / size, dirZ: dz / size };
  }

  /** Streckenmeter zwischen Start und Ziel, auch auf späteren Runden und dem Rückweg. */
  private within(distance: number): number {
    const { length, loop } = this;
    return loop || (this.laps && distance > length) ? ((distance % length) + length) % length : this.pendulum ? length - Math.abs((distance % (length * 2)) - length) : distance;
  }

  /** Punkt der Linie, an dem die Fahrt gerade ist. */
  indexAt(distance: number): number {
    return Math.round(this.meterAt(this.within(distance)) / this.path.step);
  }

  /** Blick von einer Stelle aus: at zählt vor und hinter ihr echte Meter. Wo die Datei einen Umweg enthält, den die Karte nicht kennt, liegen viele Streckenmeter auf einem kurzen Stück Weg; die Kamera klebte dort sonst am Fahrer. */
  from(distance: number): { at(distance: number): CoursePoint } {
    const on = clamp(this.within(distance), 0, this.length);
    const [a, b] = [Math.max(0, on - 10), Math.min(this.length, on + 10)];
    const rate = clamp((this.meterAt(b) - this.meterAt(a)) / (b - a), 0.1, 2);
    return { at: (other) => this.at(distance + (other - distance) / rate) };
  }

  /** Im Tunnel? */
  under(distance: number): boolean {
    return this.path.bridge[this.indexAt(distance)] === 2;
  }

  /** Distanzen dürfen über Start und Ziel hinausgehen: Runden setzen sich fort, sonst geht es geradeaus. */
  at(distance: number): CoursePoint {
    const { length, loop, pendulum } = this;
    if (loop) return this.pointAt(this.meterAt(((distance % length) + length) % length));
    if (pendulum && distance > length - TURN) return this.swing(distance);
    if (this.laps && distance > length) return this.at(distance % length);
    const point = this.pointAt(this.meterAt(distance));
    const beyond = distance - clamp(distance, 0, length);
    point.x += point.dirX * beyond;
    point.z += point.dirZ * beyond;
    return point;
  }

  /** Pendel ab der ersten Wende. Die Richtung kommt aus der Lage kurz davor und danach. */
  private swing(distance: number): CoursePoint {
    const [a, b] = [this.pendulumAt(distance - 0.25), this.pendulumAt(distance + 0.25)];
    const size = Math.hypot(b.x - a.x, b.z - a.z) || 1;
    return { ...this.pendulumAt(distance), dirX: (b.x - a.x) / size, dirZ: (b.z - a.z) / size };
  }

  private pendulumAt(distance: number): { x: number; z: number; height: number } {
    const { length } = this;
    /** left = Meter links der Hinfahrt, on = voraus. */
    const beside = (at: number, left: number, on = 0): { x: number; z: number; height: number } => {
      const { x, z, height, dirX, dirZ } = this.pointAt(this.meterAt(at));
      return { x: x + dirZ * left + dirX * on, z: z - dirX * left + dirZ * on, height };
    };
    const at = distance % (length * 2);
    // Bis zur ersten Wende steht der Fahrer am Start und kommt nicht aus einer Kehre.
    if (at < length - TURN && (at > TURN || distance < length)) return beside(at, 0);
    if (Math.abs(at - length) <= TURN) {
      const angle = ((at - length + TURN) / (TURN * 2)) * Math.PI;
      return beside(length - TURN, RADIUS * (1 - Math.cos(angle)), RADIUS * Math.sin(angle));
    }
    if (at <= TURN || at >= length * 2 - TURN) {
      const angle = (((at <= TURN ? at + length * 2 : at) - length * 2 + TURN) / (TURN * 2)) * Math.PI;
      return beside(TURN, RADIUS * (1 + Math.cos(angle)), -RADIUS * Math.sin(angle));
    }
    const back = length * 2 - at;
    return beside(back, RADIUS * 2 * Math.max(1 - smooth(0, MERGE, length - TURN - back), 1 - smooth(0, MERGE, back - TURN)));
  }
}

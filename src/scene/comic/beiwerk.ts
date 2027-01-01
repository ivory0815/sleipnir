import type { Point2 } from '../../real/types';
import type { CoursePoint } from '../../ride/course';
import type { Quality } from '../quality';
import { createRandom } from '../random';
import { baum, halm, type Chance } from './baeume';
import { bank, blume, feldhalme, gras, stein, zaun } from './kleinzeug';
import { rgb, type Felder, type Netz, type P3, type Rgb } from './netz';

const FLOWERS = [0xffffff, 0xffd23f, 0xff7fa8, 0xa98bff, 0xff6b57, 0x6fb4ff].map(rgb);
/** So weit neben der Linie wird gestreut, m. */
const WIDE = 18;
/** Die Tour wird in Stücken dieser Länge bestreut, jedes mit eigener Saat: Es sieht immer gleich aus, egal wann sein Block lädt, m. */
export const STUECK = 16;

/** Was Beiwerk von der Gegend wissen muss. */
export interface Gegend {
  /** Lage zu einem Linienmeter. */
  at(meter: number): CoursePoint;
  /** Boden, wenn dort laut Karte Gras wächst, sonst null. */
  green(x: number, z: number): P3 | null;
  /** Boden und Frucht, wo Halme stehen, sonst null. */
  crop(x: number, z: number): { crop: string; p: P3 } | null;
  /** Abstand zur Fahrlinie, auch zu späteren Runden und zum Rückweg; über 3 m ungenau. */
  clear(x: number, z: number): number;
  /** 1 = Sonne, 0 = Schatten eines Hauses. */
  sunny(x: number, z: number): number;
  /** Halbe Breite der Fahrbahn, auf der nichts wächst, m. 0 = unbekannt, es zählt green. */
  half: number;
}
/** Felder für Festes, für Rundes mit Rand (nah und fern) und für Gras. */
export interface Ziele { fields: Felder<Netz>; trees: Felder<{ nah: Netz; weit: Netz }>; grass: Felder<Netz> }

/** Streut Gras und Blumen neben den Weg, auf Hoch auch Zäune, Bänke, Büsche und Steine. Erfunden, aber nur wo laut Karte Grün ist. */
export class Beiwerk {
  private random = createRandom(0);
  private from = 0;

  constructor(private readonly land: Gegend, private readonly to: Ziele, private readonly stufe: Quality) {}

  /** Bestreut ein Stück der Tour. */
  strew(piece: number): void {
    this.random = createRandom(2024 + piece * 7919);
    this.from = piece * STUECK;
    this.crops();
    if (this.stufe !== 'hoch') return this.plain();
    // Selten genug, dass sich lange Zäune nicht treffen
    if (piece % 4 === 1) this.fence();
    if (piece % 6 === 3) this.bench();
    this.beds();
    this.meadow();
    this.details();
  }

  /** Ort neben der Tour, rechts positiv; null, wo kein Gras wächst. free = so viel Platz braucht es bis zur Fahrlinie. */
  private green(meter: number, side: number, free = 1): P3 | null {
    const { x, z, dirX, dirZ } = this.land.at(meter);
    return this.greenAt(x - dirZ * side, z + dirX * side, free);
  }

  private greenAt(x: number, z: number, free: number): P3 | null {
    return this.land.clear(x, z) < free ? null : this.land.green(x, z);
  }

  /** Abstand, in dem neben dem Weg das Gras beginnt; null, wenn dort lange keines kommt. */
  private edge(meter: number, side: 1 | -1): number | null {
    for (let out = 1; out < 9; out += 0.25) if (this.green(meter, out * side) && this.green(meter, (out + 0.6) * side)) return out;
    return null;
  }

  private chance(): Chance {
    const pick = this.random();
    return (salt) => (pick * (salt * 7.3 + 1) * 13.7) % 1;
  }

  /** Auf Mittel: einfache Büschel, dazwischen Blumen. Auf Niedrig halb so viele. */
  private plain(): void {
    const { random, from } = this;
    // Dichter an der Kante: Nah vorbeiziehende Büschel zeigen das Tempo.
    for (const side of [1, -1] as const) for (let meter = from; meter < from + STUECK; meter += this.stufe === 'mittel' ? 0.55 : 1.1) {
      const out = this.edge(meter, side);
      const p = out === null ? null : this.green(meter + random() * 0.3, (out + random() * 0.8) * side);
      if (p) halm(this.to.grass.at(p[0], p[2]), p, this.chance(), this.land.sunny(p[0], p[2]) > 0, random() < 0.07 ? FLOWERS[Math.floor(random() * 4)]! : null);
    }
    // Neben breiten Straßen ist mehr Wiese im Bild.
    const step = (this.stufe === 'mittel' ? 0.22 : 0.44) / (this.land.half > 0 ? 1.8 : 1);
    for (let meter = from; meter < from + STUECK; meter += step) {
      const p = this.green(meter, (random() < 0.5 ? -1 : 1) * (this.land.half + 1.2 + random() ** 1.5 * 15));
      const bloom = random();
      if (p) halm(this.to.grass.at(p[0], p[2]), p, this.chance(), this.land.sunny(p[0], p[2]) > 0, bloom < 0.13 ? FLOWERS[Math.floor((bloom / 0.13) * 4)]! : null);
    }
  }

  /** Feldfrüchte als Halme in Reihen, vorn dicht, nach hinten einzelne: Dahinter genügt der gemalte Boden. */
  private crops(): void {
    const { random, from, land } = this;
    const [step, deep] = { niedrig: [1.5, 9], mittel: [0.8, 14], hoch: [0.72, 17] }[this.stufe] as [number, number];
    for (const side of [1, -1] as const) {
      for (let meter = from; meter < from + STUECK; meter += step) {
        const { x, z, dirX, dirZ } = land.at(meter + random() * 0.4);
        let since = -1;
        for (let out = land.half + 1.5; out < 32 && (since < 0 || out < since + deep); out += 0.7) {
          const [u, v, lucky] = [x - dirZ * side * out, z + dirX * side * out, random()];
          const found = land.crop(u, v);
          if (!found) continue;
          if (since < 0) since = out;
          if (lucky > 1.8 / (1 + (out - since) * 0.45) || land.clear(u, v) < 1.8) continue;
          feldhalme(this.to.grass.at(u, v), found.p, this.chance(), land.sunny(u, v), found.crop, 3);
        }
      }
    }
  }

  private meadow(): void {
    const { random, from } = this;
    const put = (p: P3 | null): void => { if (p) gras(this.to.grass.at(p[0], p[2]), p, this.chance(), this.land.sunny(p[0], p[2])); };
    for (let meter = from; meter < from + STUECK; meter += 0.09) put(this.green(meter, (random() < 0.5 ? -1 : 1) * (this.land.half + 1.2 + random() ** 1.5 * WIDE)));
    // Dichter am Wegrand: Dort bricht das Gras die Kante.
    for (const side of [1, -1] as const) {
      for (let meter = from; meter < from + STUECK; meter += 0.32) {
        const out = this.edge(meter, side);
        if (out !== null) put(this.green(meter, (out + random() * 0.7) * side));
      }
    }
  }

  /** Blumen in Gruppen einer Farbe, dazu einzelne. */
  private beds(): void {
    const { random, from } = this;
    const put = (p: P3 | null, color: Rgb): void => { if (p) blume(this.to.grass.at(p[0], p[2]), p, this.chance(), this.land.sunny(p[0], p[2]), color); };
    const pick = (): Rgb => FLOWERS[Math.floor(random() * FLOWERS.length)]!;
    for (let meter = from; meter < from + STUECK; meter += 3.2) {
      const side = random() < 0.5 ? -1 : 1;
      const out = this.edge(meter, side);
      if (out === null) continue;
      const [middle, color, second] = [out + 0.5 + random() ** 1.6 * 9, pick(), pick()];
      const [count, spread] = [10 + Math.floor(random() * 22), 0.6 + random() * 1.3];
      for (let i = 0; i < count; i++) {
        const [angle, far] = [random() * 6.28, Math.sqrt(random()) * spread];
        put(this.green(meter + Math.cos(angle) * far * 1.6, Math.max(out + 0.15, middle + Math.sin(angle) * far) * side), i % 5 ? color : second);
      }
    }
    for (let meter = from; meter < from + STUECK; meter += 0.9) put(this.green(meter, (random() < 0.5 ? -1 : 1) * (this.land.half + 1.5 + random() * WIDE)), pick());
  }

  /** Zaunstück von 14 bis 30 m, weiß oder aus Holz. */
  private fence(): void {
    const { random } = this;
    const from = this.from + random() * 12;
    const [long, white, side] = [14 + random() * 16, random() < 0.45, random() < 0.5 ? 1 : -1] as const;
    const line: P3[] = [];
    const first = this.edge(from, side);
    if (first === null) return;
    for (let meter = from; meter < from + long; meter += 1.8) {
      const out = this.edge(meter, side);
      // Folgt dem Weg, nicht jeder Zacke des Rasters.
      const p = out !== null && Math.abs(out - first) < 1.3 ? this.green(meter, (first + 1.5) * side, 1.8) : null;
      if (!p) break;
      line.push(p);
    }
    if (line.length > 4) zaun(this.to.fields.at(line[0]![0], line[0]![2]), line, white);
  }

  /** Büsche in Gruppen und Steine. */
  private details(): void {
    const { random, from, land } = this;
    for (let meter = from; meter < from + STUECK; meter += 6.5) {
      const side = random() < 0.5 ? -1 : 1;
      const out = this.edge(meter, side);
      if (out === null) continue;
      const p = this.green(meter, (out + 3.4 + random() * 9) * side, 2.8);
      if (p && random() < 0.62) {
        for (let i = 0; i < 1 + random() * 3; i++) {
          const q = this.greenAt(p[0] + (random() - 0.5) * 3.4, p[2] + (random() - 0.5) * 3.4, 2.8);
          if (!q) continue;
          const [size, chance, light, { nah, weit }] = [0.45 + random() * 0.5, this.chance(), land.sunny(q[0], q[2]), this.to.trees.at(q[0], q[2])];
          baum(nah, q, 'bush', size, 20, chance, light, true);
          baum(weit, q, 'bush', size, 20, chance, light, true, true);
        }
      }
      const s = this.green(meter + 2, (out + 0.5 + random() * 5) * side, 1.6);
      if (s && random() < 0.5) {
        const [chance, light, { nah, weit }] = [this.chance(), land.sunny(s[0], s[2]), this.to.trees.at(s[0], s[2])];
        for (const net of [nah, weit]) stein(net, s, chance, light);
      }
    }
  }

  private bench(): void {
    const meter = this.from + 8;
    for (const side of [1, -1] as const) {
      const out = this.edge(meter, side);
      const p = out === null ? null : this.green(meter, (out + 0.75) * side, 1.7);
      if (!p) continue;
      const { dirX, dirZ } = this.land.at(meter);
      // Blick zum Weg
      return bank(this.to.fields.at(p[0], p[2]), p, dirZ * side, -dirX * side);
    }
  }
}

/** Welche Stücke der Tour in welchem Block liegen. Wo die Tour zweimal denselben Weg nimmt, wird nur einmal gestreut. */
export function stuecke(at: (meter: number) => CoursePoint, total: number, blockAt: (x: number, z: number) => string): Map<string, number[]> {
  const found = new Map<string, number[]>();
  const taken = new Map<string, Point2[]>();
  const [cellOf, near] = [(value: number): number => Math.floor(value / STUECK), STUECK * 0.45];
  for (let piece = 0; piece < Math.floor(total / STUECK); piece++) {
    const { x, z } = at((piece + 0.5) * STUECK);
    let known = false;
    for (let c = -1; c <= 1; c++) for (let r = -1; r <= 1; r++) if (taken.get(`${cellOf(x) + c} ${cellOf(z) + r}`)?.some(([u, v]) => Math.hypot(u - x, v - z) < near)) known = true;
    if (known) continue;
    const cell = `${cellOf(x)} ${cellOf(z)}`;
    taken.set(cell, [...(taken.get(cell) ?? []), [x, z]]);
    const key = blockAt(x, z);
    found.set(key, [...(found.get(key) ?? []), piece]);
  }
  return found;
}

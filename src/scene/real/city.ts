import { ACROSS, BLOCK, BORE, VAULT, type Bore, type Deck, type Fill, type Furniture, type Point2 } from '../../real/types';
import { DECK_LIFT } from '../../real/road';
import { APRON } from '../../real/shape';

interface Part { positions: number[]; normals: number[]; colors: number[] }

/** Fertiges Netz eines Felds von 128 m, zum Übergeben an den Grafikteil. normals und colors je Ecke vier Bytes. */
export interface CityPart {
  /** Je Ecke x, y, z ab der Ecke des Blocks: Weit weg vom Start wären 32 Bit sonst zu ungenau. */
  positions: Float32Array<ArrayBuffer>;
  normals: Int8Array<ArrayBuffer>;
  colors: Uint8Array<ArrayBuffer>;
  center: [x: number, y: number, z: number];
  radius: number;
}
const FIELD = 128;
type Rgb = readonly [number, number, number];
const linear = (hex: number): Rgb => [hex >> 16, (hex >> 8) & 255, hex & 255].map((value) => ((value / 255 + 0.055) / 1.055) ** 2.4) as unknown as Rgb;
type P3 = readonly [number, number, number];

const CORNICE = linear(0xf1ece0);
const STEEL = linear(0x5c6a66);
const CONCRETE = linear(0xb4b1a9);
/** Unterseiten bekommen fast nur grünliches Bodenlicht; kühler gefärbt wirkt der Beton neutral. */
const UNDER = linear(0x8a90a6);
const DECK: Record<string, Rgb> = { footway: linear(0xb3aea4), path: linear(0xa9a396), cycleway: linear(0x9a6a5c), gleis: linear(0x8d8478), /** Wie der gemalte Asphalt (comic/malen.ts). */ landstrasse: linear(0x7e8696) };
const ASPHALT = linear(0x7f7f7e);
const MEADOW = linear(0x84886c);
const LAMP = linear(0xfff4d8);
const [KERB, KERB_SIDE, SLAB] = [0xc2c1bd, 0xa3a29e, 0xafa89b].map(linear) as [Rgb, Rgb, Rgb];
const [POLE, ZINC, HOUSING, LANTERN, PANE, BENCH] = [0x4b524f, 0x9da3a4, 0x23282a, 0xf4ecd2, 0xa9bcc0, 0x9a6b42].map(linear) as [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];
const LIGHTS = { rot: linear(0xff3a24), gelb: linear(0xffb020), gruen: linear(0x2cf09a) } as const;
const UNLIT = { rot: linear(0x4a1512), gelb: linear(0x4a3a12), gruen: linear(0x123a28) } as const;

/**
 * Brücken, Tunnel, Mauern, Bordsteine und Möbel. Sammelt Vielecke je Feld von 128 m: ein Zeichenaufruf für alles, was dort gebaut ist. Läuft im Hintergrund, ohne
 * Grafik. Brücken reichen über Blockgrenzen: Jeder Block zeichnet nur, was in ihm liegt.
 */
export class City {
  private readonly parts = new Map<string, Part>();
  /** null = liegt im Nachbarblock, der es selbst zeichnet. */
  private part: Part | null = null;


  constructor(private readonly heightAt: (x: number, z: number) => number, private readonly bx: number, private readonly bz: number) {}

  private at(x: number, z: number): void {
    if (Math.floor(x / BLOCK) !== this.bx || Math.floor(z / BLOCK) !== this.bz) {
      this.part = null;
      return;
    }
    const key = `${Math.floor(x / FIELD)} ${Math.floor(z / FIELD)}`;
    let part = this.parts.get(key);
    if (!part) this.parts.set(key, (part = { positions: [], normals: [], colors: [] }));
    this.part = part;
  }

  /** Dreieck, dessen Vorderseite zu (nx, ny, nz) zeigt; die Reihenfolge der Ecken ist egal. */
  private triangle(a: P3, b: P3, c: P3, normal: P3, color: Rgb): void {
    if (!this.part) return;
    const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const facing = (uy * vz - uz * vy) * normal[0] + (uz * vx - ux * vz) * normal[1] + (ux * vy - uy * vx) * normal[2];
    const { positions, normals, colors } = this.part;
    for (const point of facing >= 0 ? [a, b, c] : [a, c, b]) {
      positions.push(...point);
      normals.push(...normal);
      colors.push(...color);
    }
  }

  /** Viereck a b unten, c d oben (c über b). */
  private quad(a: P3, b: P3, c: P3, d: P3, normal: P3, color: Rgb): void {
    this.triangle(a, b, c, normal, color);
    this.triangle(a, c, d, normal, color);
  }

  /** Brückenplatte mit Kante, Geländer und Stützen. */
  deck({ kind, way, width, line }: Deck, roadNear: (x: number, z: number) => boolean): void {
    const lift = kind === 'tour' ? DECK_LIFT : kind === 'cycleway' ? 0.035 : kind === 'footway' || kind === 'path' ? 0.02 : 0.01;
    const color = DECK[way ?? kind] ?? ASPHALT;
    const thick = kind === 'gleis' || kind.startsWith('motorway') ? 1.3 : 0.8;
    const sides = line.map((point, index) => {
      const [a, b] = [line[Math.max(0, index - 1)]!, line[Math.min(line.length - 1, index + 1)]!];
      const size = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      const [rx, rz] = [(-(b[2] - a[2]) / size) * (width / 2), ((b[0] - a[0]) / size) * (width / 2)];
      return { left: [point[0] - rx, point[1] + lift, point[2] - rz] as P3, right: [point[0] + rx, point[1] + lift, point[2] + rz] as P3, rx: (rx * 2) / width, rz: (rz * 2) / width };
    });
    const down = ([x, y, z]: P3, by: number): P3 => [x, y - by, z];
    let since = 0;
    for (let index = 1; index < line.length; index++) {
      const [p, q] = [sides[index - 1]!, sides[index]!];
      this.at(line[index]![0], line[index]![2]);
      this.quad(p.left, p.right, q.right, q.left, [0, 1, 0], color);
      if (kind === 'tour') continue;
      this.quad(down(p.left, thick), down(p.right, thick), down(q.right, thick), down(q.left, thick), [0, -1, 0], UNDER);
      this.quad(down(p.left, thick), down(q.left, thick), q.left, p.left, [-p.rx, 0, -p.rz], CONCRETE);
      this.quad(down(p.right, thick), down(q.right, thick), q.right, p.right, [p.rx, 0, p.rz], CONCRETE);
      const [x, y, z] = line[index]!;
      since += Math.hypot(x - line[index - 1]![0], z - line[index - 1]![2]);
      const under = this.heightAt(x, z);
      if (since > 24 && y - under > 3 && !roadNear(x, z)) {
        since = 0;
        this.post(x, z, under - 0.5, y - thick, 0.55, CONCRETE);
      }
    }
    if (kind === 'gleis') {
      for (const side of [-0.72, 0.72]) for (let index = 1; index < line.length; index++) {
        const [p, q] = [line[index - 1]!, line[index]!];
        const { rx, rz } = sides[index]!;
        this.at(q[0], q[2]);
        this.beam([p[0] + rx * side, p[1] + 0.1, p[2] + rz * side], [q[0] + rx * side, q[1] + 0.1, q[2] + rz * side], 0.05, STEEL);
      }
    }
    // Das Geländer steht nur am äußeren Rand: Wo daneben eine weitere Brücke liegt, bleibt es weg.
    if (kind !== 'tour') for (const edge of ['left', 'right'] as const) this.railing(sides.map((side) => side[edge]), 1.05, (x, z, y) => y - this.heightAt(x, z) < 0.6 || this.covered(x, z, line, width));
  }

  /** Tunnel: Röhre samt Fahrbahn und Portale; in Welten der Fassung 1 auch das Gelände darüber. */
  bore({ sections, portals, under }: Bore): void {
    const rows = sections.map(([x, y, z, rx, rz, ...over]) => ({
      x, y, z, rx, rz,
      at: (side: number, height: number): P3 => [x + rx * side, height, z + rz * side],
      lid: over.map((height, i): P3 => [x + rx * ACROSS[i]!, height, z + rz * ACROSS[i]!]),
    }));
    for (let i = 1; i < rows.length; i++) {
      const [p, q] = [rows[i - 1]!, rows[i]!];
      this.at(p.x, p.z);
      for (const side of [-1, 1]) this.quad(p.at(side * BORE, p.y - 0.5), q.at(side * BORE, q.y - 0.5), q.at(side * BORE, q.y + VAULT), p.at(side * BORE, p.y + VAULT), [-p.rx * side, 0, -p.rz * side], CONCRETE);
      this.quad(p.at(-BORE, p.y + VAULT), p.at(BORE, p.y + VAULT), q.at(BORE, q.y + VAULT), q.at(-BORE, q.y + VAULT), [0, -1, 0], UNDER);
      if (i % 3 === 0) this.quad(p.at(-0.3, p.y + VAULT - 0.05), p.at(0.3, p.y + VAULT - 0.05), q.at(0.3, q.y + VAULT - 0.05), q.at(-0.3, q.y + VAULT - 0.05), [0, -1, 0], LAMP);
      if (under) {
        this.quad(p.at(-BORE, p.y - 0.03), p.at(BORE, p.y - 0.03), q.at(BORE, q.y - 0.03), q.at(-BORE, q.y - 0.03), [0, 1, 0], ASPHALT);
        for (const side of [-BORE + 0.6, BORE - 0.6]) this.quad(p.at(side - 0.07, p.y - 0.01), p.at(side + 0.07, p.y - 0.01), q.at(side + 0.07, q.y - 0.01), q.at(side - 0.07, q.y - 0.01), [0, 1, 0], CORNICE);
      }
      // Hinter dem Portal fehlt dem Boden bis zu einer Zelle.
      if (!under || (portals[0] && i < 4) || (portals[1] && rows.length - i < 4)) for (let k = 1; k < ACROSS.length; k++) this.quad(p.lid[k - 1]!, p.lid[k]!, q.lid[k]!, q.lid[k - 1]!, [0, 1, 0], MEADOW);
    }
    for (const [open, index, own] of [[portals[0], 0, 0], [portals[1], rows.length - 1, rows.length - 2]] as const) {
      if (!open) continue;
      const [row, other] = [rows[index]!, rows[index === 0 ? 1 : index - 1]!];
      const size = Math.hypot(row.x - other.x, row.z - other.z) || 1;
      const normal: P3 = [(row.x - other.x) / size, 0, (row.z - other.z) / size];
      this.at(rows[own]!.x, rows[own]!.z);
      /** Höhe des Geländes über dem Portal. */
      const top = (side: number): number => {
        const k = Math.max(1, ACROSS.findIndex((at) => at >= side));
        const t = (side - ACROSS[k - 1]!) / (ACROSS[k]! - ACROSS[k - 1]!);
        return row.lid[k - 1]![1] * (1 - t) + row.lid[k]![1] * t;
      };
      if (under) {
        const fall = (row.y - other.y) / size;
        const ahead = (side: number): P3 => [row.x + row.rx * side + normal[0] * APRON, row.y + fall * APRON - 0.07, row.z + row.rz * side + normal[2] * APRON];
        this.quad(row.at(-BORE * 2, row.y - 0.03), row.at(BORE * 2, row.y - 0.03), ahead(BORE * 2), ahead(-BORE * 2), [0, 1, 0], ASPHALT);
      }
      const stops = [-16, -8, -BORE, 0, BORE, 8, 16];
      for (let k = 1; k < stops.length; k++) {
        const [a, b] = [stops[k - 1]!, stops[k]!];
        const foot = Math.abs(a + b) / 2 < BORE ? row.y + VAULT : row.y - 0.5;
        this.quad(row.at(a, foot), row.at(b, foot), row.at(b, Math.max(foot, top(b) + 0.3)), row.at(a, Math.max(foot, top(a) + 0.3)), normal, CONCRETE);
      }
    }
  }

  /** Von setDecks befüllt. */
  private others: readonly Deck[] = [];
  private fills: readonly Fill[] = [];
  setDecks(decks: readonly Deck[], fills: readonly Fill[]): void {
    this.others = decks;
    this.fills = fills;
    const down = ([x, y, z]: readonly [number, number, number], by: number): P3 => [x, y - by, z];
    for (const [a, b, c, d] of fills) {
      this.at(a[0], a[2]);
      this.quad(down(a, 0.03), down(b, 0.03), down(c, 0.03), down(d, 0.03), [0, 1, 0], CONCRETE);
      this.quad(down(a, 0.6), down(b, 0.6), down(c, 0.6), down(d, 0.6), [0, -1, 0], UNDER);
    }
  }

  private covered(x: number, z: number, own: Deck['line'], width: number): boolean {
    if (this.fills.some((corners) => corners.some(([u, , v]) => Math.hypot(u - x, v - z) < 1.8))) return true;
    return this.others.some(({ line, width: wide }) => {
      if (line === own) return false;
      for (let index = 1; index < line.length; index++) {
        const [a, b] = [line[index - 1]!, line[index]!];
        const size = (b[0] - a[0]) ** 2 + (b[2] - a[2]) ** 2 || 1;
        const t = Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (z - a[2]) * (b[2] - a[2])) / size));
        if (Math.hypot(a[0] + (b[0] - a[0]) * t - x, a[2] + (b[2] - a[2]) * t - z) < wide / 2 + 1 + Math.min(1, width * 0.05)) return true;
      }
      return false;
    });
  }

  railing(points: readonly P3[], high: number, skip: (x: number, z: number, y: number) => boolean = () => false): void {
    for (let index = 1; index < points.length; index++) {
      const [a, b] = [points[index - 1]!, points[index]!];
      if (skip((a[0] + b[0]) / 2, (a[2] + b[2]) / 2, (a[1] + b[1]) / 2)) continue;
      this.at((a[0] + b[0]) / 2, (a[2] + b[2]) / 2);
      for (const share of [0.45, 1]) this.beam([a[0], a[1] + high * share, a[2]], [b[0], b[1] + high * share, b[2]], share === 1 ? 0.045 : 0.025, STEEL);
      const pieces = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[2] - a[2]) / 2));
      for (let piece = 0; piece < pieces; piece++) {
        const t = piece / pieces;
        const [x, y, z] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
        this.post(x, z, y, y + high, 0.03, STEEL);
      }
    }
  }

  wall(line: readonly P3[], high: number): void {
    for (let index = 1; index < line.length; index++) {
      const [[ax, ya, az], [bx, yb, bz]] = [line[index - 1]!, line[index]!];
      const [a, b] = [[ax, az], [bx, bz]] as const;
      this.at((ax + bx) / 2, (az + bz) / 2);
      const size = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const [nx, nz] = [((b[1] - a[1]) / size) * 0.14, (-(b[0] - a[0]) / size) * 0.14];
      for (const side of [1, -1]) {
        this.quad([a[0] + nx * side, ya - 0.4, a[1] + nz * side], [b[0] + nx * side, yb - 0.4, b[1] + nz * side], [b[0] + nx * side, yb + high, b[1] + nz * side], [a[0] + nx * side, ya + high, a[1] + nz * side], [(nx * side) / 0.14, 0, (nz * side) / 0.14], CONCRETE);
      }
      this.quad([a[0] - nx, ya + high, a[1] - nz], [b[0] - nx, yb + high, b[1] - nz], [b[0] + nx, yb + high, b[1] + nz], [a[0] + nx, ya + high, a[1] + nz], [0, 1, 0], CONCRETE);
    }
  }

  /** Bordstein am Rand der Fahrbahn. side = 1: Die Fahrbahn liegt links der Linie. */
  kerb(line: readonly Point2[], side: 1 | -1): void {
    const [up, wide] = [0.075, 0.16];
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (size < 0.05) continue;
      const [nx, nz] = [(-(b[1] - a[1]) / size) * side, ((b[0] - a[0]) / size) * side];
      this.at((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
      const [ya, yb] = [this.heightAt(...a), this.heightAt(...b)];
      const middle: Point2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      if (size > 1.5 && Math.abs(this.heightAt(...middle) - (ya + yb) / 2) > 0.04) {
        // Der Boden wölbt sich dazwischen: in kürzeren Stücken folgen
        this.kerb([a, middle, b], side);
        continue;
      }
      // Am Tunnelportal springt der Boden auf den Berg.
      if (Math.abs(ya - yb) > size * 0.3) continue;
      const at = ([x, z]: Point2, y: number, out: number): P3 => [x + nx * out, y, z + nz * out];
      this.quad(at(a, ya - 0.1, 0), at(b, yb - 0.1, 0), at(b, yb + up, 0.02), at(a, ya + up, 0.02), [-nx, 0.1, -nz], KERB_SIDE);
      this.quad(at(a, ya + up, 0.02), at(b, yb + up, 0.02), at(b, yb + up, wide), at(a, ya + up, wide), [0, 1, 0], KERB);
      // Zum Gehweg hin läuft er flach aus: Dort liegt der Boden auf gleicher Höhe.
      this.quad(at(a, ya + up, wide), at(b, yb + up, wide), at(b, yb - 0.02, wide + 0.35), at(a, ya - 0.02, wide + 0.35), [nx * 0.15, 0.98, nz * 0.15], SLAB);
    }
  }

  private post(x: number, z: number, low: number, high: number, half: number, color: Rgb): void {
    for (const [nx, nz] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      const [cx, cz, tx, tz] = [x + nx * half, z + nz * half, -nz * half, nx * half];
      this.quad([cx - tx, low, cz - tz], [cx + tx, low, cz + tz], [cx + tx, high, cz + tz], [cx - tx, high, cz - tz], [nx, 0, nz], color);
    }
  }

  /** Rundes Rohr mit sechs Seiten. */
  private tube(x: number, z: number, low: number, high: number, foot: number, tip: number, color: Rgb): void {
    for (let i = 0; i < 6; i++) {
      const [a, b] = [(i / 3) * Math.PI, ((i + 1) / 3) * Math.PI];
      const at = (angle: number, radius: number, y: number): P3 => [x + Math.cos(angle) * radius, y, z + Math.sin(angle) * radius];
      this.quad(at(a, foot, low), at(b, foot, low), at(b, tip, high), at(a, tip, high), [Math.cos((a + b) / 2), 0, Math.sin((a + b) / 2)], color);
    }
  }

  /** Quader um seine Mitte, along = halbe Tiefe in Blickrichtung turn, across = halbe Breite. */
  private crate(x: number, z: number, low: number, high: number, turn: number, along: number, across: number, color: Rgb): void {
    const [fx, fz] = [Math.sin(turn), Math.cos(turn)];
    const at = (u: number, v: number, y: number): P3 => [x + fx * u * along + fz * v * across, y, z + fz * u * along - fx * v * across];
    for (const [u0, v0, u1, v1, nx, nz] of [[1, -1, 1, 1, fx, fz], [-1, -1, -1, 1, -fx, -fz], [-1, 1, 1, 1, fz, -fx], [-1, -1, 1, -1, -fz, fx]] as const) {
      this.quad(at(u0, v0, low), at(u1, v1, low), at(u1, v1, high), at(u0, v0, high), [nx, 0, nz], color);
    }
    this.quad(at(-1, -1, high), at(1, -1, high), at(1, 1, high), at(-1, 1, high), [0, 1, 0], color);
    this.quad(at(-1, -1, low), at(1, -1, low), at(1, 1, low), at(-1, 1, low), [0, -1, 0], color);
  }

  /** Laterne, Ampel, Mast eines Schilds oder Haltestelle. */
  furnish({ kind, x, y, z, turn, high = 5.6, look = [], roof = false }: Furniture): void {
    this.at(x, z);
    const [fx, fz] = [Math.sin(turn), Math.cos(turn)];
    const foot = y - 0.3;
    if (kind === 'laterne') {
      this.tube(x, z, foot, y + 0.9, 0.09, 0.085, POLE);
      this.tube(x, z, y + 0.9, y + high, 0.06, 0.04, POLE);
      if (high < 5) {
        this.tube(x, z, y + high - 0.05, y + high + 0.4, 0.1, 0.2, LANTERN);
        this.tube(x, z, y + high + 0.4, y + high + 0.52, 0.24, 0.05, POLE);
        return;
      }
      const arm = high > 7 ? 1.7 : 0.7;
      this.beam([x, y + high - 0.04, z], [x + fx * arm, y + high + 0.12, z + fz * arm], 0.035, POLE);
      this.crate(x + fx * (arm + 0.25), z + fz * (arm + 0.25), y + high + 0.06, y + high + 0.18, turn, 0.36, 0.13, ZINC);
      return;
    }
    if (kind === 'ampel') {
      this.tube(x, z, foot, y + 3.25, 0.07, 0.07, POLE);
      this.crate(x + fx * 0.14, z + fz * 0.14, y + 2.3, y + 3.3, turn, 0.12, 0.17, HOUSING);
      for (const [index, light] of (['rot', 'gelb', 'gruen'] as const).entries()) {
        const middle = y + 3.12 - index * 0.32;
        const on = look[0] === light;
        const ring = Array.from({ length: 8 }, (_, i): P3 => {
          const [u, v] = [Math.cos((i / 4) * Math.PI) * 0.105, Math.sin((i / 4) * Math.PI) * 0.105];
          return [x + fx * 0.27 + fz * u, middle + v, z + fz * 0.27 - fx * u];
        });
        for (let i = 2; i < 8; i++) this.triangle(ring[0]!, ring[i - 1]!, ring[i]!, [fx, 0, fz], (on ? LIGHTS : UNLIT)[light]);
      }
      return;
    }
    // Die Tafeln an Schildern und Haltestellen kommen aus comic/kleinzeug.ts.
    this.tube(x, z, foot, y + (kind === 'halt' ? 2.9 : 2.75), 0.035, 0.035, ZINC);
    if (kind !== 'halt') return;
    this.crate(x, z, y + 1.05, y + 1.65, turn, 0.04, 0.2, CORNICE);
    if (!roof) return;
    // Wartehäuschen hinter dem Schild, offen zur Straße
    const place = (back: number, side: number): readonly [number, number] => [x - fx * (0.9 + back) + fz * side, z - fz * (0.9 + back) - fx * side];
    this.crate(...place(0.7, 0), y + 2.35, y + 2.47, turn, 0.8, 2.1, HOUSING);
    for (const side of [-1.95, 1.95]) {
      this.crate(...place(1.35, side), foot, y + 2.35, turn, 0.04, 0.04, HOUSING);
      this.crate(...place(0.95, side), y + 0.3, y + 2.1, turn, 0.42, 0.015, PANE);
    }
    this.crate(...place(1.38, 0), y + 0.3, y + 2.1, turn, 0.015, 1.9, PANE);
    this.crate(...place(1.1, 0.3), y + 0.42, y + 0.48, turn, 0.18, 0.9, BENCH);
    for (const side of [-0.4, 1]) this.crate(...place(1.1, side), foot, y + 0.42, turn, 0.14, 0.03, HOUSING);
  }

  /** Holm: oben und an beiden Seiten. */
  private beam(a: P3, b: P3, half: number, color: Rgb): void {
    const size = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    const [nx, nz] = [((b[2] - a[2]) / size) * half, (-(b[0] - a[0]) / size) * half];
    const at = ([x, y, z]: P3, side: number, up: number): P3 => [x + nx * side, y + up * half, z + nz * side];
    this.quad(at(a, -1, 1), at(b, -1, 1), at(b, 1, 1), at(a, 1, 1), [0, 1, 0], color);
    for (const side of [-1, 1]) this.quad(at(a, side, -1), at(b, side, -1), at(b, side, 1), at(a, side, 1), [(nx * side) / half, 0, (nz * side) / half], color);
  }

  build(): CityPart[] {
    const corner = [this.bx * BLOCK, 0, this.bz * BLOCK];
    return [...this.parts.values()].filter(({ positions }) => positions.length > 0).map((part) => {
      const positions = Float32Array.from(part.positions, (value, at) => value - corner[at % 3]!);
      const count = positions.length / 3;
      const [normals, colors] = [new Int8Array(count * 4), new Uint8Array(count * 4)];
      const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
      for (let at = 0; at < count; at++) {
        for (let axis = 0; axis < 3; axis++) {
          const value = positions[at * 3 + axis]!;
          if (value < low[axis]!) low[axis] = value;
          if (value > high[axis]!) high[axis] = value;
          normals[at * 4 + axis] = Math.round(Math.max(-1, Math.min(1, part.normals[at * 3 + axis]!)) * 127);
          colors[at * 4 + axis] = Math.round(Math.max(0, Math.min(1, part.colors[at * 3 + axis]!)) * 255);
        }
        colors[at * 4 + 3] = 255;
      }
      const middle = low.map((value, axis) => (value + high[axis]!) / 2) as [number, number, number];
      return { positions, normals, colors, center: middle, radius: Math.hypot(...high.map((value, axis) => value - middle[axis]!)) };
    });
  }
}

/** Umriss parallel verschoben, positiv nach außen. null, wenn er sich dabei überschlägt. */
export function offset(ring: readonly Point2[], by: number): Point2[] | null {
  const count = ring.length;
  const normals = ring.map((a, index) => {
    const b = ring[(index + 1) % count]!;
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
    return [(b[1] - a[1]) / size, -(b[0] - a[0]) / size] as const;
  });
  const result = ring.map((point, index): Point2 => {
    const [p, q] = [normals[(index + count - 1) % count]!, normals[index]!];
    const scale = by / Math.max(0.35, 1 + p[0] * q[0] + p[1] * q[1]);
    return [point[0] + (p[0] + q[0]) * scale, point[1] + (p[1] + q[1]) * scale];
  });
  for (let index = 0; index < count; index++) {
    const next = (index + 1) % count;
    const [a, b, c, d] = [ring[index]!, ring[next]!, result[index]!, result[next]!];
    if ((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) < 0) return null;
  }
  return result;
}

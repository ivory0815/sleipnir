import type { Bau } from '../../real/types';
import { klumpen, type Ball, type Chance } from './baeume';
import { kiste, rohr, type Place } from './bauten';
import { bank, pfosten } from './kleinzeug';
import { KIND, rgb, tone, type Netz, type P3, type Rgb } from './netz';

/* Was auf Feldern und am Wegrand steht, echt aus der Karte oder erfunden: Hochsitz, Strommast, Silo, Kreuz, Heuschober. */

const [WHITE, WOOD, DARK, STRAW, STONE, STEEL, RED, GREEN, WATER] = [0xfffaf0, 0xb87a4a, 0x35466e, 0xf6d05e, 0xcac6cf, 0xb4bfd0, 0xe8503f, 0x3fa65a, 0x49b8ee].map(rgb) as [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];
const SHIRTS = [0xff5d52, 0x5b8def, 0x74c94c, 0xa98bff].map(rgb);
const BLOOMS = [0xff7fa8, 0xffd23f, 0xff6b57, 0xffffff].map(rgb);

/** Höhe eines Strommasts und seiner Ausleger, halbe Breiten, m: [Gittermast, Holzmast]. */
const PYLON = { high: 27, arms: [[17, 5.5], [21.5, 4.4], [25.5, 3]] } as const;
const POLE = { high: 8.6, arms: [[7.9, 1.1]] } as const;
const mastOf = (size: number): { high: number; arms: readonly (readonly [up: number, out: number])[] } => (size > 1 ? PYLON : POLE);
/** Stellen, an denen Leitungen hängen: hoch und seitlich, m. */
export const seileOf = (size: number): (readonly [up: number, out: number])[] => mastOf(size).arms.flatMap(([up, out]) => [[up - 0.5, -out], [up - 0.5, out]] as const);

/** Durchhängende Seile zwischen zwei Masten. */
function seile(net: Netz, [a, b, sideA, sideB]: readonly P3[], size: number): void {
  const span = Math.hypot(b![0] - a![0], b![2] - a![2]) || 1;
  const [sag, half, parts] = [Math.min(size > 1 ? 5 : 0.9, span * 0.022), size > 1 ? 0.055 : 0.03, Math.max(3, Math.ceil(span / 32))];
  const [nx, nz] = [(b![2] - a![2]) / span, -(b![0] - a![0]) / span];
  for (const [up, out] of seileOf(size)) {
    const at = (t: number, off: number, rise: number): P3 => {
      const [x, y, z] = [0, 1, 2].map((axis) => (a![axis]! + sideA![axis]! * out) * (1 - t) + (b![axis]! + sideB![axis]! * out) * t) as unknown as P3;
      return [x + nx * off, y + up - 4 * sag * t * (1 - t) + rise, z + nz * off];
    };
    for (let i = 0; i < parts; i++) {
      const [s, t] = [i / parts, (i + 1) / parts];
      for (const face of [-1, 1]) {
        net.quad(at(s, 0, -half), at(t, 0, -half), at(t, 0, half), at(s, 0, half), [nx * face, 0, nz * face], DARK);
        net.quad(at(s, -half, 0), at(t, -half, 0), at(t, half, 0), at(s, half, 0), [0, face, 0], DARK);
      }
    }
  }
}

/** Satteldach über einem Rechteck, First quer (side). */
function dach(net: Netz, at: Place, half: number, deep: number, up: number, rise: number, color: Rgb): void {
  const [nx, nz] = [at(0, 0, 1), at(0, 0, 0)].map((p) => p[0]) as [number, number];
  const front: P3 = [nx - nz, 0, at(0, 0, 1)[2] - at(0, 0, 0)[2]];
  const long = Math.hypot(rise, deep);
  for (const face of [-1, 1]) {
    const n: P3 = [(front[0] * face * rise) / long, deep / long, (front[2] * face * rise) / long];
    net.quad(at(-half, up, face * deep), at(half, up, face * deep), at(half, up + rise, 0), at(-half, up + rise, 0), n, color);
    net.quad(at(-half, up - 0.05, face * deep), at(half, up - 0.05, face * deep), at(half, up + rise - 0.05, 0), at(-half, up + rise - 0.05, 0), [-n[0], -n[1], -n[2]], tone(color, 0.7));
  }
  for (const side of [-half * 0.96, half * 0.96]) {
    const n: P3 = [Math.sign(side) * (at(1, 0, 0)[0] - at(0, 0, 0)[0]), 0, Math.sign(side) * (at(1, 0, 0)[2] - at(0, 0, 0)[2])];
    net.triangle(at(side, up, -deep * 0.92), at(side, up, deep * 0.92), at(side, up + rise * 0.92, 0), n, tone(WOOD, 1.1));
  }
}

function ballen(net: Netz, at: Place, side: number, up: number, front: number): void {
  rohr(net, at(side - 0.6, up, front), at(side + 0.6, up, front), 0.7, 0.7, 11, STRAW, true);
  for (const off of [-0.28, 0.28]) rohr(net, at(side + off - 0.04, up, front), at(side + off + 0.04, up, front), 0.715, 0.715, 11, tone(STRAW, 0.82));
}

/** Baut ein Ding und liefert die Kugeln für seinen Schatten, wie bau; ohne net nur die. null = kennt dieses hier nicht. */
export function feldbau(net: Netz | null, { art, x, y, z, turn, size = 1, line }: Bau, at: Place, chance: Chance, spot: (side: number, front: number, high: number, radius: number) => Ball): Ball[] | null {
  const [fx, fz] = [Math.sin(turn), Math.cos(turn)];
  const row = (from: number, to: number, count: number, high: number, radius: number, front = 0): Ball[] => Array.from({ length: count }, (_, i) => spot(from + ((to - from) * i) / Math.max(1, count - 1), front, high, radius));
  switch (art) {
    case 'hochsitz': {
      if (net) {
        const wood = tone(WOOD, 0.86 + chance(1) * 0.2);
        for (const side of [-1, 1]) for (const front of [-1, 1]) rohr(net, at(side * 1.15, -0.2, front * 1.15), at(side * 0.75, 3.3, front * 0.75), 0.09, 0.07, 5, wood);
        for (const side of [-1, 1]) rohr(net, at(side * 1.05, 0.9, -1.05), at(side * 0.82, 2.7, 0.82), 0.045, 0.045, 4, wood);
        kiste(net, at, [-0.95, 0.95], [3.2, 3.35], [-0.95, 0.95], tone(wood, 0.85));
        kiste(net, at, [-0.9, 0.9], [3.35, 4.25], [-0.9, 0.9], wood);
        for (const side of [-0.84, 0.84]) for (const front of [-0.84, 0.84]) rohr(net, at(side, 4.2, front), at(side, 5.0, front), 0.05, 0.05, 4, wood);
        kiste(net, at, [-0.8, 0.8], [4.25, 4.95], [-0.86, -0.8], wood);
        kiste(net, at, [-1.15, 1.15], [4.98, 5.1], [-1.15, 1.25], chance(2) < 0.5 ? GREEN : tone(wood, 0.7));
        // Leiter
        for (const side of [-0.28, 0.28]) rohr(net, at(side, -0.1, 2.3), at(side, 3.4, 0.95), 0.04, 0.04, 4, wood);
        for (let i = 1; i < 9; i++) rohr(net, at(-0.28, i * 0.38, 2.3 - i * 0.147), at(0.28, i * 0.38, 2.3 - i * 0.147), 0.03, 0.03, 3, wood);
      }
      return [spot(0, 0, 4.1, 1.15), spot(0, 0, 2.6, 0.5), spot(0, 0, 1.2, 0.35)];
    }
    case 'strommast': {
      const { high, arms } = mastOf(size);
      if (net && size > 1) {
        // Vier Eckstiele, nach oben schmaler, mit Kreuzen dazwischen
        const wide = (up: number): number => 2.1 - (up / high) * 1.75;
        for (const side of [-1, 1]) for (const front of [-1, 1]) rohr(net, at(side * wide(0), -0.5, front * wide(0)), at(side * wide(high), high, front * wide(high)), 0.13, 0.09, 4, STEEL);
        for (let up = 0; up < high - 3; up += 4.4) for (const face of [0, 1, 2, 3]) {
          const [a, b] = [wide(up), wide(Math.min(high, up + 4.4))];
          const side = (out: number, along: number, level: number): P3 => (face < 2 ? at(along, level, face ? out : -out) : at(face === 2 ? out : -out, level, along));
          rohr(net, side(a, -a, up), side(b, b, up + 4.4), 0.06, 0.06, 3, STEEL);
          rohr(net, side(a, a, up), side(b, -b, up + 4.4), 0.06, 0.06, 3, STEEL);
        }
        for (const [up, out] of arms) for (const face of [-1, 1]) {
          rohr(net, at(0, up + 0.9, 0), at(face * out, up, 0), 0.12, 0.06, 4, STEEL);
          rohr(net, at(0, up, 0), at(face * out, up, 0), 0.1, 0.06, 4, STEEL);
          rohr(net, at(face * out, up, 0), at(face * out, up - 0.5, 0), 0.07, 0.07, 5, rgb(0x5fb3a8));
        }
      } else if (net) {
        rohr(net, at(0, -0.3, 0), at(0, high, 0), 0.15, 0.1, 7, WOOD, true);
        for (const [up, out] of arms) {
          kiste(net, at, [-out - 0.1, out + 0.1], [up - 0.62, up - 0.5], [-0.06, 0.06], tone(WOOD, 0.8));
          for (const face of [-1, 1]) rohr(net, at(face * out, up - 0.5, 0), at(face * out, up - 0.28, 0), 0.07, 0.05, 5, WHITE, true);
        }
      }
      return size > 1 ? arms.flatMap(([up, out]) => row(-out, out, 6, up, 0.35)) : [spot(0, 0, 7.4, 0.4)];
    }
    case 'leitung':
      if (net && line) seile(net, line, size);
      return [];
    case 'silo': {
      // size = Halbmesser aus der Karte
      const [r, high] = [Math.max(1.2, Math.min(9, size)), size > 4.5 ? 5.5 : 9];
      if (net) {
        rohr(net, at(0, -0.6, 0), at(0, high, 0), r, r, 16, size > 4.5 ? rgb(0x9fcfa8) : STEEL);
        rohr(net, at(0, high, 0), at(0, high + r * 0.45, 0), r * 1.03, 0.1, 16, size > 4.5 ? rgb(0x4d8f63) : tone(STEEL, 0.88));
        for (const up of [0.25, 0.5, 0.75]) rohr(net, at(0, high * up, 0), at(0, high * up + 0.12, 0), r * 1.02, r * 1.02, 16, tone(STEEL, 0.8));
        for (const side of [-0.25, 0.25]) rohr(net, at(side, 0, r + 0.12), at(side, high, r + 0.12), 0.04, 0.04, 4, DARK);
      }
      return [0.15, 0.4, 0.65, 0.9].map((up) => spot(0, 0, high * up, r));
    }
    case 'kreuz':
      if (net) {
        kiste(net, at, [-0.55, 0.55], [-0.2, 0.35], [-0.4, 0.4], STONE);
        kiste(net, at, [-0.38, 0.38], [0.35, 0.75], [-0.28, 0.28], tone(STONE, 0.94));
        kiste(net, at, [-0.1, 0.1], [0.75, 3.1], [-0.08, 0.08], WOOD);
        kiste(net, at, [-0.72, 0.72], [2.25, 2.43], [-0.09, 0.09], WOOD);
        for (const side of [-1, 1]) for (let i = 0; i < 2; i++) klumpen(net, at(side * (0.42 + i * 0.2), 0.42, 0.42), [0.13, 0.13, 0.13], 0, BLOOMS[Math.floor(chance(i + side + 4) * 4)]!, undefined, 1, 0, 0, KIND.glatt);
      }
      return [spot(0, 0, 0.4, 0.5), spot(0, 0, 1.4, 0.16), spot(-0.45, 0, 2.3, 0.2), spot(0, 0, 2.4, 0.25), spot(0.45, 0, 2.3, 0.2)];
    case 'denkmal':
      if (net) {
        kiste(net, at, [-1.1, 1.1], [-0.3, 0.25], [-1.1, 1.1], STONE);
        kiste(net, at, [-0.8, 0.8], [0.25, 0.55], [-0.8, 0.8], tone(STONE, 0.95));
        if (size > 1) {
          rohr(net, at(0, 0.55, 0), at(0, 3.6, 0), 0.62, 0.36, 4, tone(STONE, 1.04));
          rohr(net, at(0, 3.6, 0), at(0, 4.1, 0), 0.36, 0.01, 4, tone(STONE, 1.04));
        } else klumpen(net, at(0, 1.05, 0), [0.75, 0.85, 0.5], 1, tone(STONE, 0.96), undefined, 1, 0, 0.3, KIND.stamm);
        kiste(net, at, [-0.3, 0.3], [0.85, 1.35], [0.4, 0.62], DARK);
      }
      return [spot(0, 0, 0.3, 1.1), spot(0, 0, 1, 0.7), ...(size > 1 ? [spot(0, 0, 2, 0.5), spot(0, 0, 3, 0.4)] : [])];
    case 'bank':
      if (net) bank(net, [x, y, z], fx, fz);
      return row(-0.7, 0.7, 5, 0.5, 0.26);
    case 'tisch':
      if (net) {
        kiste(net, at, [-0.95, 0.95], [0.7, 0.78], [-0.4, 0.4], WOOD);
        for (const front of [-0.75, 0.75]) kiste(net, at, [-0.95, 0.95], [0.42, 0.48], [front - 0.14, front + 0.14], WOOD);
        for (const side of [-0.65, 0.65]) for (const front of [-1, 1]) rohr(net, at(side, 0, front * 0.75), at(side, 0.72, front * 0.2), 0.05, 0.05, 4, tone(WOOD, 0.8));
      }
      return row(-0.7, 0.7, 4, 0.7, 0.42);
    case 'huette':
      if (net) {
        const wall = tone(WOOD, 1.08);
        kiste(net, at, [-1.7, 1.7], [-0.3, 2.1], [-1.25, -1.13], wall);
        for (const side of [-1.7, 1.58]) kiste(net, at, [side, side + 0.12], [-0.3, 2.1], [-1.25, 0.7], wall);
        for (const side of [-1.62, 1.62]) rohr(net, at(side, -0.2, 1.15), at(side, 2.15, 1.15), 0.08, 0.08, 5, tone(WOOD, 0.8));
        kiste(net, at, [-1.5, 1.5], [0.42, 0.5], [-1.1, -0.65], tone(WOOD, 0.85));
        dach(net, at, 2.05, 1.65, 2.1, 0.95, chance(1) < 0.5 ? RED : GREEN);
      }
      return [-1.2, 0, 1.2].flatMap((side) => [spot(side, -0.4, 0.9, 1.1), spot(side, 0, 2.3, 1.2)]);
    case 'brunnen':
      if (net) {
        rohr(net, at(0, -0.3, 0), at(0, 0.72, 0), 1.25, 1.2, 12, STONE);
        rohr(net, at(0, 0.72, 0), at(0, 0.7, 0), 1.24, 0.95, 12, tone(STONE, 1.08));
        rohr(net, at(0, 0.58, 0), at(0, 0.6, 0), 1.0, 0.01, 12, WATER);
        rohr(net, at(0, 0.4, 0), at(0, 1.75, 0), 0.2, 0.15, 8, tone(STONE, 0.92), true);
        klumpen(net, at(0, 1.85, 0), [0.26, 0.24, 0.26], 1, STONE, undefined, 1, 0, 0, KIND.glatt);
        for (const side of [-1, 1]) rohr(net, at(side * 0.15, 1.4, 0), at(side * 0.42, 1.34, 0), 0.04, 0.035, 5, DARK, true);
      }
      return [spot(0, 0, 0.4, 1.25), spot(0, 0, 1.4, 0.25)];
    case 'wegweiser':
      if (net) {
        pfosten(net, [x, y, z], 2.7, 0.05, STEEL, fx, fz);
        // Zwei bis drei Pfeile nach verschiedenen Seiten, ohne Namen
        for (let i = 0; i < 2 + Math.round(chance(1)); i++) {
          const [up, face] = [2.45 - i * 0.3, i % 2 ? -1 : 1];
          const board = (side: number, high: number, front: number): P3 => at(side * face, up + high, front);
          for (const side of [-1, 1]) {
            const n: P3 = [fx * side, 0, fz * side];
            net.quad(board(-0.1, -0.1, side * 0.065), board(0.75, -0.1, side * 0.065), board(0.75, 0.1, side * 0.065), board(-0.1, 0.1, side * 0.065), n, WHITE);
            net.triangle(board(0.75, -0.1, side * 0.065), board(0.92, 0, side * 0.065), board(0.75, 0.1, side * 0.065), n, i === 1 ? RED : GREEN);
            net.quad(board(0.05, -0.02, side * 0.07), board(0.55, -0.02, side * 0.07), board(0.55, 0.025, side * 0.07), board(0.05, 0.025, side * 0.07), n, i === 1 ? RED : GREEN);
          }
        }
      }
      return [spot(0.3, 0, 2.2, 0.2), spot(-0.3, 0, 2.1, 0.2), spot(0, 0, 1.2, 0.06)];
    case 'infotafel':
      if (net) {
        for (const side of [-0.75, 0.75]) pfosten(net, at(side, 0, 0), 1.95, 0.05, WOOD, fx, fz);
        kiste(net, at, [-0.72, 0.72], [0.85, 1.75], [-0.03, 0.03], WHITE);
        // Karte und ein paar Zeilen
        for (const side of [-1, 1]) {
          const n: P3 = [fx * side, 0, fz * side];
          const box = (s0: number, s1: number, u0: number, u1: number, color: Rgb): void => net.quad(at(s0 * side, u0, side * 0.04), at(s1 * side, u0, side * 0.04), at(s1 * side, u1, side * 0.04), at(s0 * side, u1, side * 0.04), n, color);
          box(-0.64, 0.02, 0.95, 1.65, rgb(0x9bd86a));
          box(-0.45, -0.3, 0.95, 1.65, WATER);
          for (let i = 0; i < 5; i++) box(0.12, 0.62 - (i % 3) * 0.1, 1.53 - i * 0.13, 1.59 - i * 0.13, i ? rgb(0x8f9bb5) : RED);
        }
        dach(net, at, 0.95, 0.35, 1.95, 0.25, tone(WOOD, 0.8));
      }
      return row(-0.6, 0.6, 5, 1.4, 0.4);
    case 'vogelscheuche':
      if (net) {
        const shirt = SHIRTS[Math.floor(chance(1) * 4)]!;
        rohr(net, at(0, -0.2, 0), at(0, 1.75, 0), 0.05, 0.05, 5, WOOD);
        rohr(net, at(-0.85, 1.4, 0), at(0.85, 1.4, 0), 0.04, 0.04, 4, WOOD, true);
        rohr(net, at(0, 0.72, 0), at(0, 1.5, 0), 0.34, 0.2, 8, shirt, true);
        for (const side of [-1, 1]) {
          rohr(net, at(side * 0.12, 1.42, 0), at(side * 0.68, 1.36, 0), 0.12, 0.14, 6, shirt, true);
          for (let i = 0; i < 3; i++) rohr(net, at(side * 0.68, 1.36, 0), at(side * 0.92, 1.3 + i * 0.06, (i - 1) * 0.08), 0.02, 0.012, 3, STRAW);
        }
        klumpen(net, at(0, 1.76, 0), [0.19, 0.21, 0.19], 1, STRAW, undefined, 1, 0, 0, KIND.glatt);
        rohr(net, at(0, 1.86, 0), at(0, 1.9, 0), 0.38, 0.36, 10, DARK, true);
        rohr(net, at(0, 1.88, 0), at(0, 2.2, 0), 0.2, 0.14, 8, DARK, true);
        for (const side of [-0.07, 0.07]) klumpen(net, at(side, 1.8, 0.17), [0.03, 0.035, 0.03], 0, DARK, undefined, 1, 0, 0, KIND.glatt);
      }
      return [...row(-0.7, 0.7, 6, 1.4, 0.14), spot(0, 0, 1.1, 0.3), spot(0, 0, 1.85, 0.28)];
    case 'heuschober':
      if (net) {
        for (const side of [-2.6, 2.6]) for (const front of [-1.7, 1.7]) rohr(net, at(side, -0.3, front), at(side, 2.9, front), 0.13, 0.13, 6, tone(WOOD, 0.85));
        dach(net, at, 3.2, 2.4, 2.8, 1.5, rgb(0xb5533c));
        for (const [side, up, front] of [[-1.7, 0.68, -0.7], [-0.3, 0.68, -0.7], [1.1, 0.68, -0.7], [-1, 1.85, -0.7], [0.5, 1.85, -0.7], [-1.7, 0.68, 0.8], [-0.2, 0.68, 0.8]] as const) ballen(net, at, side, up, front);
      }
      return [-2.4, -0.8, 0.8, 2.4].flatMap((side) => [spot(side, 0, 3.4, 1.5), spot(side, 0, 1.2, 1.2)]);
    case 'strohstapel':
      if (net) {
        for (const [front, up] of [[-1.42, 0.68], [0, 0.68], [1.42, 0.68], [-0.71, 1.9], [0.71, 1.9], [0, 3.1]] as const) for (const side of [-0.65, 0.65]) ballen(net, at, side, up, front);
      }
      return [[-1.3, 0.7], [0, 0.7], [1.3, 0.7], [-0.6, 1.9], [0.6, 1.9], [0, 3]].map(([front, high]) => spot(0, front!, high!, 1));
    case 'scheite':
      if (net) {
        for (const side of [-1.5, 1.5]) rohr(net, at(side, -0.2, 0), at(side, 1.55, 0), 0.07, 0.07, 5, tone(WOOD, 0.75));
        for (let r = 0; r < 5; r++) for (let c = 0; c < 10 - (r % 2); c++) rohr(net, at(-1.3 + c * 0.29 + (r % 2) * 0.145, 0.15 + r * 0.25, -0.4), at(-1.3 + c * 0.29 + (r % 2) * 0.145, 0.15 + r * 0.25, 0.4), 0.14, 0.14, 6, (c + r) % 3 ? rgb(0xf0c88c) : rgb(0xe0b070), true);
        kiste(net, at, [-1.7, 1.7], [1.5, 1.58], [-0.6, 0.6], GREEN);
      }
      return row(-1.4, 1.4, 6, 0.8, 0.6);
    case 'kuebel':
      if (net) {
        rohr(net, at(0, -0.1, 0), at(0, 0.5, 0), 0.42, 0.55, 10, rgb(0xd07a52));
        for (let i = 0; i < 6; i++) klumpen(net, at(Math.cos(i * 1.05) * 0.3, 0.62 + (i % 2) * 0.1, Math.sin(i * 1.05) * 0.3), [0.2, 0.18, 0.2], 0, i % 2 ? BLOOMS[Math.floor(chance(3) * 4)]! : rgb(0x5fbf45), undefined, 1, 0, 0, KIND.glatt);
      }
      return [spot(0, 0, 0.35, 0.5)];
    default:
      return null;
  }
}

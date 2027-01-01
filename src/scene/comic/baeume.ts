import { IcosahedronGeometry } from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import type { TreeKind } from '../../real/types';
import { KIND, rgb, tone, type Netz, type P3, type Rgb } from './netz';
import { SHADE } from './sonne';

/** Kugel, die einen Schatten wirft: Mitte, Höhe über dem Boden, Halbmesser. */
export type Ball = readonly [x: number, z: number, high: number, radius: number];
export type Chance = (salt: number) => number;

const ball = (detail: number): { points: P3[]; faces: number[] } => {
  const source = new IcosahedronGeometry(1, detail);
  for (const name of ['normal', 'uv']) source.deleteAttribute(name);
  const merged = mergeVertices(source, 1e-4);
  const at = merged.getAttribute('position');
  return { points: Array.from({ length: at.count }, (_, i): P3 => [at.getX(i), at.getY(i), at.getZ(i)]), faces: [...merged.index!.array] };
};
const BALLS = [ball(0), ball(1), ball(2), ball(3)] as const;

/** Runder Klumpen. knobs = Beulen, Anteil des Halbmessers. Die Normalen mischen Kugel und ganze Krone (heart): eine ruhige Schattenkante statt vieler. */
export function klumpen(net: Netz | null, [cx, cy, cz]: P3, [rx, ry, rz]: P3, detail: 0 | 1 | 2 | 3, color: Rgb, heart: P3 = [cx, cy, cz], light = 1, sway = 0, knobs = 0, kind: number = KIND.laub): void {
  if (!net) return;
  const { points, faces } = BALLS[detail];
  const at = points.map(([x, y, z]) => {
    const out = 1 + knobs * Math.sin(x * 5.1 + cx) * Math.sin(y * 4.7 + cz) * Math.sin(z * 5.3 + cx);
    const [px, py, pz] = [cx + x * rx * out, cy + y * ry * out, cz + z * rz * out];
    const [hx, hy, hz] = [px - heart[0], py - heart[1], pz - heart[2]];
    const far = Math.hypot(hx, hy, hz) || 1;
    const [nx, ny, nz] = [x * 0.55 + (hx / far) * 0.45, y * 0.55 + (hy / far) * 0.45, z * 0.55 + (hz / far) * 0.45];
    const size = Math.hypot(nx, ny, nz) || 1;
    return net.point([px, py, pz], [nx / size, ny / size, nz / size], tone(color, 0.94 + 0.1 * y), [sway, 0, kind, 0], light);
  });
  for (let i = 0; i < faces.length; i += 3) net.face(at[faces[i]!]!, at[faces[i + 1]!]!, at[faces[i + 2]!]!);
}

/** Kegelstumpf ohne Deckel. */
function kegel(net: Netz | null, [x, y, z]: P3, high: number, foot: number, tip: number, sides: number, color: Rgb, light: number): void {
  if (!net) return;
  const rise = (foot - tip) / Math.hypot(high, foot - tip);
  const flat = Math.sqrt(1 - rise * rise);
  const rows = Array.from({ length: sides }, (_, i) => {
    const [c, s] = [Math.cos((i / sides) * Math.PI * 2), Math.sin((i / sides) * Math.PI * 2)];
    const n: P3 = [c * flat, rise, s * flat];
    return [net.point([x + c * foot, y, z + s * foot], n, color, undefined, light), net.point([x + c * tip, y + high, z + s * tip], n, color, undefined, light)] as const;
  });
  rows.forEach(([a, b], i) => {
    const [c, d] = rows[(i + 1) % sides]!;
    net.face(a, b, c);
    net.face(c, b, d);
  });
}

const [BARK, WHITE, BLOSSOM] = [rgb(0xa56a43), rgb(0xf6f1e6), rgb(0xffa9c6)];
const OAK = [0x4fbf4a, 0x63c94c, 0x3fae52, 0x7bd04a].map(rgb);
const BIRCH = [0xa8dd4e, 0xbfe35a, 0x95d65a].map(rgb);
const HERBST = [0xff9d3c, 0xffc23f, 0xf2703f, 0xffd95a, 0xe8574a].map(rgb);
const PINE = [0x2f9d6a, 0x37a864].map(rgb);
const BUSH = [0x55bd55, 0x74cc4f, 0x46b066].map(rgb);

/** Je Stufe der Nähe (0 = fern): Feinheit der Krone, Zahl und Feinheit der Klumpen am Rand. */
const MITTEL = { crown: [0, 1, 1, 2], puffs: [0, 0, 3, 4], puff: [0, 0, 0, 1], knobs: 0 } as const;
const HOCH = { crown: [1, 1, 2, 2], puffs: [0, 3, 5, 5], puff: [0, 0, 1, 1], knobs: 0.1 } as const;

/**
 * Baum mit rundem Laub. near = Abstand zur Tour: Danach richtet sich, wie rund er ist. Liefert, was Schatten wirft; ohne net
 * nur das. weit = dieselbe Gestalt mit wenigen Dreiecken: So steht er, bis der Fahrer in der Nähe ist, und so wirft er Schatten.
 */
export function baum(net: Netz | null, [x, y, z]: P3, kind: TreeKind, size: number, near: number, chance: Chance, light: number, hoch = false, weit = false): Ball[] {
  const pick = (list: readonly Rgb[]): Rgb => list[Math.floor(chance(1) * list.length)]!;
  // 3 = am Weg, 2 = nah, 1 = runde Krone ohne Beiwerk, 0 = fern
  const { crown, puffs, puff, knobs } = hoch ? HOCH : MITTEL;
  const level = near < 13 ? 3 : near < 30 ? 2 : near < 75 ? 1 : 0;
  const turn = chance(2) * 6.28;
  const wide = size * (0.9 + chance(3) * 0.25);
  const sides = weit ? 4 : (hoch ? [4, 6, 8, 10] : [3, 4, 5, 7])[level]!;
  const at = (angle: number, out: number, up: number): P3 => [x + Math.cos(turn + angle) * out, y + up, z + Math.sin(turn + angle) * out];
  if (kind === 'bush') {
    const color = pick(BUSH);
    const r = 0.95 * wide;
    klumpen(net, [x, y + r * 0.45, z], [r, r * 0.8, r], weit ? 0 : hoch ? (level > 1 ? 2 : 1) : level > 1 ? 1 : 0, color, undefined, light, 0.02, knobs);
    if (hoch && level > 1) klumpen(net, at(2.4, r * 0.7, r * 0.25), [r * 0.5, r * 0.45, r * 0.5], weit ? 0 : 1, tone(color, 0.96), [x, y + r * 0.3, z], light, 0.02, knobs);
    if (level > 1) klumpen(net, at(0, r * 0.75, r * 0.3), [r * 0.62, r * 0.55, r * 0.62], weit ? 0 : hoch || level === 3 ? 1 : 0, tone(color, 1.05), [x, y + r * 0.3, z], light, 0.02, knobs);
    return [[x, z, r * 0.5, r]];
  }
  if (kind === 'pine') {
    const color = pick(PINE);
    const high = 6.6 * size;
    kegel(net, [x, y - 0.2, z], 1.6 * size, 0.24 * size, 0.2 * size, sides, BARK, light);
    const tiers = level === 0 ? 2 : 3;
    for (let i = 0; i < tiers; i++) {
      const share = i / tiers;
      kegel(net, [x, y + 1.1 * size + high * 0.72 * share, z], high * (level === 0 ? 0.6 : 0.42), 1.75 * wide * (1 - share * 0.6), 0.02, weit ? 7 : (hoch ? [6, 10, 14, 18] : [5, 6, 8, 12])[level]!, tone(color, 1 + i * 0.07), light);
    }
    return [0, 1, 2].map((i): Ball => [x, z, (1.8 + i * 1.8) * size, (1.5 - i * 0.42) * wide]);
  }
  const birch = kind === 'birch';
  const color = kind === 'herbst' ? pick(HERBST) : !birch && chance(5) < 0.06 ? BLOSSOM : pick(birch ? BIRCH : OAK);
  const trunk = (birch ? 2.6 : 2.3) * size;
  const r = (birch ? 1.45 : 2.05) * wide;
  const tall = birch ? 1.45 : 0.95;
  const middle: P3 = [x, y + trunk + r * tall * 0.72, z];
  kegel(net, [x, y - 0.2, z], trunk + 0.2 + r * 0.3, (birch ? 0.15 : 0.27) * size, (birch ? 0.1 : 0.17) * size, sides, birch ? WHITE : BARK, light);
  klumpen(net, middle, [r, r * tall, r], hoch && near > 130 ? 0 : weit ? 1 : crown[level]!, color, undefined, light, 0.05, knobs);
  const balls: Ball[] = [[x, z, middle[1] - y, r * (birch ? 1.1 : 1)]];
  // Kleinere Klumpen am Rand machen die Krone wolkig.
  const count = puffs[level]!;
  for (let i = 0; i < count; i++) {
    const s = r * (0.5 + 0.16 * chance(10 + i));
    const place = at((i / count) * 6.283, r * 0.72, trunk + r * tall * (0.42 + 0.6 * chance(20 + i)));
    klumpen(net, place, [s, s * 0.92, s], weit ? 0 : puff[level]!, tone(color, 0.97 + 0.08 * chance(30 + i)), middle, light, 0.05, knobs);
    balls.push([place[0], place[2], place[1] - y, s]);
  }
  return balls;
}

const [LOW, TIP, HEART] = [rgb(0x5fbf45), rgb(0xa5e35c), rgb(0xffd84a)];

/** Büschel aus drei Halmen, oder eine Blume. Beides kennt nur Sonne oder Schatten, keine Stufen. */
export function halm(net: Netz, [x, y, z]: P3, chance: Chance, sunny: boolean, flower: Rgb | null): void {
  const paint = (color: Rgb): Rgb => (sunny ? color : [color[0] * SHADE[0], color[1] * SHADE[1], color[2] * SHADE[2]]);
  const up: P3 = [0, 1, 0];
  const point = (p: P3, color: Rgb, sway: number): number => net.point(p, up, paint(color), [sway, p[1] - y, KIND.halm, 0]);
  const high = flower ? 0.3 : 0.2 + chance(1) * 0.16;
  const [half, out] = flower ? [0.02, 0] : [0.05, 0.13];
  for (let i = 0; i < (flower ? 1 : 3); i++) {
    const angle = chance(2) * 6.28 + i * 2.1;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const a = point([x - s * half, y - 0.02, z + c * half], LOW, 0);
    const b = point([x + s * half, y - 0.02, z - c * half], LOW, 0);
    const tip = point([x + c * out, y + high, z + s * out], TIP, 0.05);
    net.face(a, b, tip);
  }
  if (!flower) return;
  const middle = point([x, y + high + 0.03, z], HEART, 0.05);
  const ring = Array.from({ length: 6 }, (_, i) => point([x + Math.cos(i * 1.047) * 0.12, y + high + (i % 2) * 0.03, z + Math.sin(i * 1.047) * 0.12], flower, 0.05));
  ring.forEach((a, i) => net.face(middle, ring[(i + 1) % 6]!, a));
}

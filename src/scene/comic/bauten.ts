import { CanvasTexture, LinearMipmapLinearFilter, ShaderMaterial } from 'three';
import type { Bau } from '../../real/types';
import { klumpen, type Ball, type Chance } from './baeume';
import { feldbau } from './feldbauten';
import { pfosten, stein, zaun } from './kleinzeug';
import { KIND, netzOf, rgb, tone, type Netz, type NetzData, type P3, type Rgb } from './netz';
import { HAZE, vec3 } from './stil';

/* Tor, Tafeln, Zuschauer, Windräder, Ballons. Was auf Feldern steht, baut feldbauten.ts, was lebt, leben.ts. */

/** Alle Zeichen für Tor und Tafeln in einem Bild, je Zeile COLUMNS. */
const SIGNS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÜß0123456789-.,&/+()!?:\'"';
const [COLUMNS, ROWS, CELL] = [8, 8, 128] as const;

/** Schmale und breite Zeichen im Verhältnis zu den übrigen. */
const WIDTHS: Readonly<Record<string, number>> = { ' ': 0.5, I: 0.5, J: 0.85, L: 0.88, 1: 0.8, M: 1.2, W: 1.3, '.': 0.5, ',': 0.5, ':': 0.5, "'": 0.4, '!': 0.5, '-': 0.7, '(': 0.6, ')': 0.6 };

/** Großbuchstaben, die das Bild kennt. Akzente fallen weg, Unbekanntes wird zur Lücke. */
export function lettersOf(text: string): string {
  const known = (letter: string): boolean => letter === ' ' || SIGNS.includes(letter);
  return [...text.normalize('NFC')].map((letter) => (letter === 'ß' ? letter : letter.toUpperCase())).map((letter) => (known(letter) ? letter : (letter.normalize('NFD')[0] ?? ' '))).map((letter) => (known(letter) ? letter : ' ')).join('').replace(/ +/g, ' ').trim();
}

/** Sammelt die Buchstaben eines Blocks: ein Zeichenaufruf. */
export class Schrift {
  private readonly positions: number[] = [];
  private readonly uvs: number[] = [];

  constructor(private readonly ox: number, private readonly oz: number) {}

  /** Text um den Ort at, lesbar für jemanden, der der Blickrichtung (fx, fz) entgegensieht. wide = so breit darf er höchstens werden, m. */
  write(text: string, [x, y, z]: P3, fx: number, fz: number, high: number, wide: number, dark: boolean): void {
    const letters = lettersOf(text);
    const steps = [...letters].map((letter) => 0.66 * (WIDTHS[letter] ?? 1));
    const total = steps.reduce((sum, step) => sum + step, 0);
    const size = Math.min(high, wide / Math.max(1, total));
    let from = (-total / 2) * size;
    [...letters].forEach((letter, i) => {
      const index = SIGNS.indexOf(letter);
      const middle = from + (steps[i]! * size) / 2;
      from += steps[i]! * size;
      if (index < 0) return;
      const at = (u: number, v: number): void => {
        const side = middle + (u - 0.5) * size;
        // Rechts aus Sicht des Lesers
        this.positions.push(x + fz * side - this.ox, y + (v - 0.5) * size, z - fx * side - this.oz);
        this.uvs.push(((index % COLUMNS) + u) / COLUMNS + (dark ? 2 : 0), 1 - (Math.floor(index / COLUMNS) + 1 - v) / ROWS);
      };
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]] as const) at(u, v);
    });
  }

  build(): NetzData | null {
    if (this.positions.length === 0) return null;
    return netzOf([{ name: 'position', size: 3, array: new Float32Array(this.positions) }, { name: 'uv', size: 2, array: new Float32Array(this.uvs) }], Array.from({ length: this.positions.length / 3 }, (_, i) => i));
  }
}

export function schriftMaterial(): ShaderMaterial {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [COLUMNS * CELL, ROWS * CELL];
  const ink = canvas.getContext('2d')!;
  ink.fillRect(0, 0, canvas.width, canvas.height);
  ink.fillStyle = '#fff';
  ink.font = `900 ${CELL * 0.72}px "Arial Rounded MT Bold", "Avenir Next", Arial, sans-serif`;
  ink.textAlign = 'center';
  ink.textBaseline = 'middle';
  [...SIGNS].forEach((letter, i) => {
    const [x, y] = [(i % COLUMNS) * CELL, Math.floor(i / COLUMNS) * CELL];
    // Kein Umlautpunkt darf in die Nachbarzelle ragen.
    ink.save();
    ink.beginPath();
    ink.rect(x + 3, y + 3, CELL - 6, CELL - 6);
    ink.clip();
    ink.fillText(letter, x + CELL / 2, y + CELL * 0.56, CELL * 0.8);
    ink.restore();
  });
  const map = new CanvasTexture(canvas);
  map.minFilter = LinearMipmapLinearFilter;
  map.anisotropy = 4;
  return new ShaderMaterial({
    uniforms: { map: { value: map } }, alphaToCoverage: true,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying float vAway;
      void main() {
        vUv = uv;
        vec4 eye = modelViewMatrix * vec4(position, 1.0);
        vAway = length(eye.xyz);
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      varying vec2 vUv;
      varying float vAway;
      void main() {
        bool dark = vUv.x > 1.5;
        float ink = texture2D(map, vec2(dark ? vUv.x - 2.0 : vUv.x, vUv.y)).r;
        float cover = clamp((ink - 0.5) / max(fwidth(ink), 0.02) + 0.5, 0.0, 1.0);
        if (cover < 0.05) discard;
        vec3 color = dark ? vec3(0.13, 0.2, 0.36) : vec3(1.0, 0.99, 0.95);
        gl_FragColor = vec4(mix(color, ${vec3(HAZE)}, clamp((vAway - 130.0) / 510.0, 0.0, 1.0)), cover);
      }`,
  });
}

const [WHITE, WOOD, DARK, TEAL, SUN, STRAW, SKIN] = [0xfffaf0, 0xb87a4a, 0x35466e, 0x1f8a94, 0xffb52e, 0xf6d05e, 0xf2b48c].map(rgb) as [Rgb, Rgb, Rgb, Rgb, Rgb, Rgb, Rgb];
const SHIRTS = [0xff5d52, 0xffb52e, 0x2fb5b5, 0xfff6e4, 0x5b8def, 0x74c94c, 0xa98bff, 0xff7fa8].map(rgb);
const TROUSERS = [0x35466e, 0x5c6b8c, 0x7a5a48, 0x3d7f8f].map(rgb);
const HAIR = [0x5a3a28, 0x33293a, 0xb9783e, 0xf0c060].map(rgb);
const FLAGS = [0xff5d52, 0xffb52e, 0x2fb5b5, 0xa98bff].map(rgb);
const BALLOONS = [[0xff5d52, 0xfffaf0], [0xffb52e, 0x1f8a94], [0x5b8def, 0xffe066]].map((pair) => pair.map(rgb)) as [Rgb, Rgb][];

/** Quader. Ecken in Achsen: side nach rechts, front in Blickrichtung. */
export type Place = (side: number, up: number, front: number) => P3;
export function kiste(net: Netz, at: Place, [s0, s1]: readonly [number, number], [u0, u1]: readonly [number, number], [f0, f1]: readonly [number, number], color: Rgb): void {
  const middle = at((s0 + s1) / 2, (u0 + u1) / 2, (f0 + f1) / 2);
  const side = (a: P3, b: P3, c: P3, d: P3): void => {
    const face = [0, 1, 2].map((axis) => (a[axis]! + c[axis]!) / 2 - middle[axis]!);
    const long = Math.hypot(...face) || 1;
    net.quad(a, b, c, d, face.map((value) => value / long) as unknown as P3, color);
  };
  side(at(s0, u0, f0), at(s1, u0, f0), at(s1, u1, f0), at(s0, u1, f0));
  side(at(s0, u0, f1), at(s1, u0, f1), at(s1, u1, f1), at(s0, u1, f1));
  side(at(s0, u0, f0), at(s0, u0, f1), at(s0, u1, f1), at(s0, u1, f0));
  side(at(s1, u0, f0), at(s1, u0, f1), at(s1, u1, f1), at(s1, u1, f0));
  side(at(s0, u1, f0), at(s1, u1, f0), at(s1, u1, f1), at(s0, u1, f1));
  side(at(s0, u0, f0), at(s1, u0, f0), at(s1, u0, f1), at(s0, u0, f1));
}

/** Rohr zwischen zwei Punkten, wahlweise konisch. */
export function rohr(net: Netz, a: P3, b: P3, r0: number, r1: number, sides: number, color: Rgb, caps = false): void {
  const d = [0, 1, 2].map((axis) => b[axis]! - a[axis]!) as unknown as P3;
  const long = Math.hypot(...d) || 1;
  const [dx, dy, dz] = d.map((value) => value / long) as unknown as P3;
  // Zwei Achsen quer dazu
  const flat = Math.hypot(dx, dz);
  const u: P3 = flat > 0.01 ? [dz / flat, 0, -dx / flat] : [1, 0, 0];
  const v: P3 = [dy * u[2] - dz * u[1], dz * u[0] - dx * u[2], dx * u[1] - dy * u[0]];
  const ring = Array.from({ length: sides }, (_, i) => {
    const [c, s] = [Math.cos((i / sides) * Math.PI * 2), Math.sin((i / sides) * Math.PI * 2)];
    const n = [0, 1, 2].map((axis) => u[axis]! * c + v[axis]! * s) as unknown as P3;
    const at = (from: P3, r: number): P3 => [from[0] + n[0] * r, from[1] + n[1] * r, from[2] + n[2] * r];
    return { n, low: at(a, r0), high: at(b, r1) };
  });
  ring.forEach(({ n, low, high }, i) => {
    const next = ring[(i + 1) % sides]!;
    const mid = [0, 1, 2].map((axis) => (n[axis]! + next.n[axis]!) / 2) as unknown as P3;
    net.quad(low, next.low, next.high, high, mid, color);
    if (!caps) return;
    net.triangle(a, low, next.low, [-dx, -dy, -dz], tone(color, 0.94));
    net.triangle(b, high, next.high, [dx, dy, dz], tone(color, 0.94));
  });
}

function windrad(net: Netz, at: Place, fx: number, fz: number): void {
  rohr(net, at(0, -1, 0), at(0, 47, 0), 1.6, 0.8, 12, WHITE);
  kiste(net, at, [-1.1, 1.1], [45.8, 48.2], [-3, 2.4], WHITE);
  const hub = at(0, 47, 3.2);
  klumpen(net, hub, [1.3, 1.3, 1.1], 1, WHITE, undefined, 1, 0, 0, KIND.glatt);
  // Alle Ecken liegen in der Nabe; der Shader stellt sie in die Drehebene (stil.ts).
  const n: P3 = [fx, 0, fz];
  const blade = (angle: number, out: number, wide: number): number => net.point(hub, n, WHITE, [Math.sin(angle) * out + Math.cos(angle) * wide, Math.cos(angle) * out - Math.sin(angle) * wide, KIND.rotor, 0]);
  for (let i = 0; i < 3; i++) {
    const angle = (i / 3) * Math.PI * 2;
    const [a, b, c, d, tip] = [blade(angle, 0.6, -0.4), blade(angle, 0.6, 0.4), blade(angle, 5, 1.1), blade(angle, 5, -0.7), blade(angle, 22, 0)];
    for (const [p, q, r] of [[a, b, c], [a, c, d], [d, c, tip]] as const) {
      net.face(p, q, r);
      net.face(p, r, q);
    }
  }
}

function ballon(net: Netz, at: Place, [one, two]: readonly [Rgb, Rgb]): void {
  const profile = [[-9.6, 1.3], [-7, 3.1], [-4, 5.2], [-1, 6.7], [2, 7.2], [5, 6.3], [7, 4.3], [8.1, 2], [8.4, 0]] as const;
  const GORES = 16;
  const point = (level: number, gore: number): P3 => {
    const [up, r] = profile[level]!;
    const angle = (gore / GORES) * Math.PI * 2;
    return at(Math.cos(angle) * r, up, Math.sin(angle) * r);
  };
  const middle = at(0, 0, 0);
  for (let gore = 0; gore < GORES; gore++) {
    for (let level = 1; level < profile.length; level++) {
      const corners = [point(level - 1, gore), point(level - 1, gore + 1), point(level, gore + 1), point(level, gore)] as const;
      const face = [0, 1, 2].map((axis) => (corners[0][axis]! + corners[2][axis]!) / 2 - middle[axis]!);
      const long = Math.hypot(...face);
      net.quad(...corners, face.map((value) => value / long) as unknown as P3, gore % 2 ? one : two);
    }
  }
  kiste(net, at, [-0.8, 0.8], [-13.6, -12.4], [-0.8, 0.8], WOOD);
  for (const s of [-0.7, 0.7]) for (const f of [-0.7, 0.7]) rohr(net, at(s, -12.4, f), at(s * 1.5, -9.6, f * 1.5), 0.05, 0.05, 3, DARK);
}

function mensch(net: Netz, at: Place, size: number, chance: Chance): void {
  const pick = (list: readonly Rgb[], salt: number): Rgb => list[Math.floor(chance(salt) * list.length)]!;
  const [shirt, trousers, hair, skin] = [pick(SHIRTS, 1), pick(TROUSERS, 2), pick(HAIR, 3), tone(SKIN, 0.62 + chance(4) * 0.4)];
  const s = size;
  for (const side of [-0.1, 0.1]) {
    rohr(net, at(side * s, 0.02, 0), at(side * 0.9 * s, 0.84 * s, 0), 0.065 * s, 0.09 * s, 6, trousers);
    kiste(net, at, [(side - 0.06) * s, (side + 0.06) * s], [0, 0.08 * s], [-0.08 * s, 0.17 * s], WHITE);
  }
  rohr(net, at(0, 0.78 * s, 0), at(0, 1.4 * s, 0), 0.17 * s, 0.2 * s, 8, shirt, true);
  const mood = chance(5);
  for (const side of [-1, 1]) {
    const up = mood < 0.45 || (mood < 0.75 && side > 0);
    const [shoulder, elbow, hand] = [at(side * 0.22 * s, 1.34 * s, 0), up ? at(side * 0.4 * s, 1.52 * s, 0.05 * s) : at(side * 0.3 * s, 1.08 * s, 0.05 * s), up ? at(side * 0.36 * s, 1.84 * s, 0.1 * s) : at(side * 0.16 * s, 1.0 * s, 0.24 * s)];
    rohr(net, shoulder, elbow, 0.065 * s, 0.055 * s, 5, shirt, true);
    rohr(net, elbow, hand, 0.05 * s, 0.042 * s, 5, skin, true);
  }
  rohr(net, at(0, 1.38 * s, 0), at(0, 1.5 * s, 0.01), 0.06 * s, 0.06 * s, 5, skin);
  // Großer Kopf wie beim Fahrer
  klumpen(net, at(0, 1.62 * s, 0.01), [0.145 * s, 0.17 * s, 0.15 * s], 1, skin, undefined, 1, 0, 0, KIND.glatt);
  klumpen(net, at(0, 1.69 * s, -0.035 * s), [0.155 * s, 0.135 * s, 0.155 * s], 1, hair, undefined, 1, 0, 0, KIND.glatt);
}

function tor(net: Netz, schrift: Schrift, at: Place, fx: number, fz: number, title: string): void {
  for (const side of [-5.2, 5.2]) {
    kiste(net, at, [side - 0.55, side + 0.55], [-0.6, 0.45], [-0.55, 0.55], rgb(0xb7bccb));
    rohr(net, at(side, 0.4, 0), at(side, 7.2, 0), 0.24, 0.24, 8, SUN);
  }
  kiste(net, at, [-5.7, 5.7], [5.25, 7.35], [-0.24, 0.24], TEAL);
  for (const up of [5.12, 7.35]) kiste(net, at, [-5.85, 5.85], [up, up + 0.16], [-0.32, 0.32], SUN);
  // Beide Seiten beschriftet, gelesen wird gegen die Blickrichtung.
  for (const back of [-1, 1]) {
    schrift.write('Sleipnir', at(0, 6.72, back * 0.27), fx * back, fz * back, 1.35, 9, false);
    schrift.write(title, at(0, 5.75, back * 0.27), fx * back, fz * back, 0.86, 10.6, false);
  }
  // Schachbrett auf der Fahrbahn
  for (let row = 0; row < 3; row++) for (let column = 0; column < 16; column++) {
    const [s, f] = [(column - 8) * 0.4, (row - 1.5) * 0.4];
    net.quad(at(s, 0.03, f), at(s + 0.4, 0.03, f), at(s + 0.4, 0.03, f + 0.4), at(s, 0.03, f + 0.4), [0, 1, 0], (row + column) % 2 ? DARK : WHITE);
  }
}

function steg(net: Netz, at: Place): void {
  for (let i = 0; i < 46; i++) kiste(net, at, [-1, 1], [0.68, 0.76], [i * 0.5, i * 0.5 + 0.45], tone(WOOD, 0.94 + (i % 3) * 0.06));
  for (let i = 0; i < 6; i++) for (const side of [-1, 1]) rohr(net, at(side, -3.5, 0.3 + i * 4.4), at(side, 1.35, 0.3 + i * 4.4), 0.1, 0.1, 6, tone(WOOD, 0.8), true);
  // Ruderboot
  const boat = (side: number, up: number, front: number): P3 => at(2.7 + side, up, 16 + front);
  const rim = [[0, -2.1], [0.72, -1.2], [0.8, 0.3], [0, 2.3], [-0.8, 0.3], [-0.72, -1.2]] as const;
  rim.forEach(([s, f], i) => {
    const [u, g] = rim[(i + 1) % rim.length]!;
    const [a, b] = [boat(0, 0, 0), boat((s + u) / 2, 0, (f + g) / 2)];
    const long = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
    const n: P3 = [(b[0] - a[0]) / long, 0, (b[2] - a[2]) / long];
    net.quad(boat(s * 0.7, -0.2, f * 0.85), boat(u * 0.7, -0.2, g * 0.85), boat(u, 0.42, g), boat(s, 0.42, f), n, SHIRTS[0]!);
    net.quad(boat(s * 0.7, 0.05, f * 0.85), boat(u * 0.7, 0.05, g * 0.85), boat(u, 0.42, g), boat(s, 0.42, f), [-n[0], 0, -n[2]], WHITE);
    net.triangle(boat(0, 0.06, 0), boat(s * 0.75, 0.06, f * 0.88), boat(u * 0.75, 0.06, g * 0.88), [0, 1, 0], WOOD);
  });
  for (const front of [-0.8, 0.5]) kiste(net, boat, [-0.72, 0.72], [0.28, 0.34], [front - 0.14, front + 0.14], WOOD);
}

/** Baut ein Ding. Liefert Kugeln, die in den Boden gemalte Schatten werfen, wie bei baum; ohne net nur die. */
export function bau(net: Netz | null, schrift: Schrift | null, { art, x, y, z, turn, size = 1, text = '', line }: Bau): Ball[] {
  const [fx, fz] = [Math.sin(turn), Math.cos(turn)];
  const at: Place = (side, up, front) => [x + fz * side + fx * front, y + up, z - fx * side + fz * front];
  const chance: Chance = (salt) => { const value = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453; return value - Math.floor(value); };
  const spot = (side: number, front: number, high: number, radius: number): Ball => { const [u, , v] = at(side, 0, front); return [u, v, high, radius]; };
  switch (art) {
    case 'tor':
      if (net && schrift) tor(net, schrift, at, fx, fz, text);
      return Array.from({ length: 12 }, (_, i) => spot(-5.2 + i * 0.945, 0, 6.2, 0.75));
    case 'tafel': {
      const letters = lettersOf(text).length;
      const wide = Math.max(1.2, Math.min(4.2, letters * 0.29 + 0.4));
      // Die Tafel wächst von der Straße weg: Ihr Rand bleibt, wo ihr Fuß steht.
      const middle = (wide - 1.2) / 2;
      if (net) {
        for (const side of letters > 6 ? [middle - wide * 0.32, middle + wide * 0.32] : [middle]) pfosten(net, at(side, 0, -0.05), 1.7, 0.05, WOOD, fx, fz);
        kiste(net, at, [middle - wide / 2, middle + wide / 2], [1.25, 1.95], [-0.03, 0.03], WHITE);
        kiste(net, at, [middle - wide / 2 - 0.05, middle + wide / 2 + 0.05], [1.19, 2.01], [-0.05, -0.02], TEAL);
        schrift?.write(text, at(middle, 1.6, 0.05), fx, fz, 0.62, wide - 0.2, true);
      }
      // Kleine Kugeln nebeneinander: Eine große gäbe einen runden Schatten.
      const count = Math.ceil(wide / 0.4);
      return Array.from({ length: count }, (_, i) => spot(middle + ((i + 0.5) / count - 0.5) * (wide - 0.3), 0, 1.6, 0.34));
    }
    case 'zaun':
      if (net && line) zaun(net, line, size === 1);
      return [];
    case 'windrad':
      if (net) windrad(net, at, fx, fz);
      return [];
    case 'ballon':
      if (net) ballon(net, at, BALLOONS[size % BALLOONS.length]!);
      return [];
    case 'ballen':
      if (net) {
        rohr(net, at(-0.65, 0.68, 0), at(0.65, 0.68, 0), 0.72, 0.72, 12, STRAW, true);
        for (const side of [-0.3, 0.3]) rohr(net, at(side - 0.04, 0.68, 0), at(side + 0.04, 0.68, 0), 0.735, 0.735, 12, tone(STRAW, 0.82));
      }
      return [spot(0, 0, 0.7, 0.75)];
    case 'stamm':
      if (net) for (const [front, up] of [[-0.62, 0.28], [0, 0.28], [0.62, 0.28], [-0.31, 0.8], [0.31, 0.8], [0, 1.32]] as const) {
        rohr(net, at(-2.4, up, front), at(2.4, up, front), 0.3, 0.3, 8, rgb(0xa56a43));
        for (const end of [-1, 1]) rohr(net, at(end * 2.38, up, front), at(end * 2.41, up, front), 0.27, 0.27, 8, rgb(0xf4cf94), true);
      }
      return [-1.8, -0.6, 0.6, 1.8].map((side) => spot(side, 0, 0.6, 0.95));
    case 'mensch':
      if (net) mensch(net, at, size, chance);
      return [spot(0, 0, 0.5, 0.2), spot(0, 0, 1.1, 0.26), spot(0, 0, 1.62, 0.18)];
    case 'fahne':
      if (net) {
        rohr(net, at(0, -0.3, 0), at(0, 5.6, 0), 0.05, 0.04, 6, WHITE, true);
        const color = FLAGS[size % FLAGS.length]!;
        // Je weiter vom Mast, desto mehr bewegt sie der Wind.
        const point = (out: number, up: number): number => net.point(at(0, up, out), [fz, 0, -fx], color, [out * 0.12, 0, KIND.halm, 0]);
        for (let i = 0; i < 3; i++) {
          const [a, b, c, d] = [point(i * 0.32, 3.5 + i * 0.05), point((i + 1) * 0.32, 3.55 + i * 0.05), point((i + 1) * 0.32, 5.45 - i * 0.12), point(i * 0.32, 5.5 - i * 0.12)];
          for (const [p, q, r] of [[a, b, c], [a, c, d]] as const) {
            net.face(p, q, r);
            net.face(p, r, q);
          }
        }
      }
      return [spot(0, 0.4, 4.6, 0.6)];
    case 'fels':
      if (net) stein(net, [x, y, z], chance, 1, size);
      return [spot(0, 0, size * 0.3, size)];
    case 'steg':
      if (net) steg(net, at);
      return [];
    default:
      return feldbau(net, { art, x, y, z, turn, size, ...(line && { line }) }, at, chance, spot) ?? [];
  }
}

/** Schatten von Masten: Fuß, Höhe, Breite. */
export function mast({ art, x, z, size = 1 }: Bau): [x: number, z: number, high: number, wide: number] | null {
  return art === 'windrad' ? [x, z, 47, 2] : art === 'fahne' ? [x, z, 5.5, 0.1] : art === 'tafel' ? [x, z, 1.7, 0.1] : art === 'strommast' ? (size > 1 ? [x, z, 27, 0.5] : [x, z, 8.6, 0.16]) : null;
}

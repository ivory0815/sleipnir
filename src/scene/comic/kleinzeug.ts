import { BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, LinearMipmapLinearFilter, Mesh, ShaderMaterial } from 'three';
import { drawSigns, SIGN_LAYERS, signOf } from '../real/signs';
import { klumpen, type Chance } from './baeume';
import { KIND, netzOf, rgb, tone, type Netz, type NetzData, type P3, type Rgb } from './netz';
import type { Schatten } from './schatten';
import { HAZE, shared, vec3 } from './stil';

/* Kleine Dinge am Weg. Alles hier ist erfunden, bis auf die Schilder aus der Karte. */

const [LOW, TIP, PALE, HEART] = [rgb(0x58b840), rgb(0xa5e35c), rgb(0xc4ee78), rgb(0xffd84a)];
const UP: P3 = [0, 1, 0];

/** Grasbüschel aus gebogenen Halmen. Das Material zeigt beide Seiten, deshalb genügt eine Fläche je Halm. */
export function gras(net: Netz, [x, y, z]: P3, chance: Chance, light: number): void {
  const count = 4 + Math.floor(chance(1) * 3);
  const size = 0.75 + chance(2) * 0.6;
  for (let i = 0; i < count; i++) {
    const angle = chance(3) * 6.28 + i * 2.4;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const [high, out, half] = [(0.17 + chance(5 + i) * 0.17) * size, (0.05 + chance(9 + i) * 0.13) * size, 0.026 * size];
    const at = (o: number, h: number, w: number, color: Rgb, sway: number): number => net.point([x + c * (0.04 + o) - s * w, y + h, z + s * (0.04 + o) + c * w], UP, color, [sway, h, KIND.halm, 0], light);
    const [a, b] = [at(0, -0.02, -half, LOW, 0), at(0, -0.02, half, LOW, 0)];
    const [m, n] = [at(out * 0.4, high * 0.6, -half * 0.8, TIP, 0.02), at(out * 0.4, high * 0.6, half * 0.8, TIP, 0.02)];
    net.face(a, b, m);
    net.face(b, n, m);
    net.face(m, n, at(out, high, 0, PALE, 0.06));
  }
}

/** Blume mit fünf Blättern. */
export function blume(net: Netz, [x, y, z]: P3, chance: Chance, light: number, color: Rgb): void {
  const high = 0.2 + chance(1) * 0.2;
  const point = (p: P3, tint: Rgb, sway: number): number => net.point(p, UP, tint, [sway, p[1] - y, KIND.halm, 0], light);
  net.face(point([x - 0.012, y - 0.02, z], LOW, 0), point([x + 0.012, y - 0.02, z], LOW, 0), point([x, y + high, z], LOW, 0.05));
  const leaf = chance(2) * 6.28;
  net.face(point([x, y, z], LOW, 0), point([x + Math.cos(leaf) * 0.1, y + 0.09, z + Math.sin(leaf) * 0.1], TIP, 0.01), point([x + Math.cos(leaf + 0.5) * 0.05, y + 0.02, z + Math.sin(leaf + 0.5) * 0.05], LOW, 0));
  const [turn, r] = [chance(3) * 6.28, 0.085 + chance(4) * 0.045];
  // Etwas gekippt: Flach liegend wäre sie aus Radhöhe nur ein Strich.
  const [tx, tz] = [Math.cos(turn) * 0.55, Math.sin(turn) * 0.55];
  const at = (angle: number, radius: number, up: number): P3 => {
    const [u, v] = [Math.cos(angle) * radius, Math.sin(angle) * radius];
    return [x + u, y + high + up + u * tx + v * tz, z + v];
  };
  for (let i = 0; i < 5; i++) {
    const angle = turn + i * 1.2566;
    const a = point(at(angle, 0.01, 0), tone(color, 0.86), 0.05);
    const [b, c, d] = [point(at(angle - 0.5, r * 0.8, 0.012), color, 0.05), point(at(angle, r * 1.15, 0.006), color, 0.05), point(at(angle + 0.5, r * 0.8, 0.012), color, 0.05)];
    net.face(a, b, c);
    net.face(a, c, d);
  }
  const heart = [0, 2.1, 4.2].map((angle) => point(at(angle, r * 0.42, 0.02), HEART, 0.05));
  net.face(heart[0]!, heart[1]!, heart[2]!);
}

/** Halme je Feldfrucht: Höhe, m, Farbe unten, Stiel, Ähre oder Blüte und deren Länge und halbe Breite, m. */
export const HALME: Readonly<Record<string, readonly [high: number, low: Rgb, stem: Rgb, head: Rgb, long: number, half: number]>> = {
  weizen: [0.72, rgb(0xd9ac48), rgb(0xf0cb5c), rgb(0xffe48a), 0.22, 0.036],
  gerste: [0.66, rgb(0xcdb45e), rgb(0xe8d68a), rgb(0xfff1ba), 0.26, 0.036],
  raps: [0.95, rgb(0x6fa83c), rgb(0x9cc945), rgb(0xffe93f), 0.28, 0.1],
  mais: [1.65, rgb(0x3f8a3a), rgb(0x5fb04a), rgb(0xa9dc74), 0.7, 0.075],
  rueben: [0.32, rgb(0x3f8f45), rgb(0x63b552), rgb(0x86cf6a), 0.24, 0.075],
  kartoffeln: [0.4, rgb(0x357f44), rgb(0x58a858), rgb(0x7cc070), 0.24, 0.085],
  klee: [0.24, rgb(0x55a545), rgb(0x7ccb5e), rgb(0xf7b9de), 0.12, 0.05],
  phacelia: [0.55, rgb(0x6f9860), rgb(0x8bb07a), rgb(0xb7a2f6), 0.2, 0.06],
  mohn: [0.5, rgb(0x78b04a), rgb(0x9fd062), rgb(0xff6350), 0.16, 0.09],
};

/** Ein Büschel Feldfrucht, im Wind. */
export function feldhalme(net: Netz, [x, y, z]: P3, chance: Chance, light: number, crop: string, count: number): void {
  const [tall, low, stem, head, long, half] = HALME[crop]!;
  for (let i = 0; i < count; i++) {
    const angle = chance(3) * 6.28 + i * 2.2;
    const [c, s] = [Math.cos(angle), Math.sin(angle)];
    const [high, out] = [tall * (0.82 + chance(5 + i) * 0.3), 0.08 + chance(9 + i) * 0.16];
    const at = (o: number, h: number, w: number, color: Rgb): number => net.point([x + c * (0.06 + o) - s * w, y + h, z + s * (0.06 + o) + c * w], UP, color, [h * 0.09, h, KIND.halm, 0], light);
    const [a, b, m] = [at(0, -0.03, -0.028, low), at(0, -0.03, 0.028, low), at(out * 0.7, high - long, 0, stem)];
    const [p, q, tip] = [at(out * 0.85, high - long * 0.35, -half, head), at(out * 0.85, high - long * 0.35, half, head), at(out, high, 0, head)];
    net.face(a, b, m);
    net.face(m, p, tip);
    net.face(m, tip, q);
  }
}

/** Balken von a nach b mit rechteckigem Querschnitt, an den Enden offen. */
function balken(net: Netz, a: P3, b: P3, wide: number, high: number, color: Rgb): void {
  const size = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
  const [nx, nz] = [(b[2] - a[2]) / size, -(b[0] - a[0]) / size];
  const at = ([x, y, z]: P3, side: number, up: number): P3 => [x + nx * side * wide, y + up * high, z + nz * side * wide];
  for (const side of [-1, 1]) net.quad(at(a, side, -1), at(b, side, -1), at(b, side, 1), at(a, side, 1), [nx * side, 0, nz * side], color);
  for (const up of [-1, 1]) net.quad(at(a, -1, up), at(b, -1, up), at(b, 1, up), at(a, 1, up), [0, up, 0], color);
}

const SQUARE = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
/** Aufrechter Pfosten, quadratisch, mit Deckel. */
export function pfosten(net: Netz, [x, y, z]: P3, high: number, half: number, color: Rgb, dirX: number, dirZ: number): void {
  const corner = (i: number, up: number): P3 => {
    const [u, v] = SQUARE[i % 4]!;
    return [x + (dirX * u - dirZ * v) * half, y + up, z + (dirZ * u + dirX * v) * half];
  };
  for (let i = 0; i < 4; i++) {
    const [a, b] = [corner(i, -0.3), corner(i + 1, -0.3)];
    net.quad(a, b, corner(i + 1, high), corner(i, high), [((a[0] + b[0]) / 2 - x) / half, 0, ((a[2] + b[2]) / 2 - z) / half], color);
  }
  net.quad(corner(0, high), corner(1, high), corner(2, high), corner(3, high), UP, tone(color, 1.05));
}

const [PAINT, OAK, IRON] = [rgb(0xfff6e4), rgb(0xc98a55), rgb(0x4c5a7c)];

/** Zaun durch diese Punkte. white = weiß gestrichen mit Latten, sonst Koppelzaun mit zwei Holmen. */
export function zaun(net: Netz, line: readonly P3[], white: boolean): void {
  const color = white ? PAINT : OAK;
  line.forEach((a, i) => {
    const b = line[i + 1];
    const from = line[Math.max(0, i - 1)]!;
    const [dx, dz] = b ? [b[0] - a[0], b[2] - a[2]] : [a[0] - from[0], a[2] - from[2]];
    const size = Math.hypot(dx, dz) || 1;
    pfosten(net, a, white ? 0.95 : 1.1, white ? 0.045 : 0.065, color, dx / size, dz / size);
    if (!b) return;
    for (const up of white ? [0.3, 0.72] : [0.45, 0.9]) balken(net, [a[0], a[1] + up, a[2]], [b[0], b[1] + up, b[2]], 0.022, white ? 0.035 : 0.055, tone(color, 0.97));
    if (!white) return;
    const [nx, nz, ux, uz] = [dz / size, -dx / size, (dx / size) * 0.045, (dz / size) * 0.045];
    const count = Math.round(size / 0.24);
    for (let k = 1; k < count; k++) {
      const t = k / count;
      const [x, y, z] = [a[0] + dx * t, a[1] + (b[1] - a[1]) * t, a[2] + dz * t];
      for (const side of [-1, 1]) {
        const n: P3 = [nx * side, 0, nz * side];
        const at = (along: number, up: number): P3 => [x + ux * along + nx * side * 0.035, y + up, z + uz * along + nz * side * 0.035];
        net.quad(at(-1, 0.1), at(1, 0.1), at(1, 0.84), at(-1, 0.84), n, color);
        net.triangle(at(-1, 0.84), at(1, 0.84), at(0, 0.92), n, color);
      }
    }
  });
}

/** Parkbank. fx, fz = Blickrichtung. */
export function bank(net: Netz, [x, y, z]: P3, fx: number, fz: number): void {
  const at = (side: number, front: number, up: number): P3 => [x + fz * side + fx * front, y + up, z - fx * side + fz * front];
  for (const front of [-0.16, 0, 0.16]) balken(net, at(-0.85, front, 0.45), at(0.85, front, 0.45), 0.065, 0.025, OAK);
  for (const up of [0.68, 0.88]) balken(net, at(-0.85, -0.25, up), at(0.85, -0.25, up), 0.02, 0.07, OAK);
  for (const side of [-0.65, 0.65]) {
    pfosten(net, at(side, 0.14, 0), 0.42, 0.03, IRON, fx, fz);
    pfosten(net, at(side, -0.25, 0), 0.95, 0.03, IRON, fx, fz);
  }
}

const STONES = [0xb9bfd0, 0xcac6cf, 0xa9b3c6].map(rgb);
/** Findling. Gehört zu den Bäumen: Dort bekommt er denselben Rand. r = Halbmesser, m. */
export function stein(net: Netz, [x, y, z]: P3, chance: Chance, light: number, r = 0.16 + chance(1) * 0.26): void {
  klumpen(net, [x, y + r * 0.2, z], [r * 1.25, r * 0.75, r], 1, STONES[Math.floor(chance(2) * STONES.length)]!, undefined, light, 0, 0.35, KIND.stamm);
}

/** Tafeln an einem Ort; ohne post hängen sie an einem Mast, der schon steht (Haltestelle). */
export interface Schild { x: number; y: number; z: number; turn: number; look: string[]; post: boolean }
const ZINC = rgb(0xaeb8c8);
const LAYER = 256;

/** Verkehrsschilder: Masten ins Netz, alle Tafeln eines Blocks zusammen in einen Aufruf. ox, oz = Ecke des Blocks. */
export function schilder(list: readonly Schild[], fieldAt: (x: number, z: number) => Netz, ox: number, oz: number): NetzData | null {
  const [positions, normals, uvs]: [number[], number[], number[]] = [[], [], []];
  for (const { x, y, z, turn, look, post } of list) {
    const [fx, fz] = [Math.sin(turn), Math.cos(turn)];
    const net = fieldAt(x, z);
    if (post) pfosten(net, [x, y, z], 2.75, 0.035, ZINC, fx, fz);
    let top = y + 2.8;
    for (const name of look) {
      const sign = signOf(name);
      if (!sign) continue;
      const { outline, wide, high, layer, uv } = sign;
      const middle = top - high / 2;
      const at = ([u, v]: readonly [number, number], out: number): P3 => [x + fz * u * (wide / 2) + fx * out, middle + v * (high / 2), z - fx * u * (wide / 2) + fz * out];
      for (let i = 2; i < outline.length; i++) {
        const corners = [outline[0]!, outline[i - 1]!, outline[i]!];
        for (const corner of corners) {
          const [u, v] = uv(...corner);
          const [px, py, pz] = at(corner, 0.06);
          positions.push(px - ox, py, pz - oz);
          normals.push(fx, 0, fz);
          uvs.push((layer + u) / SIGN_LAYERS, 1 + v);
        }
        const [a, b, c] = corners.map((corner) => at(corner, 0.045)) as [P3, P3, P3];
        net.triangle(a, b, c, [-fx, 0, -fz], ZINC);
      }
      top -= high + 0.05;
    }
  }
  if (positions.length === 0) return null;
  return netzOf([
    { name: 'position', size: 3, array: new Float32Array(positions) },
    { name: 'normal', size: 3, array: new Float32Array(normals) },
    { name: 'uv', size: 2, array: new Float32Array(uvs) },
  ], Array.from({ length: positions.length / 3 }, (_, i) => i));
}

/** Material aller Tafeln. Die Bilder malt signs.ts. */
export function schildMaterial(hoch: Schatten | null): ShaderMaterial {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [LAYER * SIGN_LAYERS, LAYER];
  const ink = canvas.getContext('2d')!;
  for (let layer = 0; layer < SIGN_LAYERS; layer++) {
    ink.setTransform(1, 0, 0, 1, layer * LAYER, 0);
    drawSigns(ink, LAYER, layer);
  }
  const map = new CanvasTexture(canvas);
  map.minFilter = LinearMipmapLinearFilter;
  map.anisotropy = 8;
  return new ShaderMaterial({
    uniforms: { map: { value: map }, ...hoch?.uniforms }, side: DoubleSide,
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vAt;
      varying vec3 vN;
      varying float vAway;
      void main() {
        vUv = uv;
        vAt = (modelMatrix * vec4(position, 1.0)).xyz;
        vN = normal;
        vec4 eye = viewMatrix * vec4(vAt, 1.0);
        vAway = length(eye.xyz);
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      varying vec2 vUv;
      varying vec3 vAt;
      varying vec3 vN;
      varying float vAway;
      ${hoch ? hoch.glsl : ''}
      void main() {
        vec3 color = texture2D(map, vUv).rgb;
        color = clamp(mix(vec3(dot(color, vec3(0.33))), color, 1.3) * 1.12, 0.0, 1.0);
        ${hoch ? 'color *= mix(vec3(0.74, 0.79, 0.94), vec3(1.0), offen(vAt, vN, 1.0));' : ''}
        gl_FragColor = vec4(mix(color, ${vec3(HAZE)}, clamp((vAway - 130.0) / 510.0, 0.0, 1.0)), 1.0);
      }`,
  });
}

/** Blätter und Blüten im Wind: ein Aufruf, alles im Shader. Der Schwarm wandert mit der Kamera und schließt sich an den Rändern. */
export function luft(): Mesh {
  const COUNT = 70;
  const [seeds, corners, index]: [number[], number[], number[]] = [[], [], []];
  for (let i = 0; i < COUNT; i++) {
    const seed = [1, 2, 3].map((salt) => { const value = Math.sin(i * 12.9898 + salt * 78.233) * 43758.5453; return value - Math.floor(value); });
    for (const corner of [[-1, 0], [0, -0.5], [1, 0], [0, 0.5]] as const) {
      seeds.push(...seed);
      corners.push(...corner);
    }
    index.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4, i * 4 + 2, i * 4 + 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(seeds), 3));
  geometry.setAttribute('corner', new BufferAttribute(new Float32Array(corners), 2));
  geometry.setIndex(index);
  const mesh = new Mesh(geometry, new ShaderMaterial({
    uniforms: { time: shared.time }, side: DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec2 corner;
      uniform float time;
      varying vec3 vColor;
      void main() {
        const vec3 BOX = vec3(36.0, 7.0, 36.0);
        vec3 s = position;
        vec3 p = s * BOX + vec3(time * (0.9 + s.y * 0.6), -time * (0.35 + s.x * 0.3), time * (0.5 + s.z * 0.5));
        p.xz += vec2(sin(time * 1.3 + s.z * 40.0), cos(time * 1.1 + s.x * 40.0)) * 0.5;
        // Unterkante im Boden, Oberkante 4,5 m über der Kamera
        vec3 low = cameraPosition - vec3(18.0, 2.5, 18.0);
        p = low + mod(p - low, BOX);
        float a = time * (2.0 + s.x * 2.0) + s.y * 40.0, b = s.z * 6.28 + time * 0.7;
        vec3 u = vec3(cos(b), sin(a) * 0.5, sin(b)), v = vec3(-sin(b) * cos(a), sin(a), cos(b) * cos(a));
        p += (u * corner.x + v * corner.y) * (0.045 + s.y * 0.03);
        vColor = s.x < 0.45 ? vec3(0.62, 0.87, 0.33) : s.x < 0.75 ? vec3(1.0, 0.72, 0.82) : vec3(1.0, 0.84, 0.36);
        vec4 eye = viewMatrix * vec4(p, 1.0);
        // Dicht vor der Linse stört es nur.
        gl_Position = -eye.z < 2.2 ? vec4(0.0, 0.0, 2.0, 1.0) : projectionMatrix * eye;
      }`,
    fragmentShader: 'varying vec3 vColor;\nvoid main() { gl_FragColor = vec4(vColor, 1.0); }',
  }));
  mesh.frustumCulled = false;
  return mesh;
}

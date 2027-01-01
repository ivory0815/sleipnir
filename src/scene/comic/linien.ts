import { BackSide, DoubleSide, ShaderMaterial } from 'three';
import type { Point2 } from '../../real/types';
import { EXTRA, netzOf, type NetzData, type P3 } from './netz';
import { HAZE, shared, vec3, WIND } from './stil';

const INK = 'vec3(0.16, 0.2, 0.36)';
/** Halbe Breite im Bild in CSS-Pixeln. Ferne Striche werden dünner, sonst kleistern sie alles zu. */
const WIDTH = /* glsl */ `float strich(float away) { return 0.95 * clamp(38.0 / away, 0.3, 1.0); }`;

/** Kanten von Häusern als Striche fester Breite im Bild: zwei Dreiecke je Kante statt einer zweiten Hülle. */
export class Tinte {
  private readonly from: number[] = [];
  private readonly to: number[] = [];
  private readonly corner: number[] = [];
  private readonly index: number[] = [];

  /** ox, oz = Ecke des Blocks. */
  constructor(private readonly ox: number, private readonly oz: number) {}

  line(a: P3, b: P3): void {
    const at = this.corner.length / 2;
    for (const [end, side] of [[0, -1], [0, 1], [1, -1], [1, 1]] as const) {
      this.from.push(a[0] - this.ox, a[1], a[2] - this.oz);
      this.to.push(b[0] - this.ox, b[1], b[2] - this.oz);
      this.corner.push(end, side);
    }
    this.index.push(at, at + 1, at + 2, at + 2, at + 1, at + 3);
  }

  ring(ring: readonly Point2[], y: number): void {
    ring.forEach(([x, z], i) => {
      const [u, v] = ring[(i + 1) % ring.length]!;
      if (Math.hypot(u - x, v - z) > 0.05) this.line([x, y, z], [u, y, v]);
    });
  }

  /** Verbindet die Ecken zweier Umrisse. Wo die Wand fast gerade weiterläuft (runde Häuser), steht kein Strich. */
  corners(low: readonly Point2[], y0: number, high: readonly Point2[], y1: number): void {
    low.forEach(([x, z], i) => {
      const [[ax, az], [bx, bz]] = [low.at(i - 1)!, low[(i + 1) % low.length]!];
      const [ux, uz, vx, vz] = [x - ax, z - az, bx - x, bz - z];
      if (Math.abs(ux * vz - uz * vx) < 0.35 * Math.hypot(ux, uz) * Math.hypot(vx, vz)) return;
      const [u, v] = high[i]!;
      this.line([x, y0, z], [u, y1, v]);
    });
  }

  build(): NetzData | null {
    if (this.index.length === 0) return null;
    const data = netzOf([
      { name: 'position', size: 3, array: new Float32Array(this.from) },
      { name: 'to', size: 3, array: new Float32Array(this.to) },
      { name: 'corner', size: 2, array: Float32Array.from(this.corner) },
    ], this.index);
    // Die Umkugel kennt nur den Anfang jeder Kante.
    return { ...data, radius: data.radius + 60 };
  }
}

export function tinteMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { view: shared.view }, side: DoubleSide,
    vertexShader: /* glsl */ `
      attribute vec3 to;
      attribute vec2 corner;
      uniform vec2 view;
      varying float vAway;
      ${WIDTH}
      void main() {
        vec3 a = (modelViewMatrix * vec4(position, 1.0)).xyz, b = (modelViewMatrix * vec4(to, 1.0)).xyz;
        // Hinter der Kamera gibt es keinen Ort im Bild: bis kurz vor sie kürzen.
        const float FRONT = -0.4;
        if (a.z > FRONT && b.z > FRONT) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
        if (a.z > FRONT) a = mix(a, b, (a.z - FRONT) / (a.z - b.z));
        if (b.z > FRONT) b = mix(b, a, (b.z - FRONT) / (b.z - a.z));
        vec4 p = projectionMatrix * vec4(a, 1.0), q = projectionMatrix * vec4(b, 1.0);
        vec2 run = (q.xy / q.w - p.xy / p.w) * view;
        run = length(run) > 0.001 ? normalize(run) : vec2(1.0, 0.0);
        vec3 eye = corner.x > 0.5 ? b : a;
        vAway = length(eye);
        // Etwas vor die eigene Wand
        vec4 at = projectionMatrix * vec4(eye * (1.0 - 0.0015 - 0.03 / max(vAway, 1.0)), 1.0);
        vec2 off = vec2(-run.y, run.x) * corner.y + run * (corner.x * 2.0 - 1.0) * 0.7;
        at.xy += off * strich(vAway) * 2.0 / view * at.w;
        gl_Position = at;
      }`,
    fragmentShader: /* glsl */ `
      varying float vAway;
      void main() { gl_FragColor = vec4(mix(${INK}, ${vec3(HAZE)}, clamp((vAway - 30.0) / 260.0, 0.0, 0.9)), 1.0); }`,
  });
}

/** Rand um Bäume und Büsche: dasselbe Netz noch einmal, aufgeblasen und nur von hinten. */
export function randMaterial(): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { view: shared.view, time: shared.time }, side: BackSide,
    vertexShader: /* glsl */ `
      attribute vec4 color;
      attribute vec4 extra;
      uniform vec2 view;
      uniform float time;
      varying vec3 vColor;
      varying float vAway;
      ${WIDTH}
      ${WIND}
      void main() {
        vec3 p = (modelMatrix * vec4(position, 1.0)).xyz;
        // Wie in weltMaterial: Der Rand wiegt sich mit.
        p.xz += wind(p) * extra.x * ${EXTRA.toFixed(1)};
        vec4 eye = viewMatrix * vec4(p, 1.0);
        vAway = length(eye.xyz);
        eye.xyz += normalize(mat3(viewMatrix) * normal) * strich(vAway) * 4.0 * vAway / (view.y * projectionMatrix[1][1]);
        vColor = color.rgb;
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vColor;
      varying float vAway;
      void main() {
        // Dunkler Ton der eigenen Farbe statt Schwarz
        vec3 ink = mix(${INK}, vColor * vec3(0.26, 0.4, 0.5), 0.6);
        gl_FragColor = vec4(mix(ink, ${vec3(HAZE)}, clamp((vAway - 40.0) / 260.0, 0.0, 0.9)), 1.0);
      }`,
  });
}

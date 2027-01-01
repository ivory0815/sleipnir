import { BufferGeometry, Float32BufferAttribute, ShaderMaterial, CustomBlending, DoubleSide, OneFactor, OneMinusSrcAlphaFactor, SrcAlphaFactor, ZeroFactor, Vector3 } from 'three';

/*
 * Was sich am Rad schnell bewegt: Speichen, Bremsscheiben, Kette. Als Muster im Shader statt als Netz, denn nur
 * so lässt sich die Bewegungsunschärfe ausrechnen. Echte Speichen flimmern bei Tempo und drehen scheinbar rückwärts.
 */

/** Drehung und Verwischung im laufenden Bild, je Fahrer. */
export interface Motion {
  /** Drehwinkel der Räder und wie weit sie sich in einer Belichtung drehen, rad. */
  wheelTurn: { value: number };
  wheelBlur: { value: number };
  /** Dasselbe für die Kette, in Gliederpaaren. */
  chainShift: { value: number };
  chainBlur: { value: number };
}

export const createMotion = (): Motion => ({ wheelTurn: { value: 0 }, wheelBlur: { value: 0 }, chainShift: { value: 0 }, chainBlur: { value: 0 } });

/** Zwei Kettenglieder, m. */
export const CHAIN_PITCH = 0.0254;
/** Von hier bis dort sind Speichen zu sehen, m. */
const HUB_RADIUS = 0.026;
const RIM_RADIUS = 0.268;
const DISC_RADIUS = 0.08;
/** Bremsscheiben sitzen links. */
export const DISC_X = 0.043;
/** Je Seite, zur Hälfte nach vorn und nach hinten gekreuzt. */
const SPOKES = 14;

export const MOVING_VERTEX_HEAD = 'attribute vec4 pattern;\nvarying vec4 vPattern;';
export const MOVING_VERTEX = 'vPattern = pattern;';
/** moving(tone) liefert die Deckung und die Helligkeit. */
export const MOVING_FRAGMENT = /* glsl */ `
  varying vec4 vPattern;
  uniform float wheelTurn;
  uniform float wheelBlur;
  uniform float chainShift;
  uniform float chainBlur;
  /** Deckung eines Strichs der Breite wide im Abstand away, verwischt auf die Breite span. */
  float stroke(float away, float wide, float span) {
    return clamp((wide + span) * 0.5 - away, 0.0, min(wide, span)) / span;
  }
  /** count Speichen ringsum, um bend verdreht. */
  float spokes(float angle, float radius, float bend, float count, float wide, float pixel) {
    float pitch = 6.2831853 / count;
    float away = abs(fract((angle - bend) / pitch) - 0.5) * pitch * radius;
    float blurred = stroke(away, wide, wheelBlur * radius + pixel);
    // Überlappen sich die Spuren benachbarter Speichen, bleibt der Mittelwert.
    return mix(blurred, wide / (pitch * radius), smoothstep(0.5, 0.95, (wheelBlur * radius + pixel) / (pitch * radius)));
  }
  float moving(out float tone) {
    vec2 at = vPattern.xy;
    if (vPattern.z > 1.5) {
      // Kette: Außen- und Innenlaschen im Wechsel, Rollen dazwischen
      float link = fract(at.x - chainShift);
      float soft = fwidth(at.x) + chainBlur;
      float outer = clamp((0.25 - abs(link - 0.5)) / max(soft, 0.02) + 0.5, 0.0, 1.0);
      tone = mix(0.42, 1.0, mix(outer, 0.5, smoothstep(0.4, 1.0, soft)));
      return 1.0;
    }
    float radius = max(length(at), 0.001);
    vec2 round = at.yx * vec2(-1.0, 1.0) / radius;
    float pixel = abs(dot(dFdx(at), round)) + abs(dot(dFdy(at), round)) + 0.0002;
    float angle = atan(at.y, at.x) - wheelTurn;
    if (vPattern.z > 0.5) {
      // Bremsscheibe: sechs Arme, außen ein gelochter Ring
      tone = 1.15;
      float ring = smoothstep(0.0585, 0.0605, radius);
      float holes = spokes(angle, radius, 0.0, 24.0, 0.0055, pixel) * smoothstep(0.0055, 0.003, abs(radius - 0.069));
      return max(ring * (1.0 - holes * 0.8), spokes(angle, radius, radius * 9.0, 6.0, 0.008, pixel));
    }
    tone = 1.0;
    // Tangential eingespeicht: Jede Speiche läuft in festem Abstand an der Achse vorbei.
    float bend = acos(0.0235 / max(radius, 0.0236)) - ${Math.acos(0.0235 / RIM_RADIUS).toFixed(4)};
    float shift = vPattern.w > 0.0 ? 0.0 : ${(Math.PI / SPOKES).toFixed(5)};
    float near = max(spokes(angle, radius, shift + bend, ${(SPOKES / 2).toFixed(1)}, 0.0028, pixel), spokes(angle, radius, shift + 0.36 - bend, ${(SPOKES / 2).toFixed(1)}, 0.0028, pixel));
    // Ventil
    float valve = smoothstep(${(RIM_RADIUS - 0.045).toFixed(3)}, ${(RIM_RADIUS - 0.043).toFixed(3)}, radius) * spokes(angle, radius, 0.18, 1.0, 0.007, pixel);
    return clamp(near + valve, 0.0, 1.0);
  }`;

/** Einfarbig und ohne Licht, für den Geist. */
export function createGhostMotion(motion: Motion, color: { r: number; g: number; b: number }, opacity: { value: number }): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...motion, opacity, color: { value: color } },
    transparent: true, depthWrite: false, side: DoubleSide,
    // Alpha im Bildspeicher bleibt unberührt, dort steht das Leuchten.
    blending: CustomBlending, blendSrc: SrcAlphaFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
    vertexShader: /* glsl */ `
      ${MOVING_VERTEX_HEAD}
      void main() {
        ${MOVING_VERTEX}
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      ${MOVING_FRAGMENT}
      uniform vec3 color;
      uniform float opacity;
      void main() {
        float tone;
        float cover = moving(tone);
        gl_FragColor = vec4(color * (0.55 + 0.3 * tone), cover * opacity);
      }`,
  });
}

interface Sheet {
  positions: number[];
  normals: number[];
  patterns: number[];
}

type Corner = readonly [point: Vector3, normal: Vector3, pattern: readonly [number, number, number, number]];

/** Speichen und Scheiben beider Räder und die Kette in einem Netz. chain = geschlossene Linie um Kettenblatt, Ritzel und Röllchen. */
export function createMoving(hubs: readonly Vector3[], chain: readonly Vector3[]): BufferGeometry {
  const sheet: Sheet = { positions: [], normals: [], patterns: [] };
  const quad = (a: Corner, b: Corner, c: Corner, d: Corner): void => {
    for (const [point, normal, pattern] of [a, b, c, a, c, d]) {
      sheet.positions.push(...point.toArray());
      sheet.normals.push(...normal.toArray());
      sheet.patterns.push(...pattern);
    }
  };
  /** Kegelring um die Radachse, in der Mitte x = inside, am Rand x = outside. */
  const cone = (hub: Vector3, [near, inside]: readonly [number, number], [far, outside]: readonly [number, number], kind: number): void => {
    const sides = 28;
    const normal = new Vector3(Math.sign(inside), 0, 0);
    const corner = (step: number, radius: number, x: number): Corner => {
      const angle = (step / sides) * Math.PI * 2;
      const [y, z] = [Math.cos(angle) * radius, Math.sin(angle) * radius];
      return [new Vector3(hub.x + x, hub.y + y, hub.z + z), normal, [y, z, kind, Math.sign(inside)]];
    };
    for (let step = 0; step < sides; step++) quad(corner(step, near, inside), corner(step + 1, near, inside), corner(step + 1, far, outside), corner(step, far, outside));
  };
  for (const hub of hubs) {
    for (const side of [-1, 1]) cone(hub, [HUB_RADIUS, side * 0.03], [RIM_RADIUS, side * 0.004], 0);
    cone(hub, [0.02, DISC_X], [DISC_RADIUS, DISC_X], 1);
  }

  let length = 0;
  const lengths = chain.map((point, index) => (index === 0 ? 0 : (length += point.distanceTo(chain[index - 1]!))));
  length += chain.at(-1)!.distanceTo(chain[0]!);
  // Ganze Zahl von Gliederpaaren, sonst sitzt an der Nahtstelle ein halbes.
  const scale = Math.round(length / CHAIN_PITCH) / length;
  const count = chain.length;
  /** Senkrecht zum Verlauf, vom Umlauf weg nach außen. */
  const outward = chain.map((_, index) => {
    const run = new Vector3().subVectors(chain[(index + 1) % count]!, chain[(index + count - 1) % count]!).normalize();
    return new Vector3(0, -run.z, run.y);
  });
  for (let index = 0; index < count; index++) {
    const next = (index + 1) % count;
    const ends = [[chain[index]!, outward[index]!, lengths[index]! * scale], [chain[next]!, outward[next]!, (next === 0 ? length : lengths[next]!) * scale]] as const;
    const face = (from: readonly [x: number, out: number], to: readonly [x: number, out: number], normalOf: (out: Vector3) => Vector3): void => {
      const corners = ends.map(([point, out, along]) => [from, to].map(([x, lift]): Corner => [
        point.clone().addScaledVector(out, lift).add(new Vector3(x, 0, 0)), normalOf(out), [along, 0, 2, 0],
      ]));
      quad(corners[0]![0]!, corners[0]![1]!, corners[1]![1]!, corners[1]![0]!);
    };
    const [half, thick] = [0.0032, 0.0042];
    face([-half, thick], [half, thick], (out) => out);
    face([-half, -thick], [half, -thick], (out) => out.clone().negate());
    for (const side of [-1, 1]) face([side * half, -thick], [side * half, thick], () => new Vector3(side, 0, 0));
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(sheet.positions, 3));
  geometry.setAttribute('normal', new Float32BufferAttribute(sheet.normals, 3));
  geometry.setAttribute('pattern', new Float32BufferAttribute(sheet.patterns, 4));
  return geometry;
}

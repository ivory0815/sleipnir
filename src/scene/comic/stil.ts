import { BackSide, CanvasTexture, DoubleSide, FrontSide, LinearMipmapLinearFilter, RepeatWrapping, ShaderMaterial, Vector2, Vector3, type Texture } from 'three';
import { MOVING_FRAGMENT, MOVING_VERTEX, MOVING_VERTEX_HEAD, type Motion } from '../moving';
import { malKorn } from './muster';
import { EXTRA, KIND } from './netz';
import type { Schatten } from './schatten';
import { SHADE, SONNE } from './sonne';

/*
 * Der ganze Look: flache Farben in drei Helligkeitsstufen mit scharfer Kante, kühler Schatten, heller Dunst in der
 * Ferne. Gerechnet wird direkt in Bildschirmfarben, ohne Tonkurve und ohne Nachbearbeitung.
 */

/** Dunst am Horizont, zugleich die unterste Farbe des Himmels. */
export const HAZE = [0.8, 0.93, 0.99] as const;
export const vec3 = (list: readonly number[]): string => `vec3(${list.map((value) => value.toFixed(3)).join(', ')})`;

export const shared = { sun: { value: new Vector3(...SONNE) }, time: { value: 0 }, sunOnRider: { value: 1 }, view: { value: new Vector2(1180, 708) }, /** Fahrer in der gezeichneten Welt: Vor ihm fliegt und läuft davon, was scheu ist. */ rider: { value: new Vector3() } };

export const LIGHT = /* glsl */ `
  uniform vec3 sun;
  /** Drei Stufen. open: 1 = in der Sonne, 0 = im Schlagschatten. */
  vec3 stufen(vec3 n, float open, float wave) {
    float d = dot(n, sun) + wave;
    float w = fwidth(d) * 0.75 + 0.004;
    float lit = smoothstep(-w, w, d - 0.06) * open, high = smoothstep(-w, w, d - 0.58) * open;
    return mix(mix(${vec3(SHADE)}, vec3(0.93, 0.93, 0.95), lit), vec3(1.05, 1.04, 0.99), high);
  }`;
export const FOG = /* glsl */ `
  float dunst(float away) { float t = clamp((away - 130.0) / 510.0, 0.0, 1.0); return t * (0.55 + 0.45 * t * t); }`;

/** Der Ursprung der gezeichneten Welt rückt auf langen Touren um Vielfache davon nach, m. Alle Muster wiederholen sich darin, man sieht es nicht. */
export const SHIFT = 5000;
/** So oft schwingt ein Muster auf SHIFT Metern. */
const mal = (count: number): string => ((count * Math.PI * 2) / SHIFT).toFixed(9);
/** Laub und Gras wiegen sich. */
export const WIND = /* glsl */ `vec2 wind(vec3 p) { return vec2(sin(time * 1.4 + p.x * ${mal(278)} + p.z * ${mal(159)}), cos(time * 1.1 + p.z * ${mal(318)})); }`;

/** Wolkenschatten ziehen übers Land, nur auf Hoch. 1 = Sonne. */
const CLOUDS = /* glsl */ `
  vec3 wolken(vec2 at) {
    vec2 t = vec2(time * 0.028, time * 0.017);
    float v = sin(at.x * ${mal(15)} + t.x + sin(at.y * ${mal(20)} + t.y * 1.3) * 1.4) + sin(at.y * ${mal(14)} + t.y * 0.9 + sin(at.x * ${mal(11)} + t.x * 0.7 + 2.0) * 1.7);
    return mix(vec3(1.0), vec3(0.88, 0.93, 0.99), smoothstep(1.05, 1.3, v));
  }`;

/** Feine Körnung für die Nähe: rot = Steinchen, grün = Halme. Einmal für alle Böden. */
const korn: { value: Texture | null } = { value: null };
function kornOf(): typeof korn {
  if (korn.value) return korn;
  const map = new CanvasTexture(malKorn().canvas as HTMLCanvasElement);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.minFilter = LinearMipmapLinearFilter;
  map.anisotropy = 2;
  korn.value = map;
  return korn;
}

/**
 * Dicht vor der Kamera reicht die Schärfe der Bodenbilder nicht: Dort kommt Körnung dazu, auf Wiese Halme, sonst Steinchen. Zwei
 * Maßstäbe übereinander, damit sich nichts sichtbar wiederholt. Über alles, was wächst, laufen Böen.
 */
const STRUKTUR = /* glsl */ `
  uniform sampler2D korn;
  uniform float time;
  vec3 struktur(vec3 paint, vec2 at, float away) {
    // Weiter weg ist sie ausgeblendet: Dort spart sich die Grafikeinheit das Nachschlagen.
    if (away < 34.0) {
      float blades = smoothstep(0.04, 0.16, paint.g - max(paint.r, paint.b));
      vec2 fine = texture2D(korn, at * 0.3).rg + texture2D(korn, at.yx * 0.17).rg - 1.0;
      paint *= 1.0 + mix(fine.r * 0.3, fine.g * 0.3, blades) * (1.0 - smoothstep(9.0, 34.0, away));
    }
    if (away > 420.0) return paint;
    float grows = smoothstep(0.24, 0.34, paint.g - paint.b) * smoothstep(0.78, 0.83, paint.g / max(paint.r, 0.01));
    float gust = sin(at.x * ${mal(210)} + at.y * ${mal(120)} - time * 1.5 + sin(at.y * ${mal(75)} - at.x * ${mal(40)} + time * 0.5) * 1.6);
    return paint * (1.0 + grows * 0.09 * (smoothstep(0.45, 0.95, gust) - 0.35 * smoothstep(-0.4, -0.95, gust)) * (1.0 - smoothstep(180.0, 420.0, away)));
  }`;

/** Boden auf Hoch: Farbe aus der Textur, Schatten nah aus der Karte und fern aus dem Alpha-Bit. */
function bodenHoch(map: Texture | null, place: Vector3, { uniforms, glsl }: Schatten): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { map: { value: map }, place: { value: place }, korn: kornOf(), time: shared.time, ...uniforms },
    vertexShader: /* glsl */ `
      uniform vec3 place;
      varying vec2 vUv;
      varying vec3 vAt;
      varying float vAway;
      void main() {
        vUv = (position.xz - place.xy) / place.z;
        vAt = (modelMatrix * vec4(position, 1.0)).xyz;
        vec4 eye = viewMatrix * vec4(vAt, 1.0);
        vAway = length(eye.xyz);
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      varying vec2 vUv;
      varying vec3 vAt;
      varying float vAway;
      ${FOG}
      ${STRUKTUR}
      ${glsl}
      ${CLOUDS}
      void main() {
        vec4 paint = texture2D(map, vUv);
        float open = offen(vAt, vec3(0.0, 1.0, 0.0), smoothstep(0.3, 0.7, paint.a));
        vec3 color = struktur(paint.rgb, vAt.xz, vAway) * mix(${vec3(SHADE)}, vec3(1.0), open) * wolken(vAt.xz);
        gl_FragColor = vec4(mix(color, ${vec3(HAZE)}, dunst(vAway)), 1.0);
      }`,
  });
}

/** Boden: eine Textur, in der Farbe und Schatten schon stehen. place = Ecke der Kachel im Block und ihre Kantenlänge. */
export function bodenMaterial(map: Texture | null, place: Vector3, hoch: Schatten | null = null): ShaderMaterial {
  if (hoch) return bodenHoch(map, place, hoch);
  return new ShaderMaterial({
    uniforms: { map: { value: map }, place: { value: place }, korn: kornOf(), time: shared.time },
    vertexShader: /* glsl */ `
      uniform vec3 place;
      varying vec2 vUv;
      varying vec2 vOn;
      varying float vAway;
      void main() {
        vUv = (position.xz - place.xy) / place.z;
        vec4 at = modelMatrix * vec4(position, 1.0);
        vOn = at.xz;
        vec4 eye = viewMatrix * at;
        vAway = length(eye.xyz);
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D map;
      varying vec2 vUv;
      varying vec2 vOn;
      varying float vAway;
      ${FOG}
      ${STRUKTUR}
      void main() { gl_FragColor = vec4(mix(struktur(texture2D(map, vUv).rgb, vOn, vAway), ${vec3(HAZE)}, dunst(vAway)), 1.0); }`,
  });
}

/** Licht auf Hoch: Schlagschatten aus der Karte, dazu Blattbüschel als Tupfer auf dem Laub. */
const LIGHT_HIGH = /* glsl */ `
        vec3 n = normalize(vN);
        float open = offen(vAt, kind == ${KIND.halm} ? vec3(0.0, 1.0, 0.0) : n, vColor.a);
        vec3 light = kind == ${KIND.halm} ? mix(${vec3(SHADE)}, vec3(1.0), open) : stufen(n, open, leaves);
        light *= wolken(vAt.xz);
        if (kind == ${KIND.laub}) {
          // Kugeln in einem Raster, von der Krone angeschnitten
          vec3 g = vOwn * 2.3, cell = floor(g);
          vec3 r = fract(sin(vec3(dot(cell, vec3(127.1, 311.7, 74.7)), dot(cell, vec3(269.5, 183.3, 246.1)), dot(cell, vec3(113.5, 271.9, 124.6)))) * 43758.5453);
          float d = length((fract(g) - 0.3 - r * 0.4) * vec3(1.0, 1.7, 1.0));
          float soft = min(fwidth(d), 0.2) + 0.01;
          float dab = (1.0 - smoothstep(0.24 - soft, 0.24 + soft, d)) * (1.0 - smoothstep(35.0, 70.0, vAway));
          color *= mix(vec3(1.0), r.x > 0.45 ? vec3(1.13, 1.1, 0.95) : vec3(0.87, 0.93, 0.95), dab);
        }`;

/** Häuser, Bäume, Brücken, Gras: ein Material für alles, was steht. thin = Gras: Flächen ohne Rückseite, die bis zu diesem Abstand in den Boden sinken, m. */
export function weltMaterial(hoch: Schatten | null = null, thin: number | null = null): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { sun: shared.sun, time: shared.time, ...hoch?.uniforms },
    side: thin !== null ? DoubleSide : FrontSide,
    vertexShader: /* glsl */ `
      attribute vec4 color;
      attribute vec4 extra;
      uniform float time;
      varying vec3 vN;
      varying vec4 vColor;
      varying vec4 vExtra;
      varying float vAway;
      varying vec3 vAt;
      varying vec3 vOwn;
      ${WIND}
      void main() {
        vAt = (modelMatrix * vec4(position, 1.0)).xyz;
        vOwn = position;
        vec3 p = vAt;
        vExtra = extra * ${EXTRA.toFixed(1)};
        if (vExtra.z > ${(KIND.rotor - 0.5).toFixed(1)}) {
          float a = time * 1.1 + position.x, c = cos(a), s = sin(a);
          p += vec3(normal.z, 0.0, -normal.x) * (vExtra.x * c + vExtra.y * s) + vec3(0.0, vExtra.y * c - vExtra.x * s, 0.0);
        }
        // x = wie sehr es sich wiegt
        else if (abs(vExtra.z - ${KIND.laub.toFixed(1)}) < 0.5 || vExtra.z > ${(KIND.halm - 0.5).toFixed(1)}) p.xz += wind(p) * vExtra.x;
        ${thin !== null ? `p.y -= vExtra.y * smoothstep(${(thin * 0.6).toFixed(1)}, ${thin.toFixed(1)}, distance(p, cameraPosition));` : ''}
        vN = normal;
        vColor = color;
        vec4 eye = viewMatrix * vec4(p, 1.0);
        vAway = length(eye.xyz);
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vN;
      varying vec4 vColor;
      varying vec4 vExtra;
      varying float vAway;
      /** Lage in der gezeichneten Welt und im Block. */
      varying vec3 vAt;
      varying vec3 vOwn;
      uniform float time;
      ${LIGHT}
      ${FOG}
      ${hoch ? hoch.glsl + CLOUDS : ''}
      const vec3 TRIM = vec3(1.0, 0.99, 0.95);
      float chance(vec2 at) { return fract(sin(dot(at, vec2(12.9898, 78.233))) * 43758.5453); }
      /** Deckung eines Rechtecks: Mitte, halbe Größe, Kantenbreite. */
      float box(vec2 f, vec2 at, vec2 size, vec2 w) {
        vec2 c = clamp((size - abs(f - at)) / w + 0.5, 0.0, 1.0);
        return c.x * c.y;
      }
      void main() {
        vec3 color = vColor.rgb;
        int kind = int(vExtra.z + 0.5);
        // Im Laub läuft die Schattenkante in Bögen, wie um Blattbüschel gezeichnet.
        float leaves = kind == ${KIND.laub} ? (abs(sin(vOwn.x * 2.6 + vOwn.y * 1.1)) + abs(sin(vOwn.z * 2.6 - vOwn.y * 1.3)) - 1.2) * 0.2 * (1.0 - smoothstep(40.0, 110.0, vAway)) : 0.0;
        ${hoch ? LIGHT_HIGH : `vec3 light = kind == ${KIND.halm} ? vec3(1.0) : stufen(normalize(vN), vColor.a, leaves);`}
        vec2 w = fwidth(vExtra.xy) + 0.0001;
        if (kind >= ${KIND.fenster} && kind <= ${KIND.buero}) {
          vec2 f = fract(vExtra.xy);
          float pick = chance(floor(vExtra.xy) + floor(vExtra.w * 91.0));
          // Weit weg verschwimmt das Muster zu seiner mittleren Farbe, sonst flimmert es.
          float clear = 1.0 - smoothstep(0.35, 0.9, max(w.x, w.y));
          vec2 at = vec2(0.5, 0.52), size = vec2(0.2, 0.27);
          bool door = false;
          if (kind == ${KIND.buero}) size = vec2(0.42, 0.25);
          if (kind == ${KIND.erde}) {
            door = pick < 0.16;
            size = vec2(0.24, 0.24);
            if (door) { at.y = 0.36; size = vec2(0.21, 0.38); }
          }
          vec3 accent = 0.55 + 0.42 * cos(6.2832 * (vExtra.w * 3.7 + vec3(0.0, 0.33, 0.62)));
          vec3 wall = color;
          if (kind == ${KIND.erde}) wall *= mix(vec3(1.0), vec3(0.84, 0.82, 0.86), step(vExtra.y, 0.16));
          if (kind == ${KIND.laden}) wall = mix(wall, accent, box(f, at, vec2(0.36, 0.27), w));
          wall = mix(wall, TRIM, box(f, at, size + vec2(0.035, 0.03), w));
          float low = at.y - size.y;
          if (!door) {
            // Sims und sein Schatten
            wall = mix(wall, color * vec3(0.76, 0.78, 0.9), box(f, vec2(0.5, low - 0.075), vec2(size.x + 0.05, 0.03), w));
            wall = mix(wall, TRIM, box(f, vec2(0.5, low - 0.035), vec2(size.x + 0.07, 0.022), w));
          }
          vec3 pane = pick > 0.86 ? vec3(1.0, 0.9, 0.56) : vec3(0.47, 0.76, 0.93);
          // Zwei schräge Glanzstreifen und ein dunkler Rand oben: Tiefe ohne Textur
          float slant = f.x + f.y * 0.55 + pick * 0.3;
          pane = mix(pane, vec3(0.8, 0.94, 1.0), step(0.8, slant) * step(slant, 0.9) + step(0.94, slant) * step(slant, 0.97));
          pane *= mix(vec3(1.0), vec3(0.66, 0.72, 0.86), step(at.y + size.y - 0.06, f.y));
          if (door) pane = accent * mix(0.85, 0.68, step(0.5, f.x));
          else pane = mix(pane, TRIM, max(step(abs(f.x - 0.5), 0.012), step(abs(f.y - at.y - 0.09), 0.012)));
          wall = mix(wall, pane, box(f, at, size, w));
          color = mix(mix(color, vec3(0.62, 0.8, 0.92), size.x * size.y * 3.4), wall, clear);
        } else if (kind == ${KIND.wasser}) {
          light = vec3(1.0);
          float wave = sin(vAt.x * ${mal(438)} + sin(vAt.z * ${mal(255)} + time * 0.5) * 1.7) * sin(vAt.z * ${mal(637)} - time * 0.35);
          color = mix(color, vec3(0.72, 0.93, 1.0), smoothstep(0.8, 0.83, wave) * (1.0 - smoothstep(60.0, 220.0, vAway)));
        }
        gl_FragColor = vec4(mix(min(color * light, 1.0), ${vec3(HAZE)}, dunst(vAway)), 1.0);
      }`,
  });
}

/** Wolken und ferne Hügel: Licht in Stufen, aber kein Dunst. swell = Wolken quellen langsam. */
export function himmelMaterial(shade: readonly number[], swell = false): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { sun: shared.sun, time: shared.time },
    vertexShader: /* glsl */ `
      attribute vec4 color;
      uniform float time;
      varying vec3 vN;
      varying vec3 vColor;
      void main() {
        vN = mat3(modelMatrix) * normal;
        vColor = color.rgb;
        vec3 p = position;
        ${swell ? 'p += normal * 5.0 * sin(time * 0.35 + position.x * 0.021 + position.z * 0.017);' : ''}
        gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vColor;
      uniform vec3 sun;
      void main() {
        vec3 n = normalize(vN);
        float d = dot(n, sun) + n.y * 0.5;
        float w = fwidth(d) + 0.001;
        gl_FragColor = vec4(vColor * mix(${vec3(shade)}, vec3(1.0), smoothstep(-w, w, d + 0.2)), 1.0);
      }`,
  });
}

/** Fahrer und Rad. map = Farbbild (Körper), sonst Farben je Ecke. rim > 0 = Umrandung dieser Breite statt der Fläche, m. ghost = Deckkraft des Geists: nur Blautöne in zwei Stufen. far = Tempomacher: eigenes Licht, und in der Ferne verschwindet er im Dunst. */
export function fahrerMaterial(map: Texture | null, rim = 0, hoch: Schatten | null = null, ghost: { value: number } | null = null, far: { value: number } | null = null): ShaderMaterial {
  const haze = (color: string): string => (far ? `mix(${color}, ${vec3(HAZE)}, dunst(distance(vAt, cameraPosition)))` : color);
  return new ShaderMaterial({
    transparent: !!ghost, depthWrite: !ghost,
    uniforms: { ...(ghost && { ghost }), sun: shared.sun, sunOnRider: far ?? shared.sunOnRider, map: { value: map }, rim: { value: rim }, ...hoch?.uniforms },
    side: rim > 0 ? BackSide : FrontSide,
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      ${map ? '' : 'attribute vec3 color;'}
      uniform float rim;
      varying vec3 vN;
      varying vec3 vColor;
      varying vec2 vUv;
      varying vec3 vAt;
      void main() {
        vec3 objectNormal = normal;
        #include <skinbase_vertex>
        #include <skinnormal_vertex>
        vec3 transformed = position;
        #include <skinning_vertex>
        transformed += normalize(objectNormal) * rim;
        vN = mat3(modelMatrix) * objectNormal;
        vUv = uv;
        vAt = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vColor = ${map ? 'vec3(1.0)' : 'pow(max(color, 0.0), vec3(1.0 / 2.2))'};
        gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
      }`,
    fragmentShader: rim > 0 ? `${ghost ? 'uniform float ghost;' : ''} ${far ? `varying vec3 vAt; ${FOG}` : ''} void main() { gl_FragColor = ${ghost ? 'vec4(0.12, 0.42, 0.72, ghost)' : `vec4(${haze('vec3(0.13, 0.16, 0.3)')}, 1.0)`}; }` : /* glsl */ `
      varying vec3 vN;
      varying vec3 vColor;
      varying vec2 vUv;
      uniform sampler2D map;
      uniform float sunOnRider;
      varying vec3 vAt;
      ${LIGHT}
      ${far ? FOG : ''}
      ${hoch ? hoch.glsl : ''}
      ${ghost ? 'uniform float ghost;' : ''}
      void main() {
        vec3 color = ${map ? 'texture2D(map, vUv).rgb' : 'vColor'};
        ${ghost ? `float grey = dot(color, vec3(0.3, 0.59, 0.11));
        float d = dot(normalize(vN), sun), w = fwidth(d) + 0.004;
        gl_FragColor = vec4(vec3(0.45, 0.88, 1.0) * mix(0.72, 1.06, smoothstep(0.1, 0.55, grey)) * mix(0.82, 1.0, smoothstep(-w, w, d - 0.1)), ghost);
        return;` : ''}
        // Satte, etwas hellere Kleidung
        color = clamp(mix(vec3(dot(color, vec3(0.3, 0.59, 0.11))), color, 1.35) * 1.12 + 0.05, 0.0, 1.0);
        color = min(color * stufen(normalize(vN), ${hoch ? 'offen(vAt, normalize(vN), 1.0)' : 'step(0.5, sunOnRider)'}, 0.0), 1.0);
        gl_FragColor = vec4(${haze('color')}, 1.0);
      }`,
  });
}

/** Speichen, Scheiben und Kette mit der vorhandenen Bewegungsunschärfe. */
export function speichenMaterial(motion: Motion): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { ...motion },
    transparent: true, depthWrite: false, side: DoubleSide,
    vertexShader: `${MOVING_VERTEX_HEAD}\nvoid main() { ${MOVING_VERTEX} gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      ${MOVING_FRAGMENT}
      void main() {
        float tone;
        float cover = moving(tone);
        if (cover < 0.01) discard;
        gl_FragColor = vec4(vec3(0.86, 0.9, 0.96) * min(tone, 1.0), cover);
      }`,
  });
}

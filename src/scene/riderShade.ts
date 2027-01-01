import { BufferGeometry, CustomBlending, DoubleSide, Float32BufferAttribute, Mesh, OneFactor, Quaternion, ShaderMaterial, SrcColorFactor, Vector3, Vector4, ZeroFactor } from 'three';
import { BOTTOM_BRACKET, FRONT_HUB, REAR_HUB, WHEEL_RADIUS } from './bike';
import { HEAD } from './figure';
import type { Rider } from './rider';
import { RIDER } from './tailor';

/** Glieder als Strecken mit Halbmesser: Rumpf, Schultern, Kopf, Beine, Arme, Rahmen. */
const LIMBS = 12;
/** Übergang von dunkel zu hell: am Boden scharf, mit der Höhe weicher, m. */
const BLUR = { ground: 0.02, height: 0.055 };

/**
 * Schatten des Fahrers ohne Schattenkarte: Zwölf Glieder und zwei Räder werden zur Sonne auf die Straße gelegt und im
 * Shader als Striche gezeichnet, in einer Farbe mit harter Kante. Er folgt jeder Bewegung und kostet einen Zeichenaufruf
 * auf wenigen Bildpunkten. Dazu die Verdeckung dicht unter den Reifen.
 */
export class RiderShade {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly from = Array.from({ length: LIMBS }, () => new Vector4());
  private readonly to = Array.from({ length: LIMBS }, () => new Vector4());
  private readonly slant = new Vector4();
  private readonly box = new Vector4();
  private readonly turn = new Quaternion();
  private readonly light = new Vector3();
  private readonly points = Array.from({ length: LIMBS * 2 }, () => new Vector3());

  /** shade = Farbe im Schatten, für den Shader. sunOnRider: 1 = Sonne. */
  constructor(private readonly sun: Vector3, sunOnRider: { value: number }, shade: string, scale: number) {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], 3));
    geometry.setIndex([0, 2, 1, 0, 3, 2]);
    const material = new ShaderMaterial({
      uniforms: { sunOnRider, from: { value: this.from }, to: { value: this.to }, slant: { value: this.slant }, box: { value: this.box } },
      transparent: true, depthWrite: false, side: DoubleSide,
      // Multipliziert, was schon da ist; Alpha trägt das Leuchten und bleibt.
      blending: CustomBlending, blendSrc: ZeroFactor, blendDst: SrcColorFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
      vertexShader: /* glsl */ `
        uniform vec4 box;
        varying vec2 vAt;
        void main() {
          vAt = mix(box.xy, box.zw, position.xz);
          vec4 mvPosition = modelViewMatrix * vec4(vAt.x, 0.0, vAt.y, 1.0);
          // Etwas zur Kamera hin: gleicher Ort im Bild, aber sicher vor der Straße.
          mvPosition.xyz *= 0.985;
          gl_Position = projectionMatrix * mvPosition;
        }`,
      fragmentShader: /* glsl */ `
        uniform vec4 from[${LIMBS}];
        uniform vec4 to[${LIMBS}];
        uniform vec4 slant;
        uniform float sunOnRider;
        varying vec2 vAt;
        /** Strecke mit Halbmesser w. */
        float limb(vec4 a, vec4 b) {
          vec2 run = b.xy - a.xy, off = vAt - a.xy;
          float along = clamp(dot(off, run) / max(dot(run, run), 1e-5), 0.0, 1.0);
          const float soft = 0.012;
          return 1.0 - smoothstep(-soft, soft, length(off - run * along) - mix(a.w, b.w, along));
        }
        /** Schräg auf die Straße gelegtes Rad. */
        float wheel(float hub) {
          float up = -vAt.x / slant.x;
          float radius = length(vec2(up - ${WHEEL_RADIUS.toFixed(3)}, vAt.y + up * slant.y - hub));
          float soft = 0.03 + 0.03 * clamp(up, 0.0, 1.0);
          return max(0.62 * (1.0 - smoothstep(0.0, soft + 0.012, abs(radius - 0.318))), 0.1 * step(radius, 0.318));
        }
        float spot(vec2 center, vec2 size) {
          vec2 off = (vAt - center) / size;
          float near = max(0.0, 1.0 - dot(off, off));
          return near * near;
        }
        void main() {
          float open = (1.0 - wheel(${REAR_HUB.z.toFixed(3)})) * (1.0 - wheel(${FRONT_HUB.z.toFixed(3)}));
          for (int index = 0; index < ${LIMBS}; index++) open *= 1.0 - limb(from[index], to[index]);
          float thrown = (1.0 - open) * mix(0.18, 0.66, sunOnRider);
          float contact = max(spot(vec2(0.0, ${REAR_HUB.z.toFixed(3)}), vec2(0.085, 0.24)), spot(vec2(0.0, ${FRONT_HUB.z.toFixed(3)}), vec2(0.085, 0.24)));
          float dark = max(smoothstep(0.12, 0.2, thrown) * sunOnRider, step(0.25, contact));
          gl_FragColor = vec4(mix(vec3(1.0), ${shade}, dark), 1.0);
        }`,
    });
    this.mesh = new Mesh(geometry, material);
    this.mesh.scale.setScalar(scale);
    this.mesh.rotation.order = 'YXZ';
    this.mesh.frustumCulled = false;
  }

  /** Nach Rider.ride(): übernimmt Ort und Haltung. */
  update(rider: Rider): void {
    const { mesh, from, to, slant, box, light, points, sun } = this;
    const { group, bike, lean, figure } = rider;
    // Liegt auf der Straße und neigt sich nicht mit dem Rad.
    mesh.position.copy(group.position);
    mesh.rotation.set(group.rotation.x, group.rotation.y, 0);
    light.copy(sun).applyQuaternion(this.turn.copy(mesh.quaternion).invert());
    // Scheint die Sonne genau längs, bliebe vom Rad nur ein Strich ohne Breite.
    slant.set(light.x / light.y, light.z / light.y, 0, 0);
    if (Math.abs(slant.x) < 0.12) slant.x = slant.x < 0 ? -0.12 : 0.12;

    const { pose } = figure;
    let count = 0;
    const put = (width: number): void => {
      const limb = count >> 1;
      const target = count % 2 ? to[limb]! : from[limb]!;
      const point = points[count++]!;
      const [sin, cos] = [Math.sin(-lean), Math.cos(-lean)];
      const [x, y] = [point.x * cos - point.y * sin, Math.max(0, point.x * sin + point.y * cos)];
      target.set(x - y * slant.x, point.z - y * slant.y, BLUR.ground + y * BLUR.height, width);
    };
    const joint = (segment: number, rest: readonly [number, number, number], side: number, width: number): void => {
      pose.place(points[count]!, segment, rest, side);
      put(width);
    };
    const part = (at: Vector3, width: number): void => {
      const { x, y } = at;
      const [sin, cos] = [Math.sin(bike.rotation.z), Math.cos(bike.rotation.z)];
      points[count]!.set(x * cos - y * sin, x * sin + y * cos, at.z);
      put(width);
    };
    joint(0, RIDER.pelvis, 1, 0.14);
    joint(3, RIDER.spine[2], 1, 0.13);
    joint(6, RIDER.shoulder, 1, 0.075);
    joint(7, RIDER.shoulder, -1, 0.075);
    joint(HEAD, [0, 1.63, 0], 1, 0.08);
    joint(HEAD, [0, 1.74, -0.01], 1, 0.1);
    for (const [offset, side] of [[0, 1], [1, -1]] as const) {
      joint(16 + offset, RIDER.hip, side, 0.085);
      joint(16 + offset, RIDER.knee, side, 0.058);
      joint(18 + offset, RIDER.knee, side, 0.055);
      joint(18 + offset, RIDER.ankle, side, 0.04);
      joint(6 + offset, RIDER.shoulder, side, 0.05);
      joint(10 + offset, RIDER.wrist, side, 0.035);
    }
    part(BOTTOM_BRACKET, 0.03);
    part(FRAME_HEAD, 0.028);
    part(FRAME_HEAD, 0.018);
    part(FRAME_SEAT, 0.016);
    part(FRAME_SEAT, 0.02);
    part(BOTTOM_BRACKET, 0.02);

    // Nur so groß wie nötig: Jeder Bildpunkt rechnet alle Glieder.
    box.set(-0.5, -1.1, 0.5, 1.13);
    for (const limbs of [from, to]) {
      for (const { x, y, z, w } of limbs) {
        const reach = z + w;
        box.set(Math.min(box.x, x - reach), Math.min(box.y, y - reach), Math.max(box.z, x + reach), Math.max(box.w, y + reach));
      }
    }
  }

  dispose(): void {
    this.mesh.material.dispose();
  }
}

const FRAME_HEAD = new Vector3(0, 0.8, 0.33);
const FRAME_SEAT = new Vector3(0, 0.755, -0.229);

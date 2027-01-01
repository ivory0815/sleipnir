import { BackSide, Group, Mesh, ShaderMaterial, SphereGeometry } from 'three';
import { createRandom } from '../random';
import { klumpen } from './baeume';
import { geometryOf, meshOf, Netz, rgb, type P3 } from './netz';
import { HAZE, himmelMaterial, vec3 } from './stil';

/** Himmel, der mit der Kamera wandert: Farbverlauf, geformte Wolken, zwei Reihen erfundener Hügel. */
export function createHimmel(hoch = false): { group: Group; clouds: Mesh } {
  const dome = new Mesh(new SphereGeometry(3000, 24, 16), new ShaderMaterial({
    side: BackSide, depthWrite: false,
    vertexShader: 'varying vec3 vRay;\nvoid main() { vRay = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: /* glsl */ `
      varying vec3 vRay;
      void main() {
        float h = normalize(vRay).y;
        vec3 c = mix(${vec3(HAZE)}, vec3(0.56, 0.84, 0.99), smoothstep(0.01, 0.16, h));
        gl_FragColor = vec4(mix(c, vec3(0.27, 0.64, 0.96), smoothstep(0.12, 0.55, h)), 1.0);
      }`,
  }));
  // Nach allem Festen: Er füllt nur, was frei blieb.
  dome.renderOrder = 1;

  const random = createRandom(4711);
  const puffs = new Netz();
  const COUNT = 17;
  for (let i = 0; i < COUNT; i++) {
    const angle = (i / COUNT) * 6.283 + random() * 0.25;
    const [away, high, size] = [1500, 130 + random() * 300, 34 + random() * 46];
    const [x, z] = [Math.cos(angle) * away, Math.sin(angle) * away];
    const balls = 4 + Math.floor(random() * 3);
    for (let k = 0; k < balls; k++) {
      const side = (k / (balls - 1) - 0.5) * 2;
      const r = size * (1 - side * side * 0.55) * (0.8 + random() * 0.35);
      klumpen(puffs, [x - Math.sin(angle) * side * size * 2, high + r * 0.55, z + Math.cos(angle) * side * size * 2], [r, r * 0.85, r], 2, [1, 1, 1], [x, high, z]);
    }
  }
  const clouds = meshOf(geometryOf(puffs.build()!), himmelMaterial([0.83, 0.9, 1], hoch));

  const land = new Netz();
  const sides = 96;
  for (const [away, high, color, seed] of [[2300, 150, rgb(0xa9dcd6), 1.3], [1900, 85, rgb(0xa6e0a8), 4.1]] as const) {
    const ridge = (i: number): P3 => {
      const a = ((i % sides) / sides) * Math.PI * 2;
      return [Math.cos(a) * away, high * (0.55 + 0.28 * Math.sin(a * 5 + seed) + 0.2 * Math.sin(a * 11 + seed * 3)), Math.sin(a) * away];
    };
    const up: P3 = [0, 1, 0];
    for (let i = 0; i < sides; i++) {
      const [p, q] = [ridge(i), ridge(i + 1)];
      const [a, b, c, d] = [land.point([p[0], -60, p[2]], up, HAZE), land.point([q[0], -60, q[2]], up, HAZE), land.point(q, up, color), land.point(p, up, color)];
      land.face(a, b, c);
      land.face(a, c, d);
    }
  }
  const hills = meshOf(geometryOf(land.build()!), himmelMaterial([1, 1, 1]));

  for (const mesh of [dome, clouds, hills]) {
    mesh.matrixAutoUpdate = true;
    mesh.frustumCulled = false;
  }
  const group = new Group();
  group.add(dome, clouds, hills);
  return { group, clouds };
}

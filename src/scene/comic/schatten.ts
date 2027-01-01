import { DepthTexture, DoubleSide, LessEqualCompare, LinearFilter, Matrix4, OrthographicCamera, RedFormat, ShaderMaterial, UnsignedIntType, Vector3, WebGLRenderTarget, type Scene, type WebGLRenderer } from 'three';

/** Ebenen (Object3D.layers): Was hier steht, wirft Schatten in die Karte der Gegend oder in die des Fahrers. */
export const [WIRFT, WIRFT_RAD] = [1, 2] as const;
/** Halbe Kantenlänge der Karten, m. */
const [NEAR, RIDER] = [68, 1.3] as const;
const [NEAR_SIZE, RIDER_SIZE] = [2048, 1024] as const;
/** So weit vor dem Fahrer liegt die Mitte: Hinter ihm sieht man kaum etwas, m. */
const AHEAD = 44;
/** Erst nach so vielen Metern wird die Gegend neu gezeichnet. Dazwischen kostet ihr Schatten nur das Nachschlagen. */
const REFRESH = 5;

/** Karte aus Sicht der Sonne. */
class Karte {
  readonly target: WebGLRenderTarget;
  readonly matrix = { value: new Matrix4() };
  readonly camera: OrthographicCamera;

  constructor(private readonly half: number, private readonly size: number, private readonly back: number, layer: number) {
    const depth = new DepthTexture(size, size, UnsignedIntType);
    depth.compareFunction = LessEqualCompare;
    // Die Grafikeinheit vergleicht vier Nachbarn und mischt sie: weiche Stufen ohne Aufpreis.
    depth.magFilter = depth.minFilter = LinearFilter;
    this.target = new WebGLRenderTarget(size, size, { format: RedFormat, depthTexture: depth, generateMipmaps: false });
    this.camera = new OrthographicCamera(-half, half, half, -half, 0, back * 2);
    this.camera.layers.set(layer);
  }

  /** Richtet die Karte auf den Ort, in ganzen Bildpunkten: Sonst zittern die Schattenkanten beim Fahren. */
  aim(at: Vector3, sun: Vector3): void {
    const { camera, half, size, back } = this;
    camera.position.set(0, 0, 0);
    camera.lookAt(-sun.x, -sun.y, -sun.z);
    camera.updateMatrixWorld();
    const axes = [0, 1].map((column) => new Vector3().setFromMatrixColumn(camera.matrixWorld, column));
    const texel = (half * 2) / size;
    camera.position.copy(at).addScaledVector(sun, back);
    for (const axis of axes) {
      const along = at.dot(axis);
      camera.position.addScaledVector(axis, Math.round(along / texel) * texel - along);
    }
    camera.updateMatrixWorld();
    this.matrix.value.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(camera.projectionMatrix).multiply(camera.matrixWorldInverse);
  }
}

/** Mitlaufende Schlagschatten für die Nähe: eine Karte für die Gegend, eine kleine und sehr feine für Fahrer und Rad. */
export class Schatten {
  private readonly near = new Karte(NEAR, NEAR_SIZE, 160, WIRFT);
  private readonly rider = new Karte(RIDER, RIDER_SIZE, 6, WIRFT_RAD);
  private readonly drawn = new Vector3(Infinity, 0, 0);
  private readonly material = new ShaderMaterial({
    side: DoubleSide, colorWrite: false,
    vertexShader: /* glsl */ `
      #include <common>
      #include <skinning_pars_vertex>
      void main() {
        #include <skinbase_vertex>
        vec3 transformed = position;
        #include <skinning_vertex>
        gl_Position = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);
      }`,
    fragmentShader: 'void main() { gl_FragColor = vec4(1.0); }',
  });

  readonly uniforms = {
    nah: { value: this.near.target.depthTexture }, nahOrt: this.near.matrix,
    rad: { value: this.rider.target.depthTexture }, radOrt: this.rider.matrix,
  };
  /** offen(Ort, Normale, gemalt): 1 = Sonne, 0 = Schlagschatten. Außerhalb der Karte gilt, was gemalt ist. */
  readonly glsl = /* glsl */ `
    uniform sampler2DShadow nah;
    uniform sampler2DShadow rad;
    uniform mat4 nahOrt;
    uniform mat4 radOrt;
    float offen(vec3 at, vec3 n, float painted) {
      vec3 p = (nahOrt * vec4(at + n * 0.09, 1.0)).xyz;
      float edge = smoothstep(0.42, 0.485, max(abs(p.x - 0.5), abs(p.y - 0.5)));
      float open = painted;
      if (edge < 1.0) {
        p.z -= ${(0.05 / 320).toFixed(6)};
        const float t = ${(0.75 / NEAR_SIZE).toFixed(6)};
        float sum = texture(nah, p + vec3(-t, -t, 0.0)) + texture(nah, p + vec3(t, -t, 0.0)) + texture(nah, p + vec3(-t, t, 0.0)) + texture(nah, p + vec3(t, t, 0.0));
        open = mix(smoothstep(0.28, 0.72, sum * 0.25), painted, edge);
      }
      vec3 q = (radOrt * vec4(at + n * 0.012, 1.0)).xyz;
      if (max(abs(q.x - 0.5), abs(q.y - 0.5)) < 0.495) open *= smoothstep(0.2, 0.8, texture(rad, vec3(q.xy, q.z - ${(0.014 / 12).toFixed(6)})));
      return open;
    }`;

  /** Der Ursprung der Welt ist gewandert: Die Karte der Gegend stimmt nicht mehr. */
  shift(): void {
    this.drawn.setX(Infinity);
  }

  dispose(): void {
    for (const { target } of [this.near, this.rider]) {
      target.depthTexture!.dispose();
      target.dispose();
    }
    this.material.dispose();
  }

  /** Vor dem Bild aufrufen. at = Fahrer, dir = Fahrtrichtung. */
  render(renderer: WebGLRenderer, scene: Scene, sun: Vector3, at: Vector3, dirX: number, dirZ: number): void {
    scene.overrideMaterial = this.material;
    const middle = new Vector3(at.x + dirX * AHEAD, at.y, at.z + dirZ * AHEAD);
    if (!(middle.distanceTo(this.drawn) < REFRESH)) {
      this.drawn.copy(middle);
      this.near.aim(middle, sun);
      renderer.setRenderTarget(this.near.target);
      renderer.render(scene, this.near.camera);
    }
    this.rider.aim(new Vector3(at.x, at.y + 0.85, at.z), sun);
    renderer.setRenderTarget(this.rider.target);
    renderer.render(scene, this.rider.camera);
    renderer.setRenderTarget(null);
    scene.overrideMaterial = null;
  }
}

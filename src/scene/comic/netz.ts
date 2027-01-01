import { BufferAttribute, BufferGeometry, Mesh, Sphere, Vector3, type Material } from 'three';

/** Farbe, wie sie auf dem Schirm steht (sRGB, 0 bis 1): Der Stil rechnet nicht mit echtem Licht. */
export type Rgb = readonly [number, number, number];
export type P3 = readonly [number, number, number];
export const rgb = (hex: number): Rgb => [(hex >> 16) / 255, ((hex >> 8) & 255) / 255, (hex & 255) / 255];
export const tone = ([r, g, b]: Rgb, by: number): Rgb => [Math.min(1, r * by), Math.min(1, g * by), Math.min(1, b * by)];

/** Was der Shader mit einer Fläche macht (stil.ts). */
export const KIND = { glatt: 0, fenster: 1, laden: 2, erde: 3, buero: 4, laub: 5, wasser: 6, halm: 7, stamm: 8, /** Flügel eines Windrads: u und v sind die Lage in der Drehebene um die Nabe, m. */ rotor: 9 } as const;
export type Extra = readonly [u: number, v: number, kind: number, pick: number];
const PLAIN: Extra = [0, 0, KIND.glatt, 0];

/** Größter Wert in extra: Dort stehen kleine ganze Zahlen und grobe Anteile, 16 Bit genügen. Der Shader rechnet zurück. */
export const EXTRA = 128;

type Numbers = Float32Array<ArrayBuffer> | Int8Array<ArrayBuffer> | Uint8Array<ArrayBuffer> | Int16Array<ArrayBuffer>;
export interface Attribut { name: string; size: number; array: Numbers; normalized?: boolean }
/** Fertiges Netz: entsteht im Hintergrund, wandert ohne Kopie zum Grafikteil. Lagen zählen ab der Ecke des Blocks. */
export interface NetzData {
  attributes: Attribut[];
  index: Uint16Array<ArrayBuffer> | Uint32Array<ArrayBuffer>;
  center: P3;
  radius: number;
}

/** attributes[0] ist die Lage; aus ihr kommt die Umkugel. */
export function netzOf(attributes: Attribut[], index: readonly number[]): NetzData {
  const { array: positions, size } = attributes[0]!;
  const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  for (let i = 0; i < positions.length; i++) {
    low[i % 3] = Math.min(low[i % 3]!, positions[i]!);
    high[i % 3] = Math.max(high[i % 3]!, positions[i]!);
  }
  const center = low.map((value, axis) => (value + high[axis]!) / 2) as unknown as P3;
  return { attributes, index: positions.length / size > 65535 ? new Uint32Array(index) : new Uint16Array(index), center, radius: Math.hypot(...high.map((value, axis) => value - center[axis]!)) };
}

/** Zeigt das Dreieck a b c zu n? */
function faces(a: P3, b: P3, c: P3, n: P3): boolean {
  const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return (uy * vz - uz * vy) * n[0] + (uz * vx - ux * vz) * n[1] + (ux * vy - uy * vx) * n[2] >= 0;
}

/** Alles, was auf einem Feld steht, in einem Netz: ein Zeichenaufruf. ox, oz = Ecke des Blocks. */
export class Netz {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly extras: number[] = [];
  private readonly index: number[] = [];

  constructor(private readonly ox = 0, private readonly oz = 0) {}

  /** light: 1 = Sonne, 0 = liegt im Schatten eines Hauses. */
  point(p: P3, n: P3, color: Rgb, extra: Extra = PLAIN, light = 1): number {
    this.positions.push(p[0] - this.ox, p[1], p[2] - this.oz);
    this.normals.push(n[0], n[1], n[2]);
    this.colors.push(color[0], color[1], color[2], light);
    this.extras.push(extra[0], extra[1], extra[2], extra[3]);
    return this.positions.length / 3 - 1;
  }

  face(a: number, b: number, c: number): void {
    this.index.push(a, b, c);
  }

  /** Dreieck, das zu n zeigt; die Reihenfolge der Ecken ist egal. */
  triangle(a: P3, b: P3, c: P3, n: P3, color: Rgb): void {
    const [p, q, r] = [this.point(a, n, color), this.point(b, n, color), this.point(c, n, color)];
    if (faces(a, b, c, n)) this.face(p, q, r);
    else this.face(p, r, q);
  }

  /** Viereck a b unten, c d oben (c über b). */
  quad(a: P3, b: P3, c: P3, d: P3, n: P3, color: Rgb, box: readonly [u: number, v0: number, v1: number, kind: number, pick: number] = [0, 0, 0, KIND.glatt, 0]): void {
    const [u, v0, v1, kind, pick] = box;
    const p = this.point(a, n, color, [0, v0, kind, pick]);
    const q = this.point(b, n, color, [u, v0, kind, pick]);
    const r = this.point(c, n, color, [u, v1, kind, pick]);
    const s = this.point(d, n, color, [0, v1, kind, pick]);
    if (faces(a, b, c, n)) {
      this.face(p, q, r);
      this.face(p, r, s);
    } else {
      this.face(p, r, q);
      this.face(p, s, r);
    }
  }

  /** Zum Umbauen in ein anderes Netz (leben.ts). */
  roh(): { positions: readonly number[]; normals: readonly number[]; colors: readonly number[]; index: readonly number[] } {
    const { positions, normals, colors, index } = this;
    return { positions, normals, colors, index };
  }

  build(): NetzData | null {
    if (this.index.length === 0) return null;
    const count = this.positions.length / 3;
    const normals = new Int8Array(count * 4);
    for (let i = 0; i < count; i++) for (let axis = 0; axis < 3; axis++) normals[i * 4 + axis] = Math.round(Math.max(-1, Math.min(1, this.normals[i * 3 + axis]!)) * 127);
    return netzOf([
      { name: 'position', size: 3, array: new Float32Array(this.positions) },
      { name: 'normal', size: 4, normalized: true, array: normals },
      { name: 'color', size: 4, normalized: true, array: Uint8Array.from(this.colors, (value) => Math.round(Math.max(0, Math.min(1, value)) * 255)) },
      { name: 'extra', size: 4, normalized: true, array: Int16Array.from(this.extras, (value) => Math.round(Math.max(-1, Math.min(1, value / EXTRA)) * 32767)) },
    ], this.index);
  }
}

/** Kantenlänge der Felder in der Ferne, m. */
const FAR = 256;

/** Verteilt alles auf Felder: nah an der Tour klein, damit außerhalb des Bilds wenig mitläuft, fern groß, damit es wenige Aufrufe bleiben. */
export class Felder<T> {
  private readonly fields = new Map<string, T>();
  /** Je Quadrat von 64 m das Feld, zu dem es gehört. */
  private readonly known = new Map<string, T>();

  constructor(private readonly away: (x: number, z: number) => number, private readonly make: () => T) {}

  at(x: number, z: number): T {
    const cell = `${Math.floor(x / 64)} ${Math.floor(z / 64)}`;
    const known = this.known.get(cell);
    if (known) return known;
    let size = FAR;
    for (; size > 64; size /= 2) if (this.away((Math.floor(x / size) + 0.5) * size, (Math.floor(z / size) + 0.5) * size) > size * 0.75) break;
    const key = `${size} ${Math.floor(x / size)} ${Math.floor(z / size)}`;
    let field = this.fields.get(key);
    if (!field) this.fields.set(key, (field = this.make()));
    this.known.set(cell, field);
    return field;
  }

  all(): T[] {
    return [...this.fields.values()];
  }
}

/** Geometrie für die Grafikeinheit. Nach dem Hochladen gibt sie den Speicher des Browsers frei. */
export function geometryOf({ attributes, index, center, radius }: NetzData): BufferGeometry {
  const geometry = new BufferGeometry();
  const kept = (attribute: BufferAttribute): BufferAttribute => attribute.onUpload(function (this: BufferAttribute) { (this as { array: unknown }).array = null; });
  for (const { name, size, normalized = false, array } of attributes) {
    geometry.setAttribute(name, kept(new BufferAttribute(array, size, normalized)));
  }
  geometry.setIndex(kept(new BufferAttribute(index, 1)));
  geometry.boundingSphere = new Sphere(new Vector3(...center), radius);
  return geometry;
}

export function meshOf(geometry: BufferGeometry, material: Material): Mesh {
  const mesh = new Mesh(geometry, material);
  mesh.matrixAutoUpdate = false;
  return mesh;
}

export const bytesOf = ({ attributes, index }: NetzData): number => attributes.reduce((sum, { array }) => sum + array.byteLength, index.byteLength);
export const buffersOf = ({ attributes, index }: NetzData): ArrayBuffer[] => [...attributes.map(({ array }) => array.buffer), index.buffer];

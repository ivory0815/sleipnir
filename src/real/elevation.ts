import type { Projection } from '../osm/classify';
import { cellKey } from './geometry';
import { BLOCK } from './types';

/**
 * Höhen aus den Terrain Tiles (AWS, elevation-tiles-prod, Format terrarium): Bilder, deren Farbe die Höhe ist.
 * Stufe 14 löst in Mitteleuropa rund 6 m auf. Feiner lohnt nicht, das Gelände wird danach kräftig geglättet.
 */
export const ZOOM = 14;
const PIXELS = 256;
/** Abstand der übernommenen Höhen, m, und deren Zahl je Block. */
export const STEP = 8;
export const NODES = BLOCK / STEP;
/** Meeresboden zählt nicht: Sonst zöge er beim Glätten die Küste in die Tiefe, m. */
const LOWEST = -15;

/** PNG, 8 Bit RGB(A), ohne Zeilensprung: mehr kommt bei terrarium nicht vor. Ein Bild im Browser zu öffnen, könnte die Farben umrechnen. */
export async function readTerrarium(data: Uint8Array): Promise<Float32Array> {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  if (data.length < 45 || view.getUint32(0) !== 0x89504e47) throw new Error('Höhenkachel ist kein PNG');
  const parts: BlobPart[] = [];
  let channels = 3;
  for (let at = 8; at + 12 <= data.length; ) {
    const size = view.getUint32(at);
    const type = String.fromCharCode(...data.subarray(at + 4, at + 8));
    const body = data.subarray(at + 8, at + 8 + size);
    if (type === 'IHDR') {
      if (view.getUint32(at + 8) !== PIXELS || view.getUint32(at + 12) !== PIXELS || body[8] !== 8 || (body[9] !== 2 && body[9] !== 6) || body[12] !== 0) throw new Error('Höhenkachel hat ein unbekanntes Format');
      channels = body[9] === 6 ? 4 : 3;
    } else if (type === 'IDAT') parts.push(body as Uint8Array<ArrayBuffer>);
    at += size + 12;
  }
  const flat = new Uint8Array(await new Response(new Blob(parts).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const row = PIXELS * channels;
  if (flat.length < (row + 1) * PIXELS) throw new Error('Höhenkachel ist unvollständig');
  const out = new Uint8Array(row * PIXELS);
  for (let y = 0; y < PIXELS; y++) {
    const filter = flat[y * (row + 1)]!;
    for (let x = 0; x < row; x++) {
      const a = x >= channels ? out[y * row + x - channels]! : 0;
      const b = y > 0 ? out[(y - 1) * row + x]! : 0;
      const c = x >= channels && y > 0 ? out[(y - 1) * row + x - channels]! : 0;
      let guess = 0;
      if (filter === 1) guess = a;
      else if (filter === 2) guess = b;
      else if (filter === 3) guess = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
        guess = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      out[y * row + x] = flat[y * (row + 1) + 1 + x]! + guess;
    }
  }
  return Float32Array.from({ length: PIXELS * PIXELS }, (_, at) => Math.max(LOWEST, out[at * channels]! * 256 + out[at * channels + 1]! + out[at * channels + 2]! / 256 - 32768));
}

/** Werte alle 8 m, gespeichert je Block. */
export class Field {
  protected readonly chunks = new Map<number, Float32Array>();

  /** Werte eines Blocks; undefined = unbekannt. */
  protected chunk(bx: number, bz: number): Float32Array | undefined {
    return this.chunks.get(cellKey(bx, bz));
  }

  set(bx: number, bz: number, values: Float32Array): void {
    this.chunks.set(cellKey(bx, bz), values);
  }

  has(bx: number, bz: number): boolean {
    return this.chunks.has(cellKey(bx, bz));
  }

  /** Wert am Knoten; NaN, wo nichts bekannt ist. */
  node(column: number, row: number): number {
    const [bx, bz] = [Math.floor(column / NODES), Math.floor(row / NODES)];
    return this.chunk(bx, bz)?.[(row - bz * NODES) * NODES + column - bx * NODES] ?? NaN;
  }

  /** Dazwischen gemittelt. Am Rand des Bekannten zählen nur die bekannten Knoten. */
  at(x: number, z: number): number {
    const [u, v] = [x / STEP, z / STEP];
    const [c, r] = [Math.floor(u), Math.floor(v)];
    const [a, b] = [u - c, v - r];
    const [bx, bz] = [Math.floor(c / NODES), Math.floor(r / NODES)];
    const [column, row] = [c - bx * NODES, r - bz * NODES];
    const chunk = this.chunk(bx, bz);
    if (chunk && column < NODES - 1 && row < NODES - 1) {
      const i = row * NODES + column;
      return (chunk[i]! * (1 - a) + chunk[i + 1]! * a) * (1 - b) + (chunk[i + NODES]! * (1 - a) + chunk[i + NODES + 1]! * a) * b;
    }
    let [sum, weight] = [0, 0];
    for (const [value, share] of [[this.node(c, r), (1 - a) * (1 - b)], [this.node(c + 1, r), a * (1 - b)], [this.node(c, r + 1), (1 - a) * b], [this.node(c + 1, r + 1), a * b]] as const) {
      if (Number.isNaN(value)) continue;
      sum += value * share;
      weight += share;
    }
    return weight > 0 ? sum / weight : NaN;
  }

  /** Knoten eines Blocks samt pad Knoten ringsum; Unbekanntes übernimmt den Mittelwert des Blocks. */
  window(bx: number, bz: number, pad: number): Float32Array {
    const size = NODES + pad * 2;
    const own = this.chunk(bx, bz);
    const middle = own ? own.reduce((sum, value) => sum + value, 0) / own.length : 0;
    return Float32Array.from({ length: size * size }, (_, at) => {
      const value = this.node(bx * NODES - pad + (at % size), bz * NODES - pad + Math.floor(at / size));
      return Number.isNaN(value) ? middle : value;
    });
  }
}

/** Werte, die erst beim Lesen entstehen. Nur die letzten bleiben im Speicher: Sie hängen allein vom Ort ab und kämen genauso wieder heraus. */
export class DerivedField extends Field {
  constructor(private readonly make: (bx: number, bz: number) => Float32Array | undefined, private readonly most = 160) {
    super();
  }

  protected override chunk(bx: number, bz: number): Float32Array | undefined {
    const known = this.chunks.get(cellKey(bx, bz));
    if (known) return known;
    const made = this.make(bx, bz);
    if (made) this.set(bx, bz, made);
    return made;
  }

  override set(bx: number, bz: number, values: Float32Array): void {
    super.set(bx, bz, values);
    for (const old of this.chunks.keys()) {
      if (this.chunks.size <= this.most) break;
      this.chunks.delete(old);
    }
  }
}

const tileX = (lon: number): number => ((lon + 180) / 360) * 2 ** ZOOM * PIXELS - 0.5;
const tileY = (lat: number): number => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** ZOOM * PIXELS - 0.5;
/** So viele entpackte Kacheln bleiben im Speicher (je 256 KB). */
const CACHED = 24;

/** Holt Höhen blockweise. Kacheln kommen über fetchTile, eine nach der anderen. */
export class Heights {
  readonly field = new Field();
  /** Bisher geholte Kacheln. */
  count = 0;
  private readonly tiles = new Map<string, Float32Array>();

  constructor(private readonly projection: Projection, private readonly fetchTile: (zoom: number, x: number, y: number) => Promise<Uint8Array>) {}

  private async tile(x: number, y: number): Promise<Float32Array> {
    const key = `${x}/${y}`;
    let pixels = this.tiles.get(key);
    if (pixels) this.tiles.delete(key);
    else {
      this.count++;
      pixels = await readTerrarium(await this.fetchTile(ZOOM, x, y));
    }
    // Zuletzt gebraucht steht hinten.
    this.tiles.set(key, pixels);
    for (const old of this.tiles.keys()) {
      if (this.tiles.size <= CACHED) break;
      this.tiles.delete(old);
    }
    return pixels;
  }

  /** Alle Höhen sind übernommen: Die Bilder werden nicht mehr gebraucht. */
  release(): void {
    this.tiles.clear();
  }

  async load(bx: number, bz: number): Promise<void> {
    if (this.field.has(bx, bz)) return;
    const corner = this.projection.toEarth({ x: bx * BLOCK, z: bz * BLOCK });
    const far = this.projection.toEarth({ x: (bx + 1) * BLOCK, z: (bz + 1) * BLOCK });
    const [px0, px1] = [Math.floor(tileX(corner.lon)), Math.floor(tileX(far.lon)) + 1];
    const [py0, py1] = [Math.floor(tileY(corner.lat)), Math.floor(tileY(far.lat)) + 1];
    const near = new Map<string, Float32Array>();
    for (let x = Math.floor(px0 / PIXELS); x <= Math.floor(px1 / PIXELS); x++) {
      for (let y = Math.floor(py0 / PIXELS); y <= Math.floor(py1 / PIXELS); y++) near.set(`${x}/${y}`, await this.tile(x, y));
    }
    const pixel = (x: number, y: number): number => {
      const [tx, ty] = [Math.floor(x / PIXELS), Math.floor(y / PIXELS)];
      return near.get(`${tx}/${ty}`)?.[(y - ty * PIXELS) * PIXELS + x - tx * PIXELS] ?? 0;
    };
    const values = new Float32Array(NODES * NODES);
    for (let row = 0; row < NODES; row++) {
      for (let column = 0; column < NODES; column++) {
        const { lat, lon } = this.projection.toEarth({ x: bx * BLOCK + column * STEP, z: bz * BLOCK + row * STEP });
        const [x, y] = [tileX(lon), tileY(lat)];
        const [cx, cy] = [Math.floor(x), Math.floor(y)];
        const [fx, fy] = [x - cx, y - cy];
        const top = pixel(cx, cy) * (1 - fx) + pixel(cx + 1, cy) * fx;
        const bottom = pixel(cx, cy + 1) * (1 - fx) + pixel(cx + 1, cy + 1) * fx;
        values[row * NODES + column] = top * (1 - fy) + bottom * fy;
      }
    }
    this.field.set(bx, bz, values);
  }
}

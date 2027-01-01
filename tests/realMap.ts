import { deflateSync } from 'node:zlib';
import { Projection } from '../src/osm/classify';
import type { TrackData } from '../src/ride/route';

/**
 * Erfundene Gegend für die echte Strecke: gerade Straßen alle 200 m in beide Richtungen, Häuser daran, ein Fluss mit
 * Brücke quer zur Tour, ein Wald mit Lichtung, Einzelbäume. Alles in m auf der Karte, x nach Osten, z nach Süden.
 */
export const ORIGIN = { lat: 10, lon: 20, middle: 10 };
export const RIVER = { from: 1280, to: 1330 };
export const FOREST = { x0: 300, x1: 700, z0: 220, z1: 380 };
const projection = new Projection(ORIGIN);
export const geometry = (points: readonly (readonly [number, number])[]): { lat: number; lon: number }[] => points.map(([x, z]) => projection.toEarth({ x, z }));
const ring = (x0: number, z0: number, x1: number, z1: number): [number, number][] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];

interface Entry {
  box: [number, number, number, number];
  element: Record<string, unknown>;
}

function entries(length: number): Entry[] {
  const list: Entry[] = [];
  let id = 1;
  const way = (points: [number, number][], tags: Record<string, string>): void => {
    const [xs, zs] = [points.map(([x]) => x), points.map(([, z]) => z)];
    list.push({ box: [Math.min(...xs), Math.min(...zs), Math.max(...xs), Math.max(...zs)], element: { type: 'way', id: id++, tags, geometry: geometry(points) } });
  };
  const [west, east] = [-1000, length + 1000];
  for (let z = -800; z <= 800; z += 200) {
    // Ost-West: am Fluss unterbrochen, nur die Tourstraße (z = 0) hat eine Brücke.
    const cross = (from: number, to: number): [number, number][] => Array.from({ length: Math.round((to - from) / 100) + 1 }, (_, i) => [Math.min(to, from + i * 100), z]);
    const tags = { highway: z === 0 ? 'secondary' : 'residential', name: 'Erfundene Straße' };
    way([...cross(west, RIVER.from - 20)], tags);
    way([...cross(RIVER.to + 20, east)], tags);
    if (z === 0) way([[RIVER.from - 20, 0], [RIVER.to + 20, 0]], { ...tags, bridge: 'yes' });
  }
  for (let x = -1000; x <= east; x += 200) if (x < RIVER.from - 50 || x > RIVER.to + 50) way(Array.from({ length: 9 }, (_, i) => [x, -800 + i * 200]), { highway: 'residential' });
  way(ring(RIVER.from, -3000, RIVER.to, 3000), { natural: 'water' });
  way(ring(-900, -700, 1200, 180), { landuse: 'residential' });
  for (let x = -950; x < east; x += 50) {
    for (const z of [-20, 20, -180, 180]) {
      if (x % 200 === 0 || (x > RIVER.from - 40 && x < RIVER.to + 40)) continue;
      way(ring(x - 6, z - 5, x + 6, z + 5), { building: 'house', 'building:levels': '2' });
    }
  }
  const { x0, x1, z0, z1 } = FOREST;
  const member = (role: string, points: [number, number][]): Record<string, unknown> => ({ type: 'way', role, geometry: geometry(points) });
  list.push({
    box: [x0, z0, x1, z1],
    element: { type: 'relation', id: id++, tags: { type: 'multipolygon', landuse: 'forest' }, members: [member('outer', [[x0, z0], [x1, z0], [x1, z1]]), member('outer', [[x0, z0], [x0, z1], [x1, z1]]), member('inner', ring(450, 270, 550, 330))] },
  });
  // Block mit Innenhof
  list.push({
    box: [900, 60, 960, 120],
    element: { type: 'relation', id: id++, tags: { type: 'multipolygon', building: 'apartments', 'building:levels': '5' }, members: [member('outer', ring(900, 60, 960, 120)), member('inner', ring(915, 75, 945, 105))] },
  });
  for (let x = 60; x < 260; x += 20) list.push({ box: [x, 9, x, 9], element: { type: 'node', id: id++, tags: { natural: 'tree' }, ...projection.toEarth({ x, z: 9 }) } });
  return list;
}

/** Antwortet wie Overpass auf das Rechteck in der Anfrage. coast = Küstenlinien, Land links. */
export function createMap(length: number, coast: readonly [number, number][][] = [], elements?: readonly Record<string, unknown>[]): { ask(query: string): Promise<unknown[]>; asked: string[] } {
  const all = entries(length);
  const asked: string[] = [];
  return {
    asked,
    async ask(query) {
      asked.push(query);
      if (query.includes('coastline')) return coast.map((line, i) => ({ type: 'way', id: 9e8 + i, tags: { natural: 'coastline' }, geometry: geometry(line) }));
      if (elements) return [...elements];
      const [south, west, north, east] = /way\["building"\]\(([^)]+)\)/.exec(query)![1]!.split(',').map(Number) as [number, number, number, number];
      const [a, b] = [projection.toMap(north, west), projection.toMap(south, east)];
      return all.filter(({ box }) => box[0] <= b.x && box[2] >= a.x && box[1] <= b.z && box[3] >= a.z).map(({ element }) => element);
    },
  };
}

/** PNG wie von terrarium. Jede Zeile nutzt einen anderen Filter, damit alle vorkommen. */
export function terrarium(heightAt: (x: number, y: number) => number): Uint8Array {
  const size = 256;
  const rows = Buffer.alloc((size * 3 + 1) * size);
  const plain = Buffer.alloc(size * 3 * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const value = Math.round((heightAt(x, y) + 32768) * 256);
      plain.set([value >> 16, (value >> 8) & 255, value & 255], (y * size + x) * 3);
    }
  }
  for (let y = 0; y < size; y++) {
    const filter = y % 5;
    rows[y * (size * 3 + 1)] = filter;
    for (let i = 0; i < size * 3; i++) {
      const a = i >= 3 ? plain[y * size * 3 + i - 3]! : 0;
      const b = y > 0 ? plain[(y - 1) * size * 3 + i]! : 0;
      const c = i >= 3 && y > 0 ? plain[(y - 1) * size * 3 + i - 3]! : 0;
      const p = a + b - c;
      const [pa, pb, pc] = [Math.abs(p - a), Math.abs(p - b), Math.abs(p - c)];
      const guess = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][filter]!;
      rows[y * (size * 3 + 1) + 1 + i] = plain[y * size * 3 + i]! - guess;
    }
  }
  const chunk = (type: string, body: Buffer): Buffer => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(body.length);
    head.write(type, 4, 'latin1');
    // Die Prüfsumme liest die App nicht.
    return Buffer.concat([head, body, Buffer.alloc(4)]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const data = deflateSync(rows);
  return new Uint8Array(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', data.subarray(0, 100)), chunk('IDAT', data.subarray(100)), chunk('IEND', Buffer.alloc(0))]));
}

/** Tour auf der Straße z = 0 nach Osten, seitlich verrauscht wie ein GPS. */
export function straightTrack(length: number, { loop = false, height = (at: number) => 50 + Math.sin(at / 300) * 2 } = {}): TrackData {
  const count = Math.round(length / 10);
  const at = Array.from({ length: count + 1 }, (_, i) => i * 10);
  return {
    id: 'gpx-erfunden', name: 'Erfunden', theme: 'flach', loop, length: count * 10, createdAt: 1, origin: ORIGIN,
    xs: at, zs: at.map((x) => Math.sin(x / 37) * 3), heights: at.map(height),
  };
}

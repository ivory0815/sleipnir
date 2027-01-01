import { beforeAll, describe, expect, it } from 'vitest';
import { audit, type Report } from '../src/real/audit';
import { buildWorld, type Cell } from '../src/real/build';
import { area } from '../src/real/geometry';
import type { Block, Head, House } from '../src/real/types';
import type { TrackData } from '../src/ride/route';
import { createMap, geometry, straightTrack, terrarium } from './realMap';

type Line = [number, number][];
const box = (x0: number, z0: number, x1: number, z1: number): Line => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];

async function build(track: TrackData, ways: readonly [Line, Record<string, string>][], ground: (x: number, y: number) => number = () => 60): Promise<{ head: Head; blocks: Block[] }> {
  const map = createMap(track.length, [], ways.map(([line, tags], i) => ({ type: 'way', id: i + 1, tags, geometry: geometry(line) })));
  const [cells, blocks, tile] = [new Map<string, Cell>(), [] as Block[], terrarium(ground)];
  const head = await buildWorld(track, {
    ask: (query) => map.ask(query), tile: async () => tile, loadCell: async (key) => cells.get(key) ?? null, saveCell: async (key, cell) => void cells.set(key, cell),
    saveBlock: async (block) => (blocks.push(structuredClone(block)), 1000), progress: () => {}, rest: () => Promise.resolve(), now: () => performance.now(),
  });
  return { head, blocks };
}
/** Zahl der Stellen je Art, nur was es gibt. */
const counts = ({ km: _, ...found }: Report): Record<string, number> => Object.fromEntries(Object.entries(found).filter(([, list]) => list.length > 0).map(([kind, list]) => [kind, list.length]));

describe('Fahrt durch enge Orte und am Fluss', () => {
  const LENGTH = 3000;
  /** Der Fluss fällt mit der Tour um 12 m, die Höhen der Datei springen dabei um bis zu 3 m. */
  const track = straightTrack(LENGTH, { height: (at) => 60 - at * 0.004 + Math.sin(at / 25) * 1.5 + (Math.floor(at / 400) % 2) * 1.5 });
  const street = { highway: 'residential' };
  let world: { head: Head; blocks: Block[] };
  const houses = (): House[] => world.blocks.flatMap((block) => block.houses);
  beforeAll(async () => {
    world = await build(track, [
      [[[-300, 0], [400, 0], [1200, 0], [2000, 0], [3300, 0]], street],
      // Ein einziger langer Fluss, 25 m neben der Straße
      [box(-900, 25, 3900, 95), { natural: 'water' }],
      // Enge Gasse: Wände 2,6 m neben der Mitte, die Karte nennt keine Breite
      ...Array.from({ length: 8 }, (_, i): [Line, Record<string, string>] => [box(300 + i * 14, 2.6, 312 + i * 14, 12), { building: 'yes', 'building:levels': '2' }]),
      ...Array.from({ length: 8 }, (_, i): [Line, Record<string, string>] => [box(300 + i * 14, -12, 312 + i * 14, -2.6), { building: 'yes', 'building:levels': '2' }]),
      // Quer über der Straße: Torhaus, niedriger Schuppen, Dach
      [box(900, -15, 912, 15), { building: 'apartments', 'building:levels': '5' }],
      [box(1000, -8, 1010, 9), { building: 'garage' }],
      [box(1100, -10, 1112, 10), { building: 'roof' }],
      // Quer: Mauer und Zaun am Boden, ein Geländer eine Ebene höher
      [[[1300, -20], [1300, 20]], { barrier: 'wall', height: '2' }],
      [[[1400, -20], [1405, 20]], { barrier: 'fence' }],
      [[[1500, -20], [1500, 20]], { barrier: 'retaining_wall', layer: '1' }],
    ]);
  }, 60_000);

  it('hat keine Stufen, Ecken, kein Wasser über dem Boden und nichts im Weg', () => {
    expect(counts(audit(world.head, world.blocks))).toEqual({});
  });

  it('lässt den Fluss mit der Tour fallen', () => {
    const at = (x: number): number => {
      const all = world.blocks.flatMap(({ waters }) => waters).flatMap(({ rings, levels, level }) => rings.flatMap((ring, i) => ring.map(([px], k) => [Math.abs(px - x), levels?.[i]?.[k] ?? level] as const)));
      return all.reduce((best, point) => (point[0] < best[0] ? point : best))[1];
    };
    expect(at(300) - at(2700)).toBeGreaterThan(6);
    // Benachbarte Blöcke treffen sich auf gleicher Höhe.
    const known = new Map<string, number>();
    for (const { waters } of world.blocks) for (const { rings, levels } of waters) rings.forEach((ring, i) => ring.forEach(([x, z], k) => {
      const height = levels![i]![k]!;
      expect(Math.abs((known.get(`${x} ${z}`) ?? height) - height)).toBeLessThan(0.011);
      known.set(`${x} ${z}`, height);
    }));
  });

  it('öffnet ein Torhaus unten, teilt einen Schuppen und hebt ein Dach', () => {
    const near = (x0: number, x1: number): House[] => houses().filter(({ ring }) => ring.every(([x]) => x > x0 && x < x1));
    const gate = near(895, 917);
    expect(gate.filter(({ lift }) => lift === 0)).toHaveLength(2);
    const [over] = gate.filter(({ lift }) => lift > 0);
    expect(over!.lift).toBeGreaterThan(2.6);
    // Zusammen decken die Teile den ganzen Grundriss, vom Schuppen bleibt über der Straße nichts.
    expect(gate.reduce((sum, { ring }) => sum + Math.abs(area(ring)), 0)).toBeCloseTo(360, 0);
    const shed = near(995, 1015);
    expect(shed).toHaveLength(2);
    expect(shed.every(({ lift, cut }) => lift === 0 && cut)).toBe(true);
    const [roof] = near(1095, 1117);
    expect(roof!.top - roof!.floor).toBeGreaterThan(3);
  });

  it('lässt in Mauern nur eine schmale Lücke und stellt Geländer von Brücken nicht auf den Boden', () => {
    const lines = world.blocks.flatMap(({ barriers }) => barriers).map(({ line }) => line);
    const wall = lines.filter((line) => line.every(([x]) => Math.abs(x - 1300) < 1));
    const length = wall.reduce((sum, line) => sum + Math.abs(line.at(-1)![2] - line[0]![2]), 0);
    expect(length).toBeGreaterThan(35);
    expect(length).toBeLessThan(39);
    expect(lines.some((line) => line.some(([x]) => Math.abs(x - 1500) < 1))).toBe(false);
  });

  it('findet, was nicht stimmt', () => {
    const { head, blocks } = world;
    const broken = structuredClone(blocks);
    const middle = head.path.xs.findIndex((x) => x > 2200);
    const [x, z, y] = [head.path.xs[middle]!, head.path.zs[middle]!, head.path.ys[middle]!];
    const own = broken.find(({ bx, bz }) => bx === Math.floor(x / 512) && bz === Math.floor(z / 512))!;
    own.houses.push({ ...houses()[0]!, ring: box(x - 5, z - 0.3, x + 5, z + 6).slice(0, 4), holes: [], style: 'wohnbau', roof: 'flach', lift: 0, foot: y - 1, floor: y, top: y + 6, box: null });
    own.barriers.push({ kind: 'mauer', high: 1.4, line: [[x + 30, y, z - 5], [x + 30, y, z + 5]] });
    for (const water of own.waters) water.levels = water.levels?.map((list) => list.map((level) => level + 4));
    const ys = Float64Array.from(head.path.ys, (value, i) => value + (i > middle + 60 ? 0.6 : 0));
    const found = counts(audit({ ...head, path: { ...head.path, ys } }, broken));
    expect(Object.keys(found).sort()).toEqual(expect.arrayContaining(['haus', 'knicke', 'mauer', 'stufen', 'wasserBoden', 'wasserFahrbahn']));
    expect([found.haus, found.mauer]).toEqual([1, 1]);
  });
});

it('hebt eine Brücke, auf der die Tour sich selbst kreuzt', async () => {
  // Nach Osten, mit einer Schleife zurück und auf einer Brücke über den Hinweg nach Süden. Das GPS kennt überall dieselbe Höhe.
  const corners: Line = [[0, 0], [900, 0], [900, -400], [450, -400], [450, 500]];
  const points: Line = [];
  for (let i = 1; i < corners.length; i++) {
    const [a, b] = [corners[i - 1]!, corners[i]!];
    const count = Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 10);
    for (let k = i === 1 ? 0 : 1; k <= count; k++) points.push([a[0] + ((b[0] - a[0]) * k) / count, a[1] + ((b[1] - a[1]) * k) / count]);
  }
  const track: TrackData = { ...straightTrack(1000), length: (points.length - 1) * 10, xs: points.map(([x]) => x), zs: points.map(([, z]) => z), heights: points.map(() => 50) };
  const path = { highway: 'cycleway' };
  const { head, blocks } = await build(track, [
    [[[0, 0], [450, 0], [900, 0], [900, -400], [450, -400], [450, -20]], path],
    [[[450, -20], [450, 20]], { ...path, bridge: 'yes', layer: '1' }],
    [[[450, 20], [450, 500]], path],
  ]);
  expect(counts(audit(head, blocks))).toEqual({});
  const at = (wanted: 0 | 1): number => { let best = [Infinity, 0]; head.path.xs.forEach((x, i) => { const away = Math.hypot(x - 450, head.path.zs[i]!); if (head.path.bridge[i] === wanted && away < best[0]!) best = [away, head.path.ys[i]!]; }); return best[1]!; };
  expect(at(1) - at(0)).toBeGreaterThan(4.4);
}, 60_000);

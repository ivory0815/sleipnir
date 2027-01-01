import { beforeAll, describe, expect, it } from 'vitest';
import { corridor, ridesOf } from '../src/real/audit';
import { buildWorld, type Cell } from '../src/real/build';
import { RealRoad } from '../src/real/road';
import { BLOCK, blockKey, type Block, type Head } from '../src/real/types';
import { Bauer, type ComicBlock } from '../src/scene/comic/bauer';
import { stuecke } from '../src/scene/comic/beiwerk';
import type { NetzData } from '../src/scene/comic/netz';
import type { Quality } from '../src/scene/quality';
import { createMap, geometry, straightTrack, terrarium } from './realMap';

type Line = [number, number][];
const box = (x0: number, z0: number, x1: number, z1: number): Line => [[x0, z0], [x1, z0], [x1, z1], [x0, z1], [x0, z0]];
const positionsOf = ({ attributes }: NetzData): ArrayLike<number> => attributes[0]!.array;
const triangles = ({ index }: NetzData): number => index.length / 3;

describe('Blöcke im Comic-Stil', () => {
  let head: Head;
  const blocks = new Map<string, Block>();
  const built: Record<Quality, ComicBlock[]> = { niedrig: [], mittel: [], hoch: [] };
  const bauer = (stufe: Quality): Bauer => new Bauer(head, stufe, async (bx, bz) => blocks.get(blockKey(bx, bz)) ?? null);
  const all = (stufe: Quality, ...arts: string[]): { netz: NetzData; bx: number; bz: number; nummer: number }[] => built[stufe].flatMap(({ bx, bz, netze }) => netze.filter(({ art }) => arts.includes(art)).map(({ netz, nummer }) => ({ netz, bx, bz, nummer })));

  beforeAll(async () => {
    const track = straightTrack(1400);
    const things: readonly [Line, Record<string, string>][] = [
      [[[-300, 0], [600, 0], [1700, 0]], { highway: 'cycleway' }],
      [box(-300, 4, 1700, 300), { landuse: 'grass' }],
      [box(-300, -300, 1700, -4), { natural: 'wood' }],
      // Schattet den Weg: Die Sonne steht im Osten, das Haus daneben ist hoch.
      [box(700, -22, 740, -3), { building: 'apartments', 'building:levels': '9' }],
      [box(100, 60, 220, 120), { natural: 'water' }],
    ];
    const map = createMap(track.length, [], things.map(([line, tags], i) => ({ type: 'way', id: i + 1, tags, geometry: geometry(line) })));
    const [cells, tile] = [new Map<string, Cell>(), terrarium(() => 60)];
    head = await buildWorld(track, {
      ask: (query) => map.ask(query), tile: async () => tile, loadCell: async (key) => cells.get(key) ?? null, saveCell: async (key, cell) => void cells.set(key, cell),
      saveBlock: async (block) => (blocks.set(blockKey(block.bx, block.bz), structuredClone(block)), 1000), progress: () => {}, rest: () => Promise.resolve(), now: () => performance.now(),
    });
    for (const stufe of ['niedrig', 'mittel', 'hoch'] as const) {
      const own = bauer(stufe);
      for (const [bx, bz] of head.blocks) built[stufe].push(await own.block(bx, bz));
    }
  }, 120_000);

  it('hält den Weg frei, auch von Bäumen, Zäunen und Bänken', () => {
    for (const stufe of ['niedrig', 'mittel', 'hoch'] as const) {
      const parts = all(stufe, 'fest', 'nah', 'weit', 'tafeln').map(({ netz, bx, bz }) => ({ positions: positionsOf(netz), index: netz.index, bx, bz }));
      expect(parts.length).toBeGreaterThan(5);
      expect(corridor(ridesOf(head), parts)).toEqual([]);
    }
  });

  it('zählt Lagen ab der Ecke des Blocks: Auf langen Touren bleibt die Grafik genau', () => {
    for (const { netz } of [...all('hoch', 'fest', 'nah', 'weit', 'gras', 'tinte'), ...built.hoch.flatMap(({ kacheln }) => kacheln)]) {
      const list = positionsOf(netz);
      for (let i = 0; i < list.length; i += 3) expect(Math.min(list[i]!, list[i + 2]!) > -80 && Math.max(list[i]!, list[i + 2]!) < BLOCK + 80).toBe(true);
    }
  });

  it('hat jeden nahen Baum in zwei Fassungen am selben Ort, die ferne mit viel weniger Dreiecken', () => {
    const [near, far] = [all('hoch', 'nah'), all('hoch', 'weit')];
    expect(near.map(({ bx, bz, nummer }) => [bx, bz, nummer])).toEqual(far.map(({ bx, bz, nummer }) => [bx, bz, nummer]));
    near.forEach(({ netz }, i) => {
      const other = far[i]!.netz;
      // Derselbe Umriss: Sonst spränge er beim Umschalten.
      expect(Math.hypot(...netz.center.map((value, axis) => value - other.center[axis]!))).toBeLessThan(0.5);
      expect(Math.abs(netz.radius - other.radius)).toBeLessThan(0.5);
    });
    const sum = (list: typeof near): number => list.reduce((total, { netz }) => total + triangles(netz), 0);
    expect(sum(far)).toBeLessThan(sum(near) * 0.55);
  });

  it('deckt den Boden jedes Blocks ohne Lücke und doppelte Kacheln', () => {
    for (const { bx, bz, kacheln } of built.mittel) {
      const area = kacheln.reduce((sum, { side }) => sum + side ** 2, 0);
      const { tiles } = blocks.get(blockKey(bx, bz))!;
      expect(area).toBeGreaterThanOrEqual(tiles.length * 64 ** 2);
      expect(area).toBeLessThanOrEqual(BLOCK ** 2);
      expect(new Set(kacheln.map(({ x, z }) => `${x} ${z}`)).size).toBe(kacheln.length);
    }
    // Unter der Tour sind sie klein.
    const { xs, zs } = head.path;
    const [x, z] = [xs[200]!, zs[200]!];
    const own = built.mittel.find(({ bx, bz }) => bx === Math.floor(x / BLOCK) && bz === Math.floor(z / BLOCK))!;
    expect(own.kacheln.find((tile) => x - own.bx * BLOCK >= tile.x && x - own.bx * BLOCK < tile.x + tile.side && z - own.bz * BLOCK >= tile.z && z - own.bz * BLOCK < tile.z + tile.side)!.side).toBe(32);
  });

  it('baut einen Block immer gleich, egal in welcher Reihenfolge', async () => {
    const [bx, bz] = head.blocks.at(-1)!;
    const again = await bauer('hoch').block(bx, bz);
    const before = built.hoch.find((block) => block.bx === bx && block.bz === bz)!;
    expect(again.netze.map(({ art, netz }) => [art, triangles(netz)])).toEqual(before.netze.map(({ art, netz }) => [art, triangles(netz)]));
  });

  it('kennt den Schatten auf der Fahrlinie', () => {
    const shaded = new Set(built.mittel.flatMap(({ schatten }) => schatten));
    expect([...shaded].some((i) => Math.abs(head.path.xs[i]! - 715) < 40)).toBe(true);
    expect(shaded.size).toBeLessThan(head.path.xs.length);
  });

  it('wirft bei einem fehlenden Block', async () => {
    const [bx, bz] = head.blocks[0]!;
    await expect(new Bauer(head, 'mittel', async () => null).block(bx, bz)).rejects.toThrow('fehlt im Speicher');
    await expect(bauer('mittel').block(9999, 9999)).rejects.toThrow();
  });
});

it('bestreut einen Weg nur einmal, auch wenn die Tour ihn zurückfährt', () => {
  // 400 m nach Osten und auf demselben Weg zurück
  const at = (meter: number): { x: number; z: number; height: number; dirX: number; dirZ: number } => ({ x: meter < 400 ? meter : 800 - meter, z: 0, height: 0, dirX: meter < 400 ? 1 : -1, dirZ: 0 });
  const found = [...stuecke(at, 800, () => 'block').values()].flat();
  expect(found).toHaveLength(25);
  expect(Math.max(...found)).toBe(24);
});

it('hält die Kamera auf Abstand, wo die Datei einen Umweg enthält, den die Karte nicht kennt', () => {
  // 1000 m Datei auf 700 m Weg: Zwischen 400 und 800 m liegen vier Streckenmeter auf einem Meter.
  const count = 351;
  const along = Float64Array.from({ length: 101 }, (_, i) => (i <= 40 ? i * 10 : i <= 80 ? 400 + (i - 40) * 2.5 : 500 + (i - 80) * 10));
  const line = { xs: Float64Array.from({ length: count }, (_, i) => i * 2), ys: new Float64Array(count), zs: new Float64Array(count), bridge: new Uint8Array(count), step: 2, along };
  const road = new RealRoad(line, 1000, false, { length: 1000, loop: false });
  for (const distance of [200, 600, 900]) {
    const [here, view] = [road.at(distance), road.from(distance)];
    expect(view.at(distance).x).toBeCloseTo(here.x, 6);
    expect(here.x - view.at(distance - 4.35).x).toBeCloseTo(4.35, 1);
    expect(view.at(distance + 8).x - here.x).toBeCloseTo(8, 1);
  }
  expect(road.at(600).x - road.at(600 - 4.35).x).toBeLessThan(1.2);
});

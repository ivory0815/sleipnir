import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { Projection } from '../src/osm/classify';
import { OverpassError } from '../src/osm/overpass';
import { blocksOf, buildWorld, type BuildEnv, type Cell } from '../src/real/build';
import { readTerrarium } from '../src/real/elevation';
import { area, clipRing, clipRings, cutLine, inside } from '../src/real/geometry';
import { houseOf, outlineOf, shellsOf, Storeys } from '../src/real/houses';
import { joinCoast, seaIn, seaOf } from '../src/real/coast';
import { cellQuery, readElements, widthOf } from '../src/real/osm';
import { buildPath } from '../src/real/path';
import { RealRoad } from '../src/real/road';
import { heightIn } from '../src/real/shape';
import { BLOCK, BLOCK_CELLS, CELL, LONGEST, VERSION, type Block, type Head, type PathData, type Thing } from '../src/real/types';
import { WorldStore } from '../src/real/worldStore';
import { Track } from '../src/ride/route';
import { sceneOf } from '../src/scene/real/blockScene';
import { courseForWorkout } from '../src/workout/course';
import { createMap, FOREST, geometry, ORIGIN, RIVER, straightTrack, terrarium } from './realMap';

const projection = new Projection(ORIGIN);
const TILE = terrarium((x, y) => 60 + x * 0.01 + y * 0.02);

function environment(length: number, over: Partial<BuildEnv> = {}) {
  const map = createMap(length);
  const cells = new Map<string, Cell>();
  const blocks: Block[] = [];
  const shares: number[] = [];
  const env: BuildEnv = {
    ask: (query) => map.ask(query),
    tile: async () => TILE,
    loadCell: async (key) => cells.get(key) ?? null,
    saveCell: async (key, cell) => void cells.set(key, structuredClone(cell)),
    saveBlock: async (block) => (blocks.push(structuredClone(block)), 1000),
    progress: ({ share }) => void shares.push(share),
    rest: () => Promise.resolve(),
    now: () => performance.now(),
    ...over,
  };
  return { env, map, cells, blocks, shares };
}

describe('Bausteine', () => {
  it('liest Höhenkacheln mit allen Filtern genau', async () => {
    const heights = await readTerrarium(terrarium((x, y) => 100 + Math.sin(x / 9) * 30 + Math.cos(y / 7) * 20));
    for (const [x, y] of [[0, 0], [255, 0], [17, 33], [200, 201], [3, 252], [255, 255]] as const) expect(heights[y * 256 + x]).toBeCloseTo(100 + Math.sin(x / 9) * 30 + Math.cos(y / 7) * 20, 1);
    await expect(readTerrarium(new TextEncoder().encode('<!doctype html><title>Das ist keine Kachel, sondern die App</title>'))).rejects.toThrow('kein PNG');
  });

  it('schneidet Flächen und Linien auf Rechtecke zu', () => {
    const square: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10]];
    expect(clipRing(square, [-5, -5, 20, 20])).toBe(square);
    expect(clipRing(square, [5, 5, 20, 20])).toHaveLength(4);
    expect(clipRing(square, [20, 20, 30, 30])).toEqual([]);
    const cut = clipRings([[[0, 0], [30, 0], [30, 30], [0, 30]], [[10, 10], [20, 10], [20, 20], [10, 20]]], [0, 0, 15, 30])!;
    expect([inside(cut, 5, 5), inside(cut, 12, 15), inside(cut, 25, 5)]).toEqual([true, false, false]);
    expect(cutLine([[0, 0], [10, 0], [20, 0], [30, 0], [30, 50], [12, 50], [12, 1]] as [number, number][], [9, -1, 14, 5])).toEqual([[[0, 0], [10, 0], [20, 0]], [[12, 50], [12, 1]]]);
  });

  it('fügt Relationen zu Umrissen mit Löchern zusammen und übergeht Kaputtes', () => {
    const things = readElements([
      null, 7, { type: 'way' }, { type: 'way', id: 1, tags: { highway: 'path' }, geometry: [null, { lat: 'x' }, ...geometry([[0, 0], [5, 0]])] },
      { type: 'relation', id: 2, tags: { building: 'yes', unbekannt: 'weg' }, members: [
        { type: 'way', role: 'outer', geometry: geometry([[0, 0], [20, 0], [20, 20]]) }, { type: 'way', role: '', geometry: geometry([[0, 0], [0, 20], [20, 20]]) },
        { type: 'way', role: 'inner', geometry: geometry([[5, 5], [9, 5], [9, 9], [5, 5]]) }, { type: 'node', role: 'outer' },
      ] },
    ], new Projection(ORIGIN));
    expect(things.map(({ id, line }) => [id, line.length])).toEqual([['w1', 2], ['r2/0', 5]]);
    expect(things[1]).toMatchObject({ tags: { building: 'yes' } });
    expect(things[1]!.tags).not.toHaveProperty('unbekannt');
    expect(things[1]!.holes).toHaveLength(1);
  });

  it('fragt nur ein Rechteck, mit Grenzen für Zeit und Speicher', () => {
    const query = cellQuery({ south: 1, west: 2, north: 1.01, east: 2.02 });
    expect(query).toContain('[timeout:55][maxsize:268435456]');
    expect(query).toContain('way["building"](1.00000,2.00000,1.01000,2.02000);');
    expect(query).toContain('is_in(1.00500,2.01000)->.i;');
    expect(query.length).toBeLessThan(6000);
  });

  it('kennt Breiten und lässt Unsinn nicht durch', () => {
    expect([widthOf({ highway: 'residential' }), widthOf({ highway: 'secondary', lanes: '3' }), widthOf({ highway: 'path', width: '900' }), widthOf({ highway: 'proposed' }), widthOf({})].map((width) => Math.round(width * 10) / 10)).toEqual([7, 10.3, 1.8, 0, 0]);
  });

  it('setzt Gebäudeteile an die Stelle des Umrisses und schätzt auf dem Land niedrig', () => {
    const box = (x: number, wide: number): [number, number][] => [[x, 0], [x + wide, 0], [x + wide, 10], [x, 10], [x, 0]];
    const things: Thing[] = [
      { id: 'w1', tags: { building: 'yes' }, line: box(0, 20) },
      { id: 'w2', tags: { 'building:part': 'yes', 'building:levels': '7' }, line: box(0, 10) },
      { id: 'w3', tags: { 'building:part': 'yes' }, line: box(10, 10) },
      { id: 'w4', tags: { building: 'yes' }, line: box(300, 12) },
      { id: 'w5', tags: { building: 'yes', location: 'underground' }, line: box(400, 12) },
    ];
    const shells = shellsOf(things);
    expect(shells.map(({ id }) => id).sort()).toEqual(['w2', 'w3', 'w4']);
    const lonely = houseOf(things[3]!.tags, outlineOf(things[3]!)!, new Storeys(shells), () => 5, () => null, 20);
    expect(lonely).toMatchObject({ levels: 2, style: 'wohnbau', roof: 'sattel', floor: 5 });
  });
});

describe('Küste', () => {
  const wet = (seas: ReturnType<typeof seaIn>, x: number, z: number): boolean => (seas ?? []).some(({ line, holes }) => inside([line, ...holes], x, z));
  const box = [0, 0, 100, 100] as [number, number, number, number];

  it('legt das Wasser rechts der Linie, egal in wie vielen Stücken sie kommt', () => {
    // Nach Osten gezogen: Süden (z groß) ist Wasser.
    const lines = joinCoast([[[50, 40], [150, 40]], [[-50, 40], [50, 40]]]);
    expect(lines).toHaveLength(1);
    const seas = seaIn(lines, box);
    expect([wet(seas, 50, 80), wet(seas, 50, 20)]).toEqual([true, false]);
    const back = seaIn([[[150, 40], [-50, 40]]], box);
    expect([wet(back, 50, 80), wet(back, 50, 20)]).toEqual([false, true]);
  });

  it('kennt Inseln, Buchten und Landzungen', () => {
    // Insel: Land innen, also gegen den Uhrzeigersinn auf der Karte
    const island = seaIn([[[40, 40], [40, 60], [60, 60], [60, 40], [40, 40]]], box);
    expect([wet(island, 50, 50), wet(island, 10, 10), wet(island, 90, 90)]).toEqual([false, true, true]);
    // Zwei Küsten mit einem Sund dazwischen
    const sound = seaIn([[[-10, 30], [110, 30]], [[110, 70], [-10, 70]]], box);
    expect([wet(sound, 50, 10), wet(sound, 50, 50), wet(sound, 50, 90)]).toEqual([false, true, false]);
    expect(seaIn([[[200, 200], [300, 300]]], box)).toBeNull();
    // Reißt die Linie mitten im Quadrat ab, wird nichts geflutet.
    expect(seaIn([[[-10, 30], [50, 30]]], box)).toBeNull();
  });

  it('füllt offenes Meer hinter der Küste und lässt das Land trocken', () => {
    const things = seaOf([[[-50, 40], [350, 40]]], [[0, 0], [1, 0], [0, 1], [0, 2], [0, -1]], 100);
    const at = (x: number, z: number): boolean => things.some(({ line, holes = [] }) => inside([line, ...holes], x, z));
    expect([at(50, 80), at(150, 80), at(50, 150), at(50, 250), at(50, 20), at(50, -50)]).toEqual([true, true, true, true, false, false]);
    expect(things.every(({ line }) => Math.abs(area(line)) > 1)).toBe(true);
  });
});

describe('Weg', () => {
  const street = (z: number, tags = { highway: 'residential' }, id = 'w1'): Thing => ({ id, tags, line: Array.from({ length: 30 }, (_, i) => [i * 50 - 100, z] as const) });

  it('liegt auf der Straße, rechts der Mitte, und übersetzt Streckenmeter ohne Sprung', () => {
    const track = straightTrack(1000);
    const { points, step, along, jumps, offsets } = buildPath(track, [street(0), street(90, undefined, 'w2')]);
    expect(jumps).toBe(0);
    expect(offsets[1]).toBeLessThan(6);
    for (const { z } of points.slice(20, -20)) expect(z).toBeCloseTo(7 / 2 - 1.3, 1);
    expect(along[0]).toBe(0);
    expect(along.at(-1)).toBeCloseTo((points.length - 1) * step, 6);
    for (let i = 1; i < along.length; i++) expect(along[i]! - along[i - 1]!).toBeGreaterThan(5);
    // Höhe bleibt die der App
    const course = new Track(track);
    points.forEach(({ y }, i) => expect(Math.abs(y - course.heightAt((i * step * track.length) / ((points.length - 1) * step)))).toBeLessThan(0.15));
  });

  it('folgt ohne passende Karte dem aufgezeichneten Verlauf', () => {
    const { points, offsets } = buildPath(straightTrack(800), [street(400)]);
    expect(offsets[1]).toBeLessThan(3);
    expect(points.every(({ way }) => way === 'frei')).toBe(true);
  });

  it('gibt einem doppelt befahrenen Ort eine Höhe', () => {
    // Hin und zurück auf derselben Straße, zurück meldet das GPS 3 m mehr.
    const out = straightTrack(1000, { height: () => 50 });
    const track = { ...out, length: 2000, xs: [...out.xs, ...out.xs.slice(0, -1).reverse()], zs: [...out.zs, ...out.zs.slice(0, -1).reverse()], heights: [...out.heights, ...out.heights.slice(1).map((_, i) => 50 + Math.min(3, i * 0.1))] };
    const { points, heightGap } = buildPath(track, [street(0)]);
    const middle = points.length / 4;
    const [a, b] = [points[Math.round(middle)]!, points[Math.round(middle * 3)]!];
    expect(Math.abs(a.y - b.y)).toBeLessThan(0.4);
    expect(heightGap).toBeGreaterThan(1);
    expect(heightGap).toBeLessThan(2.2);
  });
});

describe('Welt', () => {
  const LENGTH = 1800;
  const track = straightTrack(LENGTH);
  const run = environment(LENGTH);
  let head: Head;
  const heightsOf = ({ heights }: Block): number[] => { let value = 0; return heights.map((by) => (value += by)); };
  beforeAll(async () => { head = await buildWorld(track, run.env); });

  it('passt an Blockgrenzen auf den Zentimeter', () => {
    const [row, all] = [BLOCK_CELLS + 3, new Map(run.blocks.map((block) => [`${block.bx} ${block.bz}`, { block, y: heightsOf(block) }]))];
    let compared = 0;
    for (const { block, y } of all.values()) {
      const east = all.get(`${block.bx + 1} ${block.bz}`);
      const south = all.get(`${block.bx} ${block.bz + 1}`);
      const moved = ({ moved }: Block, pick: (c: number, r: number) => boolean): string => JSON.stringify(moved.filter(([at]) => pick(at % (BLOCK_CELLS + 1), Math.floor(at / (BLOCK_CELLS + 1)))).map(([, x, z]) => [x, z]));
      for (let i = 0; i <= BLOCK_CELLS; i++) {
        if (east) { compared++; expect(y[(i + 1) * row + BLOCK_CELLS + 1]).toBe(east.y[(i + 1) * row + 1]); }
        if (south) { compared++; expect(y[(BLOCK_CELLS + 1) * row + i + 1]).toBe(south.y[row + i + 1]); }
      }
      if (east) expect(moved(block, (c) => c === BLOCK_CELLS)).toBe(moved(east.block, (c) => c === 0));
    }
    expect(compared).toBeGreaterThan(2000);
  });

  it('setzt jedes Haus in Reichweite genau einmal, am echten Ort mit Innenhof', () => {
    const houses = run.blocks.flatMap(({ houses }) => houses);
    expect(new Set(houses.map(({ ring }) => ring.map(String).sort().join())).size).toBe(houses.length);
    const near = houses.filter(({ ring }) => ring.some(([x, z]) => Math.abs(z) < 30 && x > 0 && x < LENGTH));
    const wanted = Array.from({ length: LENGTH / 50 }, (_, i) => i * 50).filter((x) => x % 200 !== 0 && !(x > RIVER.from - 40 && x < RIVER.to + 40)).length * 2;
    expect(near).toHaveLength(wanted);
    const court = houses.find(({ holes }) => holes.length > 0)!;
    expect(court).toMatchObject({ levels: 5, style: 'altbau', roof: 'mansarde' });
    expect(head.stats.houses).toBe(houses.length);
  });

  it('hält den Boden unter der Tour auf der Höhe der App, außer auf der Brücke', () => {
    const { path } = head;
    const course = new Track(track);
    const road = new RealRoad(path, head.length, head.loop, course);
    const at = new Map(run.blocks.map((block) => [`${block.bx} ${block.bz}`, { bx: block.bx, bz: block.bz, heights: heightsOf(block) }]));
    for (let distance = 0; distance < LENGTH; distance += 25) {
      const { x, z, height } = road.at(distance);
      expect(Math.abs(height - course.heightAt(distance))).toBeLessThan(0.3);
      const { heights, bx, bz } = at.get(`${Math.floor(x / BLOCK)} ${Math.floor(z / BLOCK)}`)!;
      const ground = heights[(Math.round((z - bz * BLOCK) / 3.2) + 1) * (BLOCK_CELLS + 3) + Math.round((x - bx * BLOCK) / 3.2) + 1]! / 100;
      if (x > RIVER.from + 10 && x < RIVER.to - 10) expect(ground).toBeLessThan(height - 2);
      else if (x < RIVER.from - 30 || x > RIVER.to + 30) expect(Math.abs(ground - height)).toBeLessThan(0.25);
    }
    expect([...path.bridge].filter(Boolean).length * path.step).toBeGreaterThan(60);
    expect(run.blocks.some(({ decks }) => decks.some(({ kind }) => kind === 'tour'))).toBe(true);
  });

  it('lässt im Wald Bäume wachsen, auf der Lichtung und der Straße nicht', () => {
    const trees = run.blocks.flatMap(({ trees }) => trees);
    const between = (x0: number, x1: number, z0: number, z1: number): number => trees.filter(([x, z]) => x > x0 && x < x1 && z > z0 && z < z1).length;
    expect(between(FOREST.x0, FOREST.x1, FOREST.z0, FOREST.z1)).toBeGreaterThan(300);
    expect(between(452, 548, 272, 328)).toBe(0);
    expect(trees.every(([, z]) => Math.abs(z - 2.45) > 3)).toBe(true);
    // Die einzeln eingetragenen Bäume am Straßenrand
    expect(between(55, 265, 5, 12)).toBe(10);
  });

  it('meldet den Fortschritt steigend und zeichnet Brücken über Blockgrenzen nur einmal', () => {
    expect(run.shares.every((share, i) => i === 0 || share >= run.shares[i - 1]!)).toBe(true);
    expect(run.shares.at(-1)).toBe(1);
    const scenes = run.blocks.map((block) => sceneOf(block, head.path));
    for (const { city } of scenes) {
      for (const { center } of city) {
        // Netze ragen höchstens um eine Brückenlänge über ihren Block hinaus.
        expect(center[0]).toBeGreaterThan(-40);
        expect(center[0]).toBeLessThan(BLOCK + 40);
        expect(center[2]).toBeGreaterThan(-40);
      }
    }
    // Ohne Zahlen, die keine sind
    for (const { city } of scenes) for (const { positions } of city) expect(positions.every(Number.isFinite)).toBe(true);
  });

  it('setzt nach einem Abbruch mit den geholten Karten fort und kommt zum selben Ergebnis', async () => {
    const first = environment(LENGTH);
    let count = 0;
    const { ask } = first.env;
    first.env.ask = (query, waiting) => (++count > 2 ? Promise.reject(new OverpassError('busy', 'Der Kartendienst ist gerade ausgelastet.')) : ask(query, waiting));
    await expect(buildWorld(track, first.env)).rejects.toMatchObject({ name: 'RealError', kind: 'busy', message: 'Der Kartendienst ist gerade ausgelastet.' });
    expect(first.cells.size).toBe(2);
    expect(first.blocks).toHaveLength(0);
    first.env.ask = ask;
    const again = await buildWorld(track, first.env);
    expect(first.map.asked.length).toBe(run.map.asked.length);
    expect(new Set(first.map.asked).size).toBe(run.map.asked.length);
    expect(again.stats.houses).toBe(head.stats.houses);
    expect(first.blocks).toEqual(run.blocks);
  });

  it('teilt eine Anfrage, deren Antwort zu groß ist', async () => {
    const own = environment(600);
    const { ask } = own.env;
    let refused = 0;
    own.env.ask = (query, waiting) => (refused++ === 0 ? Promise.reject(new OverpassError('heavy', 'zu groß')) : ask(query, waiting));
    const small = straightTrack(600);
    const [whole, parts] = [environment(600), await buildWorld(small, own.env)];
    expect(parts.stats.houses).toBe((await buildWorld(small, whole.env)).stats.houses);
    expect(own.map.asked.length).toBe(whole.map.asked.length + 3);
  });

  it('lehnt zu lange Touren und solche ohne Ort ab, bevor es ins Netz geht', async () => {
    const { env, map } = environment(100);
    await expect(buildWorld({ ...track, length: LONGEST + 1 }, env)).rejects.toMatchObject({ kind: 'long' });
    const { origin: _, ...lost } = track;
    await expect(buildWorld(lost, env)).rejects.toMatchObject({ kind: 'place' });
    expect(map.asked).toHaveLength(0);
  });

  it('hört früh auf, wenn der Kartendienst die Gegend nicht kennt', async () => {
    let [asked, tiles] = [0, 0];
    const { env, blocks } = environment(30_000, { ask: async () => (asked++, []), tile: async () => (tiles++, TILE) });
    await expect(buildWorld(straightTrack(30_000), env)).rejects.toMatchObject({ name: 'RealError', kind: 'blank', message: expect.stringContaining('außerhalb seines Gebiets') });
    expect([blocks.length, tiles]).toEqual([0, 0]);
    // 30 km sind über 40 Anfragen. Nach der Hälfte der Tour steht fest, dass es sich nicht lohnt.
    expect(asked).toBeLessThan(26);
  });

  it('baut eine Tour, die nur ein Stück weit aus dem Gebiet herausführt, und sagt, wie viel fehlt', async () => {
    const own = environment(6000);
    const { ask } = own.env;
    // Östlich von x = 4100 kennt der Dienst nichts.
    own.env.ask = async (query, waiting) => ((await ask(query, waiting)) as { geometry?: { lon: number }[] }[]).filter(({ geometry: line }) => line?.every(({ lon }) => lon < projection.toEarth({ x: 4100, z: 0 }).lon));
    own.env.ask = ((inner) => async (query: string, waiting: () => void) => [...(await inner(query, waiting)), { type: 'way', id: 1, tags: { highway: 'secondary' }, geometry: geometry([[-1000, 0], [4000, 0]]) }])(own.env.ask);
    const { stats } = await buildWorld(straightTrack(6000), own.env);
    expect(stats.blank).toBeGreaterThan(0.25);
    expect(stats.blank).toBeLessThan(0.35);
  });

  it('lässt an der Küste das Meer überall gleich hoch, ohne Ufer mitten im Wasser', async () => {
    const own = environment(2600);
    // Land im Norden, Meer ab z = 60
    const map = createMap(2600, [[[-9000, 60], [9000, 60]]], [{ type: 'way', id: 1, tags: { highway: 'residential' }, geometry: geometry([[-900, 0], [3500, 0]]) }]);
    const { stats } = await buildWorld(straightTrack(2600), { ...own.env, ask: (query) => map.ask(query) });
    expect(stats.requests).toBe(map.asked.length);
    expect(map.asked.filter((query) => query.includes('coastline'))).toHaveLength(1);
    const seas = own.blocks.flatMap(({ waters }) => waters);
    expect(new Set(seas.map(({ level }) => level)).size).toBe(1);
    const south = own.blocks.filter(({ bz }) => bz >= 1);
    expect(south.length).toBeGreaterThan(3);
    // Offenes Meer: volle Fläche, Grund unter dem Spiegel, kein Eckpunkt an ein Ufer gerückt
    for (const block of south) {
      expect(block.moved).toHaveLength(0);
      expect(block.waters).toHaveLength(1);
      expect(Math.abs(area(block.waters[0]!.rings[0]!))).toBeCloseTo(BLOCK ** 2, 0);
    }
    expect(own.blocks.filter(({ bz }) => bz < 0).every(({ waters }) => waters.length === 0)).toBe(true);
  });

  it('fährt ohne Brücke über das Wasser, wo nur eine Fähre geht', async () => {
    const own = environment(1500);
    const map = createMap(1500, [], [{ type: 'way', id: 1, tags: { natural: 'water' }, geometry: geometry([[500, -2000], [900, -2000], [900, 2000], [500, 2000], [500, -2000]]) }]);
    const { path } = await buildWorld(straightTrack(1500, { height: (at) => (at > 480 && at < 920 ? 45 : 50) }), { ...own.env, ask: (query) => map.ask(query) });
    const level = own.blocks.flatMap(({ waters }) => waters)[0]!.level;
    path.xs.forEach((x, i) => x > 520 && x < 880 && expect(path.ys[i]!).toBeGreaterThan(level + 0.5));
  });

  it('baut einen Tunnel, wo genug Berg darüber liegt, über Blockgrenzen ohne Lücke', async () => {
    const own = environment(2000);
    const road = (id: number, x0: number, x1: number, tags = {}): Record<string, unknown> => ({ type: 'way', id, tags: { highway: 'secondary', ...tags }, geometry: geometry([[x0, 0], [x1, 0]]) });
    const map = createMap(2000, [], [
      road(1, -200, 700), road(2, 700, 1300, { tunnel: 'yes' }), road(3, 1300, 2300),
      // Eine Straße und ein Haus genau darüber
      { type: 'way', id: 4, tags: { highway: 'residential' }, geometry: geometry([[1000, -300], [1000, 300]]) },
      { type: 'way', id: 5, tags: { building: 'house' }, geometry: geometry([[950, -5], [965, -5], [965, 8], [950, 8], [950, -5]]) },
    ]);
    // Berg von 60 m Höhe quer über der Mitte
    const count = 2 ** 14 * 256;
    const tile = async (zoom: number, tx: number, ty: number): Promise<Uint8Array> => terrarium((px) => {
      expect(2 ** zoom * 256).toBe(count);
      const { x } = projection.toMap(ORIGIN.lat, ((tx * 256 + px) / count) * 360 - 180);
      return ty >= 0 ? 50 + 60 * Math.max(0, Math.cos(Math.min(Math.PI / 2, Math.abs(x - 1000) / 400))) : 0;
    });
    const { path } = await buildWorld(straightTrack(2000, { height: () => 50 }), { ...own.env, tile, ask: (query) => map.ask(query) });
    const bores = own.blocks.flatMap(({ bores = [] }) => bores).sort((a, b) => a.sections[0]![0] - b.sections[0]![0]);
    expect(bores.length).toBeGreaterThan(1);
    expect(bores.map(({ portals }) => portals)).toEqual([[true, false], ...bores.slice(2).map(() => [false, false]), [false, true]]);
    for (let i = 1; i < bores.length; i++) expect(bores[i]!.sections[0]).toEqual(bores[i - 1]!.sections.at(-1));
    const [first, last] = [bores[0]!.sections[0]![0], bores.at(-1)!.sections.at(-1)![0]];
    expect(first).toBeGreaterThan(690);
    expect(last).toBeLessThan(1310);
    expect(last - first).toBeGreaterThan(300);
    // Die Straße bleibt frei, darüber liegt Berg.
    for (const { sections } of bores) for (const [, y, , , , ...over] of sections) expect(over[2]! - y).toBeGreaterThan(5.9);
    path.ys.forEach((y) => expect(Math.abs(y - 50)).toBeLessThan(0.3));
    // Haus, Straße und Boden stehen oben auf dem Berg, nicht auf der Fahrbahn der Röhre.
    const [house] = own.blocks.flatMap(({ houses }) => houses);
    expect(house!.floor).toBeGreaterThan(75);
    const groundAt = (x: number, z: number): number => { const block = own.blocks.find(({ bx, bz }) => bx === Math.floor(x / BLOCK) && bz === Math.floor(z / BLOCK))!; return heightIn(Int32Array.from(heightsOf(block)), block.bx, block.bz, x, z); };
    for (let z = -60; z <= 60; z += 5) expect(groundAt(1000, z)).toBeGreaterThan(75);
    for (let x = first + 5; x < last - 5; x += 5) expect(groundAt(x, 2.45)).toBeGreaterThan(55.9);
    for (const x of [first - 8, last + 8]) expect(Math.abs(groundAt(x, 2.45) - 50)).toBeLessThan(0.3);
    expect([...path.bridge].filter((kind) => kind === 2).length * path.step).toBeGreaterThan(300);
    // Vor beiden Portalen ist der Boden offen, sonst versperrte er die Einfahrt.
    const cut = own.blocks.flatMap(({ bx, bz, cut: faces = [] }) => faces.map((face) => [bx * BLOCK + ((face >> 1) % BLOCK_CELLS) * CELL, bz * BLOCK + Math.floor((face >> 1) / BLOCK_CELLS) * CELL] as const));
    for (const portal of [first, last]) expect(cut.filter(([x]) => Math.abs(x - portal) < 9).length).toBeGreaterThan(3);
    expect(cut.every(([x, z]) => Math.min(Math.abs(x - first), Math.abs(x - last)) < 9 && Math.abs(z) < 11)).toBe(true);
    const bored = own.blocks.filter(({ bores }) => bores);
    // Welten der Fassung 1 kennen weder Löcher noch eine eigene Fahrbahn der Röhre und zeichnen ihren Deckel weiter.
    const older = bored.map(({ cut: _, bores, ...block }) => ({ ...block, bores: bores!.map(({ under: _own, ...bore }) => bore) }));
    const size = (blocks: Block[]): number => blocks.flatMap((block) => sceneOf(block, path).city).reduce((sum, { positions }) => sum + positions.length, 0);
    expect(size(older)).toBeGreaterThan(size(bored));
    const scenes = bored.map((block) => sceneOf(block, path));
    for (const { city } of scenes) for (const { positions } of city) expect(positions.every(Number.isFinite)).toBe(true);
  });

  it('speichert blockweise, gilt erst mit Kopf und lässt sich löschen', async () => {
    const store = new WorldStore('probe-welten');
    const [block] = run.blocks;
    await store.saveBlock('a', undefined, block!);
    await store.saveBlock('ab', undefined, block!);
    await store.saveCell('a', '0/0', { query: 'q', things: [], votes: [] });
    await store.saveTile('a', '14/1/2', TILE);
    expect(await store.tile('a', '14/1/2')).toEqual(new Uint8Array(TILE));
    expect(await store.overview()).toMatchObject({ heads: [], started: ['a'] });
    expect(await store.head('a')).toBeNull();
    await store.finish({ ...head, id: 'a' });
    expect(await store.tile('a', '14/1/2')).toBeNull();
    expect((await store.overview()).heads.map(({ id }) => id)).toEqual(['a']);
    expect((await store.head('a'))!.path.xs).toBeInstanceOf(Float64Array);
    expect(await store.block({ id: 'a' }, block!.bx, block!.bz)).toEqual(block);
    expect(await store.cell('a', '0/0')).toBeNull();
    await store.finish({ ...head, id: 'alt', version: 0 });
    expect(await store.head('alt')).toBeNull();
    expect(await store.overview()).toMatchObject({ outdated: ['alt'], started: [] });
    await store.remove('a');
    expect([await store.head('a'), await store.block({ id: 'a' }, block!.bx, block!.bz)]).toEqual([null, null]);
    expect(await store.block({ id: 'ab' }, block!.bx, block!.bz)).toEqual(block);
  });

  it('lässt eine ältere Welt fahrbar, bis die neue fertig ist', async () => {
    const store = new WorldStore('probe-neu');
    const block = run.blocks.find(({ bx }) => bx < 0)!;
    const at = [block.bx, block.bz] as const;
    const marked = (trees: number): Block => ({ ...block, trees: block.trees.slice(0, 1).map(([x, z, kind]) => [x, z, kind, trees]) });
    await store.saveBlock('t', undefined, block);
    await store.finish({ ...head, id: 't', version: 1 });
    expect((await store.overview()).heads).toMatchObject([{ id: 't', version: 1 }]);
    // Abgebrochen: alles wie vorher
    const shelf = await store.begin('t');
    await store.saveBlock('t', shelf, marked(1));
    await store.saveCell('t', '0/0', { query: 'q', things: [], votes: [] });
    expect(await store.block((await store.head('t'))!, ...at)).toEqual(block);
    await store.discard('t');
    expect(await store.block({ id: 't', shelf }, ...at)).toBeNull();
    expect(await store.overview()).toMatchObject({ heads: [{ id: 't', version: 1 }], started: [] });
    expect(await store.block((await store.head('t'))!, ...at)).toEqual(block);
    // Fertig: Die neue löst die alte ab, auch mehrmals hintereinander.
    for (const round of [1, 2, 3]) {
      const own = await store.begin('t');
      await store.saveBlock('t', own, marked(round));
      await store.finish({ ...head, id: 't', version: VERSION, shelf: own });
      const now = (await store.head('t'))!;
      expect(await store.block(now, ...at)).toEqual(marked(round));
      expect(await store.block({ id: 't' }, ...at)).toBeNull();
      expect(await store.block({ id: 't', shelf: own === 'a' ? 'b' : 'a' }, ...at)).toBeNull();
    }
    await store.remove('t');
    expect(await store.overview()).toMatchObject({ heads: [], outdated: [], started: [] });
  });
});

describe('Lage beim Fahren', () => {
  const steps = (road: RealRoad, from: number, to: number): { step: number; turn: number }[] =>
    Array.from({ length: Math.round((to - from) / 0.5) }, (_, i) => {
      const [a, b] = [road.at(from + i * 0.5), road.at(from + (i + 1) * 0.5)];
      return { step: Math.hypot(b.x - a.x, b.z - a.z), turn: Math.acos(Math.min(1, a.dirX * b.dirX + a.dirZ * b.dirZ)) };
    });
  const lay = (points: [number, number][], length: number, step: number): PathData => ({
    step, xs: Float64Array.from(points, ([x]) => x), zs: Float64Array.from(points, ([, z]) => z), ys: new Float64Array(points.length).fill(5), bridge: new Uint8Array(points.length),
    along: Float64Array.from({ length: Math.round(length / 10) + 1 }, (_, i) => (i / Math.round(length / 10)) * (points.length - 1) * step),
  });

  it('läuft auf Runden ohne Naht weiter, auch vor dem Start', () => {
    const count = 500;
    const radius = (count * 2) / (Math.PI * 2);
    const path = lay(Array.from({ length: count + 1 }, (_, i) => [Math.cos((i / count) * Math.PI * 2) * radius, Math.sin((i / count) * Math.PI * 2) * radius]), 980, 2);
    const road = new RealRoad(path, 980, true, { length: 980, loop: true });
    for (const { step, turn } of steps(road, -20, 2000)) {
      expect(step).toBeLessThan(0.56);
      expect(step).toBeGreaterThan(0.44);
      expect(turn).toBeLessThan(0.02);
    }
  });

  it('wendet im Training am Ziel und am Start, ohne zu springen', () => {
    const route = new Track(straightTrack(1000));
    const course = courseForWorkout(route, [{ kind: 'work', seconds: 3600, percent: 60 }] as unknown as Parameters<typeof courseForWorkout>[1]);
    expect(course.length).toBe(2000);
    const road = new RealRoad(lay(Array.from({ length: 501 }, (_, i) => [i * 2, 0]), 1000, 2), 1000, false, course);
    for (const { step, turn } of steps(road, 0, 4300)) {
      expect(step).toBeLessThan(0.62);
      expect(step).toBeGreaterThan(0.35);
      expect(turn).toBeLessThan(0.3);
    }
    expect(road.at(500).dirX).toBeCloseTo(1);
    expect(road.at(1500)).toMatchObject({ x: 500 });
    expect(road.at(1500).dirX).toBeCloseTo(-1);
    // Alles bleibt auf dem flachen Streifen neben der Linie.
    for (let at = 0; at < 4000; at += 3) expect(Math.abs(road.at(at).z)).toBeLessThan(5.2);
  });

  it('fährt vor dem Start und hinter dem Ziel geradeaus', () => {
    const road = new RealRoad(lay(Array.from({ length: 501 }, (_, i) => [i * 2, 0]), 1000, 2), 1000, false, { length: 1000, loop: false });
    expect(road.at(-5).x).toBeCloseTo(-5);
    expect(road.at(1012).x).toBeCloseTo(1012);
  });

  it('kennt die Blöcke rings um die Tour', () => {
    const blocks = blocksOf({ xs: [100, 200], zs: [100, 100] });
    expect(blocks).toContainEqual([0, 0]);
    expect(blocks.length).toBeGreaterThan(8);
    expect(blocks.length).toBeLessThan(17);
  });
});

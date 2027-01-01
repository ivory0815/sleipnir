import { describe, expect, it } from 'vitest';
import { Projection } from '../src/osm/classify';
import { buildWorld } from '../src/real/build';
import { cellQuery } from '../src/real/osm';
import { poiOf } from '../src/real/poi';
import type { Bau, Block, Head } from '../src/real/types';
import { BUILT_IN } from '../src/ride/routes';
import { Bauer } from '../src/scene/comic/bauer';
import { ABSTAND, reihe, stelleAuf, type Fund, type Ort, type Wesen } from '../src/scene/comic/felddinge';
import type { Flaeche } from '../src/scene/comic/flur';
import { Leben, type Tier } from '../src/scene/comic/leben';
import { Abschnitt } from './erfundeneWelt';
import { createMap, geometry, ORIGIN, straightTrack, terrarium } from './realMap';

/** Eine gerade Tour bei z = 256 durch einen Block mit einer einzigen Fläche. */
const ort = (name: Flaeche, more: Partial<Ort> = {}): Ort => ({
  bx: 0, bz: 0, stufe: 'mittel', half: 0, flaeche: (_x, z) => (Math.abs(z - 256) < 2 ? 'asphalt' : name), heightAt: () => 10,
  clear: (_x, z, most) => Math.min(most, Math.abs(z - 256)), taken: () => false,
  stellen: Array.from({ length: 5 }, (_, i) => ({ nummer: i + 40, x: (i + 0.5) * ABSTAND, z: 256, dirX: 1, dirZ: 0 })), ...more,
});
const LUFT: ReadonlySet<Tier> = new Set<Tier>(['schwarm', 'greif', 'falter', 'ente', 'voegel']);
/** Orte, die ein Tier auf seinem Weg betritt. */
const wegOf = ({ x, z, turn, weg }: Wesen): [number, number][] => Array.from({ length: Math.ceil(weg) + 1 }, (_, i) => [x + Math.sin(turn) * Math.min(i, weg), z + Math.cos(turn) * Math.min(i, weg)]);

describe('Dinge auf den Feldern', () => {
  it('hängen nur vom Ort ab und passen zur Fläche', () => {
    const listsOf = ({ bauten, wesen, baeume }: Fund): Fund => ({ bauten, wesen, baeume });
    expect(listsOf(stelleAuf(ort('wiese')))).toEqual(listsOf(stelleAuf(ort('wiese'))));
    const artsOn = (name: Flaeche): Set<string> => { const fund = stelleAuf(ort(name)); return new Set([...fund.bauten, ...fund.wesen].map(({ art }) => art)); };
    expect([...artsOn('stoppeln')].some((art) => ['ballen', 'strohstapel', 'traktor'].includes(art))).toBe(true);
    for (const art of artsOn('raps')) expect(['kuh', 'schaf', 'pferd', 'hund', 'huhn']).not.toContain(art);
    expect([...artsOn('koppel')].some((art) => ['pferd', 'kuh', 'schaf'].includes(art))).toBe(true);
  });

  it('lassen den Weg frei, auch wo Tiere laufen', () => {
    for (const name of ['wiese', 'stoppeln', 'acker', 'raps', 'park', 'hof', 'koppel'] as const) {
      const { bauten, wesen, baeume } = stelleAuf(ort(name, { stufe: 'hoch' }));
      expect(bauten.length + wesen.length, name).toBeGreaterThan(3);
      for (const { art, z } of bauten) expect(Math.abs(z - 256), art).toBeGreaterThan(2.5);
      for (const [, z] of baeume) expect(Math.abs(z - 256)).toBeGreaterThan(5);
      for (const own of wesen) if (!['schwarm', 'greif'].includes(own.art)) for (const [, z] of wegOf(own)) expect(Math.abs(z - 256), own.art).toBeGreaterThan(2.4);
    }
  });

  it('stehen auf nichts, was schon da ist, und nicht am Steilhang', () => {
    expect(stelleAuf(ort('wiese', { taken: () => true })).bauten).toEqual([]);
    const steep = stelleAuf(ort('wiese', { heightAt: (x) => x * 1.5 }));
    expect(steep.bauten.filter(({ art }) => art !== 'zaun')).toEqual([]);
  });

  it('setzen Enten nur auf Wasser', () => {
    const lake = stelleAuf(ort('wasser')).wesen;
    expect(lake.some(({ art }) => art === 'ente')).toBe(true);
    for (const { art, up = 0 } of lake) expect(art === 'ente' || up > 10, art).toBe(true);
    expect(stelleAuf(ort('wiese')).wesen.some(({ art }) => art === 'ente')).toBe(false);
  });

  it('kommen gleich oft und ohne feste Folge', () => {
    const list = ['a', 'b', 'c', 'd', 'e'];
    const found = Array.from({ length: 50 }, (_, i) => reihe(list, i, 3));
    for (const item of list) expect(found.filter((own) => own === item)).toHaveLength(10);
    expect(new Set(Array.from({ length: 10 }, (_, lap) => found.slice(lap * 5, lap * 5 + 5).join(''))).size).toBeGreaterThan(5);
    expect(reihe(list, -3, 3)).toBeDefined();
  });
});

describe('Tiere', () => {
  it('haben jedes ein Netz mit gültigen Zahlen, sparsam gebaut', () => {
    for (const art of ['kuh', 'schaf', 'pferd', 'reh', 'hase', 'storch', 'hund', 'katze', 'huhn', 'ente', 'voegel', 'schwarm', 'greif', 'falter', 'traktor'] as const) {
      for (const pick of [0, 0.3, 0.6, 0.99]) {
        const own = new Leben(0, 0);
        own.add({ art, x: 5, y: 2, z: 7, turn: 1, weg: 4, pick, size: 1, along: 0, across: 0, ground: [0.5, 0.8, 0.3] });
        const { attributes, index, radius } = own.build()!;
        for (const { array, name } of attributes) expect(array.every(Number.isFinite), `${art} ${name}`).toBe(true);
        expect(index.length / 3, art).toBeLessThan(1600);
        expect(radius, art).toBeGreaterThan(4);
        // Nichts ragt unter den Boden.
        const [local, joint] = [attributes.find(({ name }) => name === 'lokal')!.array, attributes.find(({ name }) => name === 'gelenk')!.array];
        if (!LUFT.has(art)) for (let i = 0; i < local.length / 3; i++) if (joint[i * 4 + 2] !== 6) expect(local[i * 3 + 1]!, art).toBeGreaterThan(-0.12);
      }
    }
  });
});

describe('Auf den festen Strecken', () => {
  it.each(['auenrunde', 'huegelland', 'fjellrunde'])('%s: überall etwas zu sehen, nichts auf der Straße', async (id) => {
    const route = BUILT_IN.find((own) => own.id === id)!;
    const world = new Abschnitt(route, 300, 2700);
    const bauer = new Bauer(world.welt.head, 'mittel', async (bx, bz) => world.block(bx, bz));
    const grund = (bauer as unknown as { grund(bx: number, bz: number): Promise<{ block: Block; bauten: Bau[]; wesen: Wesen[] }> }).grund.bind(bauer);
    const all: Pick<Fund, 'bauten' | 'wesen'> = { bauten: [], wesen: [] };
    for (const { bx, bz } of world.blocks) { const own = await grund(bx, bz); all.bauten.push(...own.bauten); all.wesen.push(...own.wesen); }
    const wrong: string[] = [];
    for (const own of all.wesen) {
      if (own.up) continue;
      for (const [x, z] of wegOf(own)) {
        if (world.land(x, z).road < 5) wrong.push(`${own.art} auf der Straße: ${x.toFixed(0)}/${z.toFixed(0)}`);
        if (own.art !== 'ente' && own.art !== 'voegel' && world.water(x, z) > world.ground.at(x, z) + 0.1) wrong.push(`${own.art} im Wasser: ${x.toFixed(0)}/${z.toFixed(0)}`);
      }
    }
    expect(wrong.slice(0, 8)).toEqual([]);
    // Alle 250 m ist im Umkreis von 90 m etwas Lebendiges oder Gebautes.
    const things = [...all.bauten.filter(({ art }) => art !== 'zaun' && art !== 'fels' && art !== 'tafel'), ...all.wesen.filter(({ art }) => art !== 'falter')];
    for (let along = 400; along < 2600; along += 250) {
      const near = [0, 60, 120, 180, 240].some((by) => { const { x, z } = route.at(along + by); return things.some((own) => Math.hypot(own.x - x, own.z - z) < 90); });
      expect(near, `${id} bei ${along} m`).toBe(true);
    }
  }, 120_000);
});

describe('Echte Dinge aus der Karte', () => {
  it('fragt nach ihnen und kennt ihre Bilder', () => {
    const query = cellQuery({ south: 1, west: 2, north: 1.01, east: 2.02 });
    for (const word of ['hunting_stand', 'wayside_cross', 'generator:source', 'minor_line', 'animal_keeping']) expect(query).toContain(word);
    expect(poiOf({ historic: 'memorial', memorial: 'stolperstein' })).toBeNull();
    expect(poiOf({ amenity: 'shelter', shelter_type: 'public_transport' })).toBeNull();
    expect(poiOf({ man_made: 'silo', building: 'silo' })).toBeNull();
    expect(poiOf({ tourism: 'information', information: 'guidepost' })?.art).toBe('wegweiser');
  });

  it('stellt sie an ihren Ort, rückt sie aus dem Weg und spannt Leitungen von Mast zu Mast', async () => {
    const projection = new Projection(ORIGIN);
    let id = 1;
    const way = (points: [number, number][], tags: Record<string, string>): Record<string, unknown> => ({ type: 'way', id: id++, tags, geometry: geometry(points) });
    const node = (x: number, z: number, tags: Record<string, string>): Record<string, unknown> => ({ type: 'node', id: id++, tags, ...projection.toEarth({ x, z }) });
    const blocks: Block[] = [];
    const map = createMap(1000, [], [
      way([[-200, 0], [300, 0], [1200, 0]], { highway: 'cycleway' }),
      way([[-300, -300], [1300, -300], [1300, 300], [-300, 300], [-300, -300]], { landuse: 'farmland' }),
      way([[400, -250], [420, -60], [440, 90], [460, 260]], { power: 'line' }),
      way([[600, 40], [612, 40], [612, 52], [600, 52], [600, 40]], { man_made: 'silo' }),
      node(100, 1, { amenity: 'bench' }), node(200, 30, { amenity: 'hunting_stand' }), node(700, 150, { power: 'generator', 'generator:source': 'wind' }),
      node(800, -9, { historic: 'wayside_cross' }), node(820, 900, { historic: 'wayside_cross' }),
    ]);
    const head: Head = await buildWorld(straightTrack(1000), {
      ask: (query) => map.ask(query), tile: async () => terrarium(() => 60), loadCell: async () => null, saveCell: async () => { throw new Error('voll'); },
      saveBlock: async (block) => (blocks.push(block), 1), progress() {}, rest: async () => {}, now: () => 0,
    });
    const all = blocks.flatMap(({ bauten = [] }) => bauten);
    const of = (art: Bau['art']): Bau[] => all.filter((own) => own.art === art);
    expect(['bank', 'hochsitz', 'windrad', 'kreuz', 'silo'].map((art) => of(art as Bau['art']).length)).toEqual([1, 1, 1, 1, 1]);
    // Die Bank stand mitten auf dem Weg.
    const [bench] = of('bank');
    expect(head.path.xs.reduce((least, x, i) => Math.min(least, Math.hypot(x - bench!.x, head.path.zs[i]! - bench!.z)), Infinity)).toBeGreaterThan(2);
    expect(of('silo')[0]!.size).toBeCloseTo(6.77, 1);
    expect(of('strommast')).toHaveLength(4);
    expect(of('leitung')).toHaveLength(3);
    for (const { line } of of('leitung')) for (const [x, y, z] of line!.slice(0, 2)) expect(of('strommast').some((own) => Math.hypot(own.x - x, own.z - z) < 0.1 && Math.abs(own.y - y) < 0.1)).toBe(true);
  });
});

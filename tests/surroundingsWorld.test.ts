import { beforeAll, describe, expect, it } from 'vitest';
import { importGpx } from '../src/ride/gpx';
import { Track, type TrackData } from '../src/ride/route';
import { BUILT_IN } from '../src/ride/routes';
import { cellCount, type Spot, type Surroundings } from '../src/ride/surroundings';
import { beside, StreckenGelaende } from '../src/erfunden/gelaende';
import { armLine, cornersOf, footingOf, placesOf, reach, touching } from '../src/erfunden/orte';
import { inside } from '../src/real/geometry';
import type { ComicBlock } from '../src/scene/comic/bauer';
import { Abschnitt, NOTHING_WRONG, triangles } from './erfundeneWelt';
import { tour, track } from './gpxFiles';
import { mapAround, mapped } from './mapVillage';

const base = (climb: number, kilometers = 9): TrackData => importGpx(new TextEncoder().encode(track(tour(kilometers, { climb, jitter: 3 }))), 'x.gpx', 'gpx-test', 1).data;
/** Setzt eine Umgebung aus Mustern zusammen, die sich wiederholen. */
const dressed = (data: TrackData, left: string, right: string, spots: Spot[] = []): Track => {
  const count = cellCount(data.length);
  const fill = (pattern: string): string => pattern.repeat(Math.ceil(count / pattern.length)).slice(0, count);
  const surroundings: Surroundings = { left: fill(left), right: fill(right), spots: spots.filter(({ along }) => along < data.length), loadedAt: 1 };
  return new Track({ ...data, surroundings });
};

const mixed = 'f'.repeat(12) + 's'.repeat(12) + 'b'.repeat(8) + 'n'.repeat(10) + 'g'.repeat(8);
const crowded: Spot[] = Array.from({ length: 40 }, (_, index): Spot[] => [
  { kind: 'bruecke', along: 260 + index * 700, side: 0 },
  { kind: 'kirche', along: 520 + index * 600, side: index % 2 ? 45 : -160 },
  { kind: 'haus', along: 410 + index * 330, side: index % 2 ? 22 : -30 },
]).flat().sort((a, b) => a.along - b.along);

/** Dichter Ort mit Seen und Brücken mitten darin: Häuser und Abzweige kommen dem Wasser überall in die Quere. */
const flooded = (climb: number): Track => {
  const data = base(climb);
  const { left, right } = dressed(data, mixed, 'g'.repeat(9) + mixed).data.surroundings!;
  return mapped(data, mapAround(data, { dense: true, towns: [[100, 4200]] }), { left, right, spots: crowded.filter(({ kind, along }) => kind !== 'haus' && along < data.length) });
};

describe.each([
  ['flach', dressed(base(0), mixed, 'g'.repeat(9) + mixed, crowded)],
  ['hügelig', dressed(base(120), 'g'.repeat(9) + mixed, mixed, crowded)],
  ['nur Wasser', dressed(base(25), 's', 's', crowded)],
  ['Häuser und Abzweige', flooded(0)],
  ['Häuser und Abzweige, hügelig', flooded(120)],
] as const)('Erfundene Landschaft mit Umgebung: %s', (_name, route) => {
  const world = new Abschnitt(route, 1000, 3300);
  const { ground } = world;
  let drawn: ComicBlock[];
  beforeAll(async () => void (drawn = await world.drawn('hoch')), 120_000);

  it('hat Gewässer, und man sieht sie', () => {
    const { waters } = (world.welt as unknown as { land: StreckenGelaende }).land;
    expect(waters.lakes.length + waters.streams.length).toBeGreaterThan(2);
    let seen = 0;
    for (let along = 1200; along < 3200; along += 13) for (let side = -190; side <= 190; side += 10) {
      const { x, z } = beside(route.at(along), side);
      if (world.water(x, z) > ground.at(x, z)) seen++;
    }
    expect(seen).toBeGreaterThan(60);
  });

  it('Wasser liegt im Gelände: nie über der Straße, nie mit freiem Rand', () => {
    expect(world.audit()).toMatchObject(NOTHING_WRONG);
  });

  it('nichts wächst oder steht im Wasser oder auf der Straße', () => {
    const wrong: string[] = [];
    for (const [x, z, kind] of world.blocks.flatMap(({ trees }) => trees)) {
      if (world.land(x, z).road < 6) wrong.push(`${kind} an der Straße: ${x}/${z}`);
      if (world.water(x, z) > ground.at(x, z) + 0.05) wrong.push(`${kind} im Wasser: ${x}/${z}`);
    }
    for (const { ring, type } of world.blocks.flatMap(({ houses }) => houses)) for (const [x, z] of ring) if (world.water(x, z) > ground.at(x, z)) wrong.push(`${type} im Wasser: ${x}/${z}`);
    for (const { art, x, y, z } of world.blocks.flatMap(({ bauten = [] }) => bauten)) {
      if (art === 'ballon' || art === 'zaun' || art === 'tor') continue;
      if (world.water(x, z) > ground.at(x, z)) wrong.push(`${art} im Wasser: ${x}/${z}`);
      if (Math.abs(y - ground.at(x, z)) > 0.15) wrong.push(`${art} schwebt: ${x}/${z}`);
    }
    expect(wrong.slice(0, 12)).toEqual([]);
    expect(world.obstacles(drawn)).toEqual([]);
  });
});

describe('Häuser und Abzweige nach der Karte', () => {
  const data = base(60);
  const route = mapped(data, mapAround(data));
  const places = placesOf(route)!;
  const { buildings } = route.data.surroundings!.plan!;

  it('Häuser stehen am richtigen Streckenmeter auf der richtigen Seite, nie ineinander und nie auf der Straße', () => {
    expect(places.homes.length).toBeGreaterThan(buildings.length * 0.8);
    const wrong: string[] = [];
    for (const home of places.homes) {
      const from = buildings.some(([along, side]) => Math.abs(along - home.along) <= 7 && Math.sign(side) === Math.sign(home.side) && Math.abs(Math.abs(home.side) - Math.abs(side)) < 14);
      if (!from) wrong.push(`Haus ohne Vorlage bei ${home.along} m, ${home.side.toFixed(0)} m`);
      if (cornersOf(footingOf(route.at(home.along), home)).some(({ x, z }) => (x - route.at(home.along).x) ** 2 + (z - route.at(home.along).z) ** 2 < 7 ** 2)) wrong.push(`Haus an der Straße bei ${home.along} m`);
    }
    const footings = places.homes.map((home) => ({ home, footing: footingOf(route.at(home.along), home) }));
    for (const [index, one] of footings.entries()) for (const two of footings.slice(index + 1)) if (touching(one.footing, two.footing, 0.3)) wrong.push(`Häuser ineinander bei ${one.home.along} und ${two.home.along} m`);
    expect(wrong).toEqual([]);
    // Gedreht wie auf der Karte: Die meisten Fronten schauen zur Straße.
    const facing = places.homes.filter(({ side, turn }) => Math.cos(turn + (Math.sign(side) * Math.PI) / 2) > 0.6).length;
    expect(facing).toBeGreaterThan(places.homes.length * 0.85);
  });

  it('wo die Karte Häuser hat, kommen keine erfundenen dazu, sonst bleibt der Ort aufgefüllt', () => {
    const roofs = (own: Track): number => new Set(new Abschnitt(own, 0, 2400).blocks.flatMap(({ houses }) => houses.map(({ ring }) => String(ring[0])))).size;
    const town = { left: 'b'.repeat(cellCount(data.length)), right: 'b'.repeat(cellCount(data.length)), spots: [] };
    const filled = roofs(new Track({ ...data, surroundings: { ...town, loadedAt: 1 } }));
    expect(filled).toBeGreaterThan(40);
    expect(roofs(mapped(data, [], town))).toBe(filled);
    const church = mapAround(data).filter((element) => (element as { tags: { building?: string } }).tags.building === 'church');
    expect(roofs(mapped(data, church, town))).toBeLessThan(filled * 0.95);
  });

  it('Abzweige sind gemalt, beginnen am Rand der Fahrbahn und bleiben frei', () => {
    const world = new Abschnitt(route, 300, 1400);
    const land = (world.welt as unknown as { land: StreckenGelaende }).land;
    const strokes = world.blocks.flatMap(({ strokes }) => strokes).filter(({ kind }) => kind === 'asphalt' || kind === 'kiesweg');
    const [trees, houses] = [world.blocks.flatMap(({ trees }) => trees), world.blocks.flatMap(({ houses }) => houses)];
    const wrong: string[] = [];
    let seen = 0;
    for (const arm of places.arms) {
      if (arm.along < 320 || arm.along > 1380 || reach(route, land, arm) === 0) continue;
      seen++;
      const { x, z, dirX, dirZ, start } = armLine(route.at(arm.along), arm);
      const own = strokes.filter(({ line: [a, b] }) => Math.abs((b![0] - a![0]) * dirZ - (b![1] - a![1]) * dirX) < 1 && Math.abs((a![0] - x) * dirZ - (a![1] - z) * dirX) < 0.5);
      if (own.length === 0) { wrong.push(`Abzweig ${arm.along} fehlt`); continue; }
      const [first] = own[0]!.line;
      if (land.at(first![0], first![1]).road > 4.2) wrong.push(`Abzweig ${arm.along} beginnt neben der Fahrbahn`);
      for (let far = start + 3; far < start + arm.length; far += 3) {
        const [px, pz] = [x + dirX * far, z + dirZ * far];
        if (world.water(px, pz) > ground(world, px, pz)) wrong.push(`Abzweig ${arm.along} im Wasser`);
        if (trees.some(([tx, tz]) => Math.hypot(tx - px, tz - pz) < arm.half)) wrong.push(`Baum auf Abzweig ${arm.along}`);
        if (houses.some(({ ring }) => inside([ring], px, pz))) wrong.push(`Haus auf Abzweig ${arm.along}`);
      }
    }
    expect(seen).toBeGreaterThan(7);
    expect(wrong.slice(0, 12)).toEqual([]);
  });
});
const ground = (world: Abschnitt, x: number, z: number): number => world.ground.at(x, z);

describe('Aufwand mit echter Umgebung', () => {
  it('bleibt auch im dichtesten Fall nah an dem der festen Strecken', async () => {
    const load = async (route: Track, from: number): Promise<number> => triangles(await new Abschnitt(route, from, from + 600).drawn('mittel'), 'fest', 'weit', 'tinte', 'tafeln', 'schrift');
    const built: number[] = [];
    for (const [id, from] of [['auenrunde', 0], ['huegelland', 0], ['wolkenpass', 2200]] as const) built.push(await load(BUILT_IN.find((route) => route.id === id) as Track, from));
    const most = Math.max(...built);
    const found: Record<string, number> = {};
    for (const letter of ['b', 'f', 'g', 'w', 'n', 'l', 'v', 'h', 'r', 's', '.', mixed]) found[letter.slice(0, 3)] = await load(dressed(base(120), letter, letter, crowded), 2400);
    const data = base(0);
    found['Karte'] = await load(mapped(data, mapAround(data, { dense: true, towns: [[100, 8900]] })), 1200);
    if (process.env['ZEIGEN']) throw new Error(JSON.stringify({ built, found }));
    for (const [name, sum] of Object.entries(found)) expect(sum, name).toBeLessThan(most * 1.1);
  }, 180_000);
});

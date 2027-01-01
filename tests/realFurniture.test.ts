import { beforeAll, describe, expect, it } from 'vitest';
import { Projection } from '../src/osm/classify';
import { buildWorld } from '../src/real/build';
import { looksOf } from '../src/real/furniture';
import { cellQuery } from '../src/real/osm';
import type { Block, Furniture, PathData } from '../src/real/types';
import { sceneOf } from '../src/scene/real/blockScene';
import { signOf } from '../src/scene/real/signs';
import { createMap, geometry, ORIGIN, straightTrack, terrarium } from './realMap';

const projection = new Projection(ORIGIN);
const TILE = terrarium(() => 60);

describe('Schilder', () => {
  it('liest Nummern, Wörter und Tempo und übergeht Freitext', () => {
    expect(looksOf('DE:205;DE:237')).toEqual(['achtung', 'rad']);
    expect([looksOf('DE:274-30'), looksOf('DE:274[50]'), looksOf('DE:274-56', '60'), looksOf('maxspeed', '80')]).toEqual([['tempo30'], ['tempo50'], [], ['tempo80']]);
    expect([looksOf('DE:274.1'), looksOf('DE:274.1-30'), looksOf('city_limit'), looksOf('stop')]).toEqual([['zone30'], ['zone30'], ['ort'], ['stop']]);
    expect(looksOf('Hier darf nur gehen, wer Schuhe trägt')).toEqual([]);
    expect(looksOf('DE:240,1022-10')).toEqual(['radfuss']);
  });

  it('hat zu jedem gelesenen Schild ein Bild', () => {
    for (const code of ['206', '205', '306', '301', '267', '274.1', '325', '250', '283', '237', '239', '240', '314', '350', '310', '224', '209', '220', '101', ...[20, 30, 40, 50, 60, 70, 80, 100].map((speed) => `274-${speed}`)]) {
      const [look] = looksOf(`DE:${code}`);
      const sign = signOf(look!);
      expect(sign, code).not.toBeNull();
      // Alles liegt in der Ebene, nichts greift auf das Nachbarbild über.
      for (const [x, y] of sign!.outline) { const [u, v] = sign!.uv(x, y); expect(u > 0 && u < 1 && v < 0 && v > -1).toBe(true); }
    }
    expect(signOf('gibt es nicht')).toBeNull();
  });
});

describe('Am Straßenrand', () => {
  const blocks: Block[] = [];
  let path: PathData;
  let id = 1;
  const way = (points: [number, number][], tags: Record<string, string>): Record<string, unknown> => ({ type: 'way', id: id++, tags, geometry: geometry(points) });
  const node = (x: number, z: number, tags: Record<string, string>): Record<string, unknown> => ({ type: 'node', id: id++, tags, ...projection.toEarth({ x, z }) });
  const all = (kind: Furniture['kind']): Furniture[] => blocks.flatMap(({ furniture }) => furniture!).filter((item) => item.kind === kind);

  beforeAll(async () => {
    const elements = [
      way([[-200, 0], [300, 0], [500, 0], [700, 0], [1200, 0]], { highway: 'secondary' }),
      way([[300, -300], [300, 0], [300, 300]], { highway: 'residential' }),
      way([[700, 300], [700, 40], [700, 0]], { highway: 'residential' }),
      node(300, 0, { highway: 'traffic_signals' }),
      node(500, 0, { highway: 'crossing', crossing: 'marked' }),
      node(700, 40, { highway: 'give_way' }),
      node(100, 6, { highway: 'street_lamp' }),
      node(130, 6, { highway: 'street_lamp' }),
      // Mitten auf der Linie der Tour, weit weg und in einem Haus: bleibt weg.
      node(160, 2.45, { highway: 'street_lamp' }),
      node(160, 400, { highway: 'street_lamp' }),
      node(200, 20, { highway: 'street_lamp' }),
      way([[190, 12], [210, 12], [210, 28], [190, 28], [190, 12]], { building: 'yes' }),
      node(400, 6, { highway: 'bus_stop', shelter: 'yes' }),
      node(600, 6, { traffic_sign: 'DE:274-50' }),
      node(620, -6, { traffic_sign: 'DE:306', direction: 'E' }),
    ];
    const map = createMap(1000, [], elements);
    ({ path } = await buildWorld(straightTrack(1000), {
      ask: (query) => map.ask(query), tile: async () => TILE, loadCell: async () => null, saveCell: async () => { throw new Error('voll'); },
      saveBlock: async (block) => (blocks.push(block), 1), progress() {}, rest: async () => {}, now: () => 0,
    }));
  });

  it('fragt danach in einer eigenen Ausgabe am Ende', () => {
    const lines = cellQuery({ south: 1, west: 2, north: 1.01, east: 2.02 }).split('\n');
    expect(lines.at(-3)).toMatch(/^\(node\["highway"~"\^\(traffic_signals\|crossing\|street_lamp\|bus_stop\|stop\|give_way\)\$"\].*\);out qt;$/);
  });

  it('stellt an der Kreuzung je Zufahrt eine Ampel rechts neben die Fahrbahn, dem Verkehr zugewandt', () => {
    const lights = all('ampel');
    expect(lights).toHaveLength(4);
    for (const { x, z, turn } of lights) {
      const [fx, fz] = [Math.sin(turn), Math.cos(turn)];
      // Wer auf sie zufährt, fährt gegen ihre Blickrichtung zur Kreuzung hin, und sie steht rechts von ihm.
      const [dx, dz] = [300 - x, 0 - z];
      expect(dx * -fx + dz * -fz).toBeGreaterThan(3);
      expect(dx * fz + dz * -fx).toBeLessThan(-3);
    }
    // Entlang der Tour ist Grün.
    expect(lights.map(({ look, turn }) => [Math.abs(Math.sin(turn)) > 0.7, look![0]]).sort()).toEqual([[false, 'rot'], [false, 'rot'], [true, 'gruen'], [true, 'gruen']]);
  });

  it('dreht Laternen und Haltestellen zur Straße und lässt weg, was im Weg stünde', () => {
    expect(all('laterne').map(({ x }) => Math.round(x)).sort((a, b) => a - b)).toEqual([100, 130]);
    for (const { turn, high } of all('laterne')) { expect(Math.cos(turn)).toBeCloseTo(-1); expect(high).toBe(8); }
    const [stop] = all('halt');
    expect(stop).toMatchObject({ roof: true, look: ['halt'] });
    expect(Math.cos(stop!.turn)).toBeCloseTo(-1);
  });

  it('richtet Schilder nach der Seite der Straße, der Angabe oder der nächsten Kreuzung', () => {
    const signs = new Map(all('schild').map((sign) => [sign.look![0], sign]));
    // Südlich der Straße fährt man nach Osten: Das Schild zeigt nach Westen.
    expect(Math.sin(signs.get('tempo50')!.turn)).toBeCloseTo(-1);
    expect(Math.sin(signs.get('vorfahrt')!.turn)).toBeCloseTo(1);
    // Vorfahrt achten auf dem Weg nach Norden zur Hauptstraße: rechts, also östlich, und nach Süden gewandt.
    expect(signs.get('achtung')!.x).toBeGreaterThan(703);
    expect(Math.cos(signs.get('achtung')!.turn)).toBeCloseTo(1);
  });

  it('malt den Zebrastreifen quer über die Straße', () => {
    const stripes = blocks.flatMap(({ dashes }) => dashes).filter(([, , , , , , wide]) => wide === 0.5);
    expect(stripes.length).toBeGreaterThan(5);
    for (const [x0, , z0, x1, , z1] of stripes) { expect(Math.abs(x1 - x0)).toBeCloseTo(3.2, 1); expect(z1).toBeCloseTo(z0, 1); expect(Math.abs(z0)).toBeLessThan(3.75); }
  });

  it('zeichnet alles mit gültigen Zahlen und lädt Welten ohne diese Angaben weiter', () => {
    for (const block of blocks) {
      const scene = sceneOf(block, path);
      for (const { positions, normals, colors } of scene.city) expect([...positions, ...normals, ...colors].every(Number.isFinite)).toBe(true);
      const size = (own: typeof block): number => sceneOf(own, path).city.reduce((sum, { positions }) => sum + positions.length, 0);
      const { furniture, ...older } = block;
      if (furniture!.length > 0) expect(size(block)).toBeGreaterThan(size(older));
      else expect(size(block)).toBe(size(older));
    }
  });
});

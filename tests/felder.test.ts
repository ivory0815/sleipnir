import { describe, expect, it } from 'vitest';
import type { Block, Point2, Stroke } from '../src/real/types';
import { BLOCK } from '../src/real/types';
import { Flur, fruchtAt, isWeg, laengs, schlaegeIn, Siedlung } from '../src/scene/comic/flur';

const square = (x0: number, z0: number, x1: number, z1: number): Point2[] => [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
const blockOf = (more: Partial<Block>): Block => ({ bx: 0, bz: 0, areas: [], waters: [], houses: [], strokes: [], ...more }) as Block;
const road: Stroke = { kind: 'asphalt', width: 6, line: [[-100, 0], [400, 0]], walk: true };

describe('Schläge', () => {
  it('sind in Nachbarblöcken dieselben', () => {
    const key = ({ ring }: { ring: Point2[] }): string => ring.map((p) => p.map((v) => v.toFixed(3)).join(' ')).join(',');
    const [left, right] = [[0, 0, BLOCK, BLOCK], [BLOCK, 0, BLOCK * 2, BLOCK]].map((box) => new Map(schlaegeIn(box as [number, number, number, number]).felder.map((own) => [key(own), own.crop])));
    const shared = [...left!].filter(([name]) => right!.has(name));
    expect(shared.length).toBeGreaterThan(2);
    for (const [name, crop] of shared) expect(right!.get(name)).toBe(crop);
  });

  it('decken das Land bis auf schmale Raine und tragen verschiedene Früchte', () => {
    const crops = new Map<string | null, number>();
    for (let x = -2000; x < 2000; x += 13) for (let z = -2000; z < 2000; z += 17) { const crop = fruchtAt(x, z); crops.set(crop, (crops.get(crop) ?? 0) + 1); }
    const all = [...crops.values()].reduce((sum, count) => sum + count, 0);
    expect(crops.get(null)! / all).toBeLessThan(0.09);
    expect(crops.size).toBeGreaterThan(8);
    for (const [crop, count] of crops) if (crop) expect(count / all, crop).toBeLessThan(0.3);
  });
});

describe('Flur', () => {
  it('kennt Wege, Wasser und Häuser über den Flächen, Unbekanntes ist grün', () => {
    const house = { ring: square(100, 100, 112, 110), holes: [], style: 'wohnbau' } as unknown as Block['houses'][number];
    const flur = new Flur(blockOf({ areas: [{ kind: 'wiese', rings: [square(0, 0, 300, 90)] }], waters: [{ level: 0, rings: [square(200, 20, 240, 60)] }], houses: [house] }), [{ ...road, walk: false }], true);
    expect([flur.at(50, 1), flur.at(50, 40), flur.at(220, 40), flur.at(105, 105), flur.at(105, 115), flur.at(400, 400)]).toEqual(['asphalt', 'wiese', 'wasser', 'haus', 'hof', '']);
    expect(isWeg(flur.at(50, 1))).toBe(true);
    const green = new Uint8Array(BLOCK ** 2 / 8);
    flur.begruenen(green);
    const grows = (x: number, z: number): boolean => !!(green[(z * BLOCK + x) >> 3]! & (1 << ((z * BLOCK + x) & 7)));
    expect([grows(50, 1), grows(50, 40), grows(220, 40), grows(105, 105), grows(400, 400)]).toEqual([false, true, false, false, true]);
  });

  it('lässt Gehwege nur, wo Häuser stehen, und hält die Straße zusammen', () => {
    const parts = new Siedlung([{ ring: square(0, 10, 12, 20) }]).strassen([road]);
    expect(parts.map(({ walk }) => walk)).toEqual([false, true, false]);
    expect(parts[0]!.line[0]).toEqual([-100, 0]);
    expect(parts.at(-1)!.line.at(-1)).toEqual([400, 0]);
    for (let i = 1; i < parts.length; i++) expect(parts[i]!.line[0]).toEqual(parts[i - 1]!.line.at(-1));
    expect(new Siedlung([]).strassen([{ ...road, walk: false }])).toEqual([{ ...road, walk: false }]);
  });

  it('legt Reihen längs der längsten Kante', () => {
    expect(Math.abs(Math.cos(laengs(square(0, 0, 100, 20))))).toBeCloseTo(1);
    expect(Math.abs(Math.sin(laengs(square(0, 0, 20, 100))))).toBeCloseTo(1);
  });
});

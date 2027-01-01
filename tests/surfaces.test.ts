import { describe, expect, it } from 'vitest';
import { BUILT_IN } from '../src/ride/routes';
import { BLOCK, BLOCK_CELLS } from '../src/real/types';
import { HEIGHT_ROW } from '../src/real/shape';
import { bau } from '../src/scene/comic/bauten';
import { ROAD_HALF } from '../src/erfunden/gelaende';
import { SONNE, WURF } from '../src/scene/comic/sonne';
import { Abschnitt } from './erfundeneWelt';

describe.each(BUILT_IN.map((route) => [route.name, new Abschnitt(route, 0, 1500)] as const))('Nähte der Blöcke: %s', (_name, world) => {
  it('Nachbarn haben am gemeinsamen Rand dieselben Höhen', () => {
    const heights = ({ heights }: (typeof world.blocks)[number]): Int32Array => { let sum = 0; return Int32Array.from(heights, (by) => (sum += by)); };
    let compared = 0;
    for (const one of world.blocks) {
      for (const two of world.blocks) {
        if (two.bx - one.bx !== 1 || two.bz !== one.bz) continue;
        const [left, right] = [heights(one), heights(two)];
        for (let row = 0; row < HEIGHT_ROW; row++) {
          expect(left[row * HEIGHT_ROW + BLOCK_CELLS + 1]).toBe(right[row * HEIGHT_ROW + 1]);
          compared++;
        }
      }
    }
    expect(compared).toBeGreaterThan(300);
  });

  it('Fahrbahn und Randlinien laufen über jede Blockgrenze weiter', () => {
    const { route } = world;
    const strokes = world.blocks.flatMap(({ strokes }) => strokes).filter(({ kind }) => kind === 'landstrasse');
    const covered = (x: number, z: number): boolean => strokes.some(({ line }) => line.some((a, i) => {
      const b = line[i + 1];
      if (!b) return false;
      const long = (b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2;
      const t = Math.min(1, Math.max(0, ((x - a[0]) * (b[0] - a[0]) + (z - a[1]) * (b[1] - a[1])) / long));
      return Math.hypot(a[0] + (b[0] - a[0]) * t - x, a[1] + (b[1] - a[1]) * t - z) < 0.2;
    }));
    const edges = world.blocks.flatMap(({ dashes }) => dashes).filter(([, , , , , , wide]) => wide === 0.16);
    let crossed = 0;
    for (let along = 2; along < 1400; along += 2) {
      const [a, b] = [route.at(along), route.at(along + 2)];
      if (Math.floor(a.x / BLOCK) === Math.floor(b.x / BLOCK) && Math.floor(a.z / BLOCK) === Math.floor(b.z / BLOCK)) continue;
      crossed++;
      const bridge = world.piece.path.bridge[Math.round(along / world.piece.path.step)];
      if (!bridge) expect(covered((a.x + b.x) / 2, (a.z + b.z) / 2), `${along} m`).toBe(true);
      // Beide Randlinien sind auch hier da.
      expect(edges.filter(([x0, , z0, x1, , z1]) => Math.hypot((x0 + x1) / 2 - a.x, (z0 + z1) / 2 - a.z) < ROAD_HALF + 3).length, `${along} m`).toBeGreaterThanOrEqual(2);
    }
    expect(crossed).toBeGreaterThan(0);
  });
});

describe('Schatten', () => {
  it('fallen von der Sonne weg und so lang, wie der Körper hoch ist', () => {
    // Der Wurf je Meter Höhe zeigt der Sonne entgegen und passt zu ihrer Höhe.
    expect(WURF[0] * SONNE[0] + WURF[1] * SONNE[2]).toBeLessThan(0);
    expect(Math.hypot(...WURF)).toBeCloseTo(Math.hypot(SONNE[0], SONNE[2]) / SONNE[1], 6);
  });

  it('hat jedes Ding am Straßenrand, das auf dem Boden steht', () => {
    const at = { x: 10, y: 5, z: -20, turn: 0.7, text: '3 km' };
    for (const art of ['tor', 'tafel', 'ballen', 'hochsitz', 'silo', 'kreuz', 'denkmal', 'bank', 'tisch', 'huette', 'brunnen', 'infotafel', 'vogelscheuche', 'heuschober', 'strohstapel', 'scheite', 'stamm', 'mensch', 'fahne', 'fels'] as const) {
      const balls = bau(null, null, { art, ...at });
      expect(balls.length, art).toBeGreaterThan(0);
      for (const [x, z, high, radius] of balls) {
        expect(Math.hypot(x - at.x, z - at.z), art).toBeLessThan(6);
        expect(high, art).toBeGreaterThanOrEqual(0);
        expect(radius, art).toBeGreaterThan(0);
      }
    }
  });
});

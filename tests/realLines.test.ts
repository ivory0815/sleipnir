import { describe, expect, it } from 'vitest';
import type { Point2, Stroke } from '../src/real/types';
import { kerbs, rounded } from '../src/scene/real/lines';

const road = (line: Point2[], width = 7, more: Partial<Stroke> = {}): Stroke => ({ kind: 'asphalt', width, line, walk: true, ...more });
const tour = (z: number): Point2[] => Array.from({ length: 101 }, (_, i) => [i * 2 - 100, z]);

describe('Bordsteine', () => {
  const at = (list: ReturnType<typeof kerbs>, x: number, z: number, most = 0.3): boolean =>
    list.some(({ line }) => line.some((b, i) => {
      if (i === 0) return false;
      const a = line[i - 1]!;
      const t = Math.max(0, Math.min(1, ((x - a[0]) * (b[0] - a[0]) + (z - a[1]) * (b[1] - a[1])) / ((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2)));
      return Math.hypot(a[0] + (b[0] - a[0]) * t - x, a[1] + (b[1] - a[1]) * t - z) < most;
    }));

  it('stehen an beiden Rändern, die Fahrbahn auf der richtigen Seite', () => {
    const list = kerbs([road([[-100, 0], [100, 0]])], tour(2.2));
    expect(at(list, 10, 3.5) && at(list, 10, -3.5)).toBe(true);
    for (const { line, side } of list) {
      const [a, b] = [line[0]!, line[1]!];
      // Von der Linie zum Gehweg hin (City.kerb)
      const outward = ((b[0] - a[0]) / Math.hypot(b[0] - a[0], b[1] - a[1])) * side;
      expect(Math.sign(outward)).toBe(Math.sign(a[1]));
    }
    // Gerade Stücke sind zusammengefasst.
    expect(list.reduce((sum, { line }) => sum + line.length, 0)).toBeLessThan(50);
  });

  it('enden an Einmündungen, Radwegen und dort, wo die Tour hinüberfährt', () => {
    const strokes = [road([[-100, 0], [100, 0]]), road([[0, 0], [0, 80]], 6), road([[50, -30], [50, 30]], 2, { kind: 'radweg', walk: false })];
    const list = kerbs(strokes, tour(2.2));
    expect([at(list, 0, 3.5), at(list, 0, -3.5), at(list, 50, 3.5), at(list, 50, -3.5)]).toEqual([false, true, false, false]);
    const across: Point2[] = Array.from({ length: 41 }, (_, i) => [-50, i * 2 - 40]);
    const crossed = kerbs([strokes[0]!], across);
    expect([at(crossed, -50, 3.5), at(crossed, -44, 3.5)]).toEqual([false, true]);
  });

  it('fehlen weit weg von der Tour und an Straßen ohne Gehweg', () => {
    expect(kerbs([road([[-100, 80], [100, 80]])], tour(0))).toEqual([]);
    expect(kerbs([road([[-100, 0], [100, 0]], 7, { walk: false })], tour(2))).toEqual([]);
    expect(kerbs([road([[-100, 0], [100, 0]])], [])).toEqual([]);
  });

  it('folgen derselben Kurve wie die gemalte Straße', () => {
    const line = rounded([[0, 0], [20, 0], [20, 20]]);
    expect(line[0]).toEqual([0, 0]);
    expect(line.at(-1)).toEqual([20, 20]);
    expect(line).not.toContainEqual([20, 0]);
    // Scheitel der Kurve zwischen (14, 0) und (20, 6)
    expect(line).toContainEqual([18.5, 1.5]);
  });
});

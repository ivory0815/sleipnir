import { describe, expect, it } from 'vitest';
import type { Bau, House, Point2 } from '../src/real/types';
import { bau, lettersOf, Schrift } from '../src/scene/comic/bauten';
import { haus } from '../src/scene/comic/haeuser';
import { Netz } from '../src/scene/comic/netz';

const boxOf = (net: Netz): { low: number; high: number; wide: number; triangles: number } => {
  const { attributes: [position], index } = net.build()!;
  const [x, y, z] = [0, 1, 2].map((axis) => Array.from({ length: position!.array.length / 3 }, (_, i) => position!.array[i * 3 + axis]!));
  return { low: Math.min(...y!), high: Math.max(...y!), wide: Math.max(Math.max(...x!) - Math.min(...x!), Math.max(...z!) - Math.min(...z!)), triangles: index.length / 3 };
};

describe('Dinge an der Strecke', () => {
  /** Höhe über dem Boden von, bis; größte Breite; Dreiecke. */
  const sizes: Record<Exclude<Bau['art'], 'zaun' | 'leitung' | 'schaf' | 'kuh'>, readonly [number, number, number, number]> = {
    tor: [6.5, 8, 13, 700], tafel: [1.8, 2.2, 5, 200], windrad: [46, 50, 30, 500], ballon: [8, 9, 16, 700],
    ballen: [1.3, 1.5, 2, 300], stamm: [1.5, 1.8, 5.2, 700], mensch: [1.7, 2.05, 1.2, 1000], fahne: [5.4, 5.8, 1.3, 100], fels: [0.2, 1.6, 3, 200], steg: [1, 1.6, 26, 1500],
    hochsitz: [4.9, 5.3, 4, 500], strommast: [8, 9, 3, 150], silo: [9, 10.5, 4, 300], kreuz: [2.9, 3.3, 1.6, 200], denkmal: [1.5, 2.2, 3, 200], bank: [0.5, 1.2, 2.2, 200], tisch: [0.7, 0.9, 2.6, 200], huette: [2.8, 3.3, 5.4, 200],
    brunnen: [1.9, 2.3, 2.6, 400], wegweiser: [2.5, 2.9, 2.1, 150], infotafel: [2, 2.4, 2.1, 200], vogelscheuche: [2, 2.4, 2.1, 500], heuschober: [4, 4.6, 8.5, 1200], strohstapel: [3.6, 4, 5.4, 2000], scheite: [1.4, 1.8, 4.2, 1500], kuebel: [0.7, 1.1, 1.3, 300],
  };

  it('sind vollständig, sparsam und in Metern', () => {
    for (const [art, [least, most, wide, triangles]] of Object.entries(sizes)) {
      const net = new Netz(0, 0);
      bau(net, new Schrift(0, 0), { art: art as Bau['art'], x: 3, y: 0, z: 4, turn: 0.4, text: '12 km' });
      const box = boxOf(net);
      expect(box.high, art).toBeGreaterThan(least);
      expect(box.high, art).toBeLessThan(most);
      expect(box.wide, art).toBeLessThan(wide);
      expect(box.triangles, art).toBeLessThan(triangles);
    }
  });

  it('lassen das Ruderboot trocken: Der Boden liegt über dem Wasser', () => {
    const net = new Netz(0, 0);
    bau(net, null, { art: 'steg', x: 0, y: 0, z: 0, turn: 0 });
    const { attributes: [position], index } = net.build()!;
    const floor = [...index].map((i) => [0, 1, 2].map((axis) => position!.array[i * 3 + axis]!)).filter(([x, , z]) => Math.abs(x! - 2.7) < 0.01 && Math.abs(z! - 16) < 0.01);
    expect(Math.max(...floor.map(([, y]) => y!))).toBeGreaterThan(0);
  });

  it('beschriften Tafeln mit dem, was die Schrift kennt', () => {
    expect(lettersOf('Große Runde – Málaga 12 km')).toBe('GROßE RUNDE MALAGA 12 KM');
    expect(lettersOf('東京')).toBe('');
    const count = (text: string): number => { const own = new Schrift(0, 0); own.write(text, [0, 0, 0], 0, 1, 1, 9, false); return (own.build()?.index.length ?? 0) / 6; };
    expect(count('3 km')).toBe(3);
    expect(count('')).toBe(0);
  });
});

describe('Häuser der erfundenen Strecken', () => {
  const ring: Point2[] = [[0, 0], [10, 0], [10, 8], [0, 8]];
  const house = (more: Partial<House>): House => ({ ring, holes: [], style: 'wohnbau', roof: 'walm', levels: 2, foot: -0.5, lift: 0, top: 5.8, floor: 0.2, box: null, pick: 0.3, type: 'house', near: 12, ...more });

  it('haben Dach und Wände in glaubwürdiger Höhe', () => {
    for (const [more, least, most] of [[{}, 6, 11], [{ style: 'schuppen', levels: 1, top: 5.2, type: 'barn' }, 5, 11], [{ style: 'kirche', levels: 1, top: 7.7, type: 'church' }, 7.7, 15], [{ style: 'kirche', levels: 3, top: 14.6, type: 'turm' }, 20, 25]] as const) {
      const net = new Netz(0, 0);
      haus(net, house(more));
      const box = boxOf(net);
      expect(box.low).toBeLessThanOrEqual(0);
      expect(box.high).toBeGreaterThan(least);
      expect(box.high).toBeLessThan(most);
      expect(box.triangles).toBeLessThan(1500);
    }
  });
});

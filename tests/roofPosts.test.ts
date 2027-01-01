import { expect, it } from 'vitest';
import type { House } from '../src/real/types';
import { stuetzen } from '../src/scene/comic/haeuser';

const roof = (more: Partial<House> = {}): House =>
  ({ ring: [[0, 0], [6, 0], [6, 4], [0, 4]], holes: [], style: 'dach', type: 'roof', ...more }) as unknown as House;

it('stellt unter jedes Dach Stützen, aber nicht in den Weg', () => {
  expect(stuetzen(roof())).toHaveLength(4);
  expect(stuetzen(roof({ bare: [1, 2] }))).toHaveLength(2);
  expect(stuetzen(roof({ type: 'balcony' }))).toHaveLength(0);
});

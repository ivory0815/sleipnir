import type { Route } from '../ride/route';
import { formatNumber } from '../lib/format';
import { h, setText, svg } from './dom';

export const AHEAD_METERS = 1000;
const STEPS = 40;
const WIDTH = 1000;
const HEIGHT = 100;
/** Weniger Höhenunterschied als das füllt die Anzeige nicht: Flaches sieht flach aus. */
const MIN_RANGE = 24;

/** Farbe zur Steigung (0,05 = 5 %): bergab kühl, bergauf immer wärmer. */
export function gradeColor(grade: number): string {
  if (grade < -0.015) return '#5f9fd0';
  if (grade < 0.01) return '#7fae8c';
  if (grade < 0.03) return '#d8c653';
  if (grade < 0.055) return '#f09a3e';
  return '#e8604c';
}

/** Steilster Anstieg im Stück voraus, über je 50 m gemittelt. */
export function steepestAhead(course: Route, distance: number): number {
  let most = -Infinity;
  for (let at = 0; at < AHEAD_METERS; at += 50) most = Math.max(most, (course.heightAt(distance + at + 50) - course.heightAt(distance + at)) / 50);
  return most;
}

/** Profil des nächsten Kilometers, eingefärbt nach Steigung. Der Fahrer steht am linken Rand. */
export function createAhead(course: Route): { element: HTMLElement; set(distance: number): void } {
  const parts = Array.from({ length: STEPS }, () => svg('polygon', {}));
  const line = svg('polyline', { class: 'profile-line', 'vector-effect': 'non-scaling-stroke' });
  const graphic = svg('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  graphic.append(...parts, line);
  const label = h('p', { class: 'metric-label' });
  const chart = h('div', { class: 'ahead-chart', role: 'img', 'aria-label': 'Steigung auf dem nächsten Kilometer' });
  chart.append(graphic);
  return {
    element: h('div', { class: 'ahead' }, label, chart),
    set(distance) {
      const heights = Array.from({ length: STEPS + 1 }, (_, index) => course.heightAt(distance + (index / STEPS) * AHEAD_METERS));
      const [low, high] = [Math.min(...heights), Math.max(...heights)];
      const range = Math.max(MIN_RANGE, high - low);
      const base = (low + high - range) / 2;
      const y = (height: number): string => (HEIGHT - 12 - ((height - base) / range) * (HEIGHT - 24)).toFixed(1);
      const x = (index: number): string => ((index / STEPS) * WIDTH).toFixed(1);
      for (const [index, part] of parts.entries()) {
        const [from, to] = [heights[index]!, heights[index + 1]!];
        // Ein Hauch Überlappung, sonst schimmern Fugen durch.
        const end = (((index + 1) / STEPS) * WIDTH + 1).toFixed(1);
        part.setAttribute('points', `${x(index)},${HEIGHT} ${x(index)},${y(from)} ${end},${y(to)} ${end},${HEIGHT}`);
        part.setAttribute('fill', gradeColor((to - from) / (AHEAD_METERS / STEPS)));
      }
      line.setAttribute('points', heights.map((height, index) => `${x(index)},${y(height)}`).join(' '));
      const steepest = steepestAhead(course, distance);
      setText(label, `Nächster Kilometer · ${steepest > 0.004 ? `bis ${formatNumber(steepest * 100, 0)} % bergauf` : 'kein Anstieg'}`);
    },
  };
}

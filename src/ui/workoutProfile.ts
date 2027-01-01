import { zoneOf } from '../ride/zones';
import { h, svg } from './dom';

const WIDTH = 1000;
const HEIGHT = 100;

export interface ProfileBar {
  seconds: number;
  watts: number;
  /** Gefahrene Leistung, als Strich über dem Ziel. */
  actual?: number;
}

/** Trainingsverlauf als Balken: Breite = Dauer, Höhe = Ziel, Farbe = Leistungsbereich. set() markiert die Stelle, 0..1. */
export function createWorkoutProfile(bars: readonly ProfileBar[], ftpWatts: number): { element: HTMLElement; set(part: number): void } {
  const total = bars.reduce((sum, { seconds }) => sum + seconds, 0) || 1;
  const top = Math.max(ftpWatts * 1.1, ...bars.map(({ watts, actual = 0 }) => Math.max(watts, actual)));
  const y = (watts: number): number => HEIGHT - (watts / top) * (HEIGHT - 4);
  const graphic = svg('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  let at = 0;
  for (const { seconds, watts, actual } of bars) {
    const [x, width] = [(at / total) * WIDTH, (seconds / total) * WIDTH];
    // Schmale Lücke, damit gleiche Blöcke nebeneinander zu unterscheiden sind.
    const place = { x: x.toFixed(1), width: Math.max(1, width - 2).toFixed(1) };
    graphic.append(svg('rect', { ...place, y: y(watts).toFixed(1), height: (HEIGHT - y(watts)).toFixed(1), fill: zoneOf(watts, ftpWatts).color }));
    if (actual !== undefined) graphic.append(svg('rect', { ...place, y: (y(actual) - 1.5).toFixed(1), height: '3', class: 'workout-actual' }));
    at += seconds;
  }
  const done = h('span', { class: 'workout-done' });
  done.hidden = true;
  const element = h('div', { class: 'workout-profile', role: 'img', 'aria-label': 'Verlauf des Trainings' }, done);
  element.prepend(graphic);
  return {
    element,
    set(part) {
      done.hidden = false;
      done.style.width = `${Math.min(1, Math.max(0, part)) * 100}%`;
    },
  };
}

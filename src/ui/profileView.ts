import type { Route } from '../ride/route';
import type { Sector } from '../ride/sectors';
import { h, svg } from './dom';

const WIDTH = 1000;
const HEIGHT = 100;
const MIN_RANGE = 40;

/** Höhenprofil einer Strecke. set() bewegt die Markierungen und füllt den gefahrenen Teil. ghost null = kein Geist. sectors = Segmente, die hervorgehoben sind. */
export function createProfile(course: Route, sectors: readonly Sector[] = []): { element: HTMLElement; set(distance: number, ghost?: number | null): void } {
  // Flaches sieht flach aus, statt auf volle Höhe gestreckt zu werden.
  const range = Math.max(MIN_RANGE, course.maxHeight - course.minHeight);
  const heightOf = (distance: number): number =>
    HEIGHT - 8 - ((course.heightAt(distance) - course.minHeight) / range) * (HEIGHT - 22);
  const points = Array.from({ length: 201 }, (_, index) => {
    const part = index / 200;
    // Am rechten Rand die Höhe kurz vor dem Ziel: heightAt(length) wäre schon die nächste Runde.
    return `${(part * WIDTH).toFixed(1)},${heightOf(Math.min(course.length - 0.01, part * course.length)).toFixed(1)}`;
  }).join(' ');
  const area = `0,${HEIGHT} ${points} ${WIDTH},${HEIGHT}`;

  const graphic = svg('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const done = svg('polygon', { points: area, class: 'profile-done' });
  graphic.append(
    svg('polygon', { points: area, class: 'profile-area' }),
    ...sectors.map(({ from, to, kind }) => svg('rect', { class: `profile-sector ${kind}`, x: ((from / course.length) * WIDTH).toFixed(1), y: '0', width: (((to - from) / course.length) * WIDTH).toFixed(1), height: String(HEIGHT) })),
    done,
    svg('polyline', { points, class: 'profile-line', 'vector-effect': 'non-scaling-stroke' }),
  );
  const marker = h('span', { class: 'profile-marker' });
  const shadow = h('span', { class: 'profile-marker ghost' });
  marker.hidden = shadow.hidden = true;
  const move = (target: HTMLElement, distance: number): void => {
    // Am Ziel nicht über den Rand hinaus
    target.style.left = `min(${(course.wrap(distance) / course.length) * 100}%, 100% - 9px)`;
    target.style.top = `${heightOf(distance)}%`;
  };
  const element = h('div', { class: 'profile', role: 'img', 'aria-label': 'Höhenprofil' }, shadow, marker);
  element.prepend(graphic);

  return {
    element,
    set(distance, ghost = null) {
      const part = course.wrap(distance) / course.length;
      marker.hidden = false;
      move(marker, distance);
      shadow.hidden = ghost === null;
      if (ghost !== null) move(shadow, ghost);
      done.style.clipPath = `inset(0 ${(1 - part) * 100}% 0 0)`;
    },
  };
}

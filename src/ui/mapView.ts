import type { Route } from '../ride/route';
import { h, svg } from './dom';

const POINTS = 260;
const SIZE = 100;
const MARGIN = 9;

/** Verlauf der Strecke von oben. set() bewegt die Markierungen und färbt den gefahrenen Teil. ghost null = kein Geist, pacers = Tempomacher mit ihrer Farbe. */
export function createMap(course: Route): { element: HTMLElement; set(distance: number, ghost?: number | null, pacers?: readonly { distance: number; color: string }[]): void } {
  // Eine Runde schließt sich selbst, sonst gehört das Ziel dazu.
  const points = Array.from({ length: course.loop ? POINTS : POINTS + 1 }, (_, index) => course.plan((index / POINTS) * course.length));
  const [xs, zs] = [points.map(({ x }) => x), points.map(({ z }) => z)];
  const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  const scale = (SIZE - MARGIN * 2) / Math.max(right - left, bottom - top);
  const place = (distance: number): [number, number] => {
    const { x, z } = course.plan(distance);
    return [SIZE / 2 + (x - (left + right) / 2) * scale, SIZE / 2 + (z - (top + bottom) / 2) * scale];
  };
  const outline = points.map((_, index) => place((index / POINTS) * course.length).map((value) => value.toFixed(2)).join(',')).join(' ');

  const done = svg('polyline', { class: 'map-done', points: '' });
  const [startX, startY] = place(0);
  const { dirX, dirZ } = course.plan(0);
  const rider = svg('g', { class: 'map-rider' });
  rider.append(svg('circle', { r: '7.5', class: 'map-halo' }), svg('path', { d: 'M0,-5.4 L3.8,4.2 L0,2.2 L-3.8,4.2 Z' }));
  const shadow = svg('circle', { class: 'map-ghost', r: '4.6', visibility: 'hidden' });
  const others = svg('g', {});
  const shape = course.loop ? 'polygon' : 'polyline';
  const graphic = svg('svg', { viewBox: `0 0 ${SIZE} ${SIZE}`, 'aria-hidden': 'true' });
  graphic.append(
    svg(shape, { class: 'map-edge', points: outline }),
    svg(shape, { class: 'map-road', points: outline }),
    done,
    // Querstrich an Start und Ziel
    svg('line', {
      class: 'map-start',
      x1: String(startX - dirZ * 4), y1: String(startY + dirX * 4), x2: String(startX + dirZ * 4), y2: String(startY - dirX * 4),
    }),
    shadow,
    others,
    rider,
  );
  const element = h('div', { class: 'ride-map', role: 'img', 'aria-label': 'Karte der Strecke' });
  element.append(graphic);

  return {
    element,
    set(distance, ghost = null, pacers = []) {
      while (others.childElementCount < pacers.length) others.append(svg('circle', { class: 'map-pacer', r: '4.4' }));
      for (const [index, pacer] of pacers.entries()) {
        const [pacerX, pacerY] = place(course.wrap(pacer.distance));
        for (const [name, value] of [['cx', pacerX.toFixed(2)], ['cy', pacerY.toFixed(2)], ['fill', pacer.color]] as const) others.children[index]!.setAttribute(name, value);
      }
      shadow.setAttribute('visibility', ghost === null ? 'hidden' : 'visible');
      if (ghost !== null) {
        const [ghostX, ghostY] = place(course.wrap(ghost));
        shadow.setAttribute('cx', ghostX.toFixed(2));
        shadow.setAttribute('cy', ghostY.toFixed(2));
      }
      const at = course.wrap(distance);
      const [x, y] = place(at);
      const { dirX: dx, dirZ: dz } = course.plan(at);
      rider.setAttribute('transform', `translate(${x.toFixed(2)} ${y.toFixed(2)}) rotate(${((Math.atan2(dx, -dz) * 180) / Math.PI).toFixed(1)})`);
      const steps = Math.floor((at / course.length) * POINTS);
      done.setAttribute(
        'points',
        [...outline.split(' ').slice(0, steps + 1), `${x.toFixed(2)},${y.toFixed(2)}`].join(' '),
      );
    },
  };
}

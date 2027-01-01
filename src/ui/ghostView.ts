import { formatDuration, formatNumber } from '../lib/format';
import { GHOST_OPTIONS, type GhostGap, type GhostRef } from '../ride/ghost';
import { h, setText } from './dom';

/** Näher als das gilt als gleichauf, m. */
const LEVEL_M = 2;

export interface GapText {
  state: 'ahead' | 'behind' | 'level';
  seconds: string;
  meters: string;
  place: string;
}

/** Abstand in Worten, aus Sicht des Fahrers. */
export function gapText({ meters, seconds }: GhostGap): GapText {
  const state = Math.abs(meters) < LEVEL_M ? 'level' : meters > 0 ? 'ahead' : 'behind';
  const time = Math.round(Math.abs(seconds));
  const way = Math.round(Math.abs(meters));
  return {
    state,
    seconds: time < 60 ? `${time} s` : formatDuration(time * 1000),
    meters: way < 1000 ? `${way} m` : `${formatNumber(way / 1000, 1)} km`,
    place: state === 'level' ? 'gleichauf' : state === 'ahead' ? 'vor dem Geist' : 'hinter dem Geist',
  };
}

export const ghostName = (kind: GhostRef['kind']): string => GHOST_OPTIONS.find(({ value }) => value === kind)!.label;

/** Abstand zum Geist während der Fahrt. */
export function createGhostPanel(): { element: HTMLElement; set(kind: GhostRef['kind'], gap: GhostGap): void; fail(): void } {
  const name = h('p', { class: 'metric-label' });
  const seconds = h('output', { class: 'ghost-seconds' });
  const meters = h('p', { class: 'ghost-meters' });
  const place = h('p', { class: 'ghost-place' });
  const element = h('div', { class: 'ride-ghost', role: 'group', 'aria-label': 'Abstand zum Geist' }, name, seconds, meters, place);
  element.hidden = true;
  return {
    element,
    set(kind, gap) {
      const text = gapText(gap);
      element.hidden = false;
      element.dataset['state'] = text.state;
      setText(name, ghostName(kind));
      setText(seconds, text.seconds);
      setText(meters, text.meters);
      setText(place, text.place);
    },
    fail() {
      element.hidden = false;
      setText(name, 'Geist nicht verfügbar');
    },
  };
}

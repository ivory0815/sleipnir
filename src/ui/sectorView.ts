import { formatDuration, formatNumber } from '../lib/format';
import type { Sector } from '../ride/sectors';
import type { SectorView } from '../ride/sectorRun';
import { h, setText } from './dom';

/** "5:12,4" */
export function sectorTime(seconds: number): string {
  const tenths = Math.round(seconds * 10);
  return `${formatDuration(Math.floor(tenths / 10) * 1000)},${tenths % 10}`;
}

/** "1,4 km, 4 %" */
export const sectorFacts = ({ from, to, grade }: Sector): string => `${formatNumber((to - from) / 1000, 1)} km, ${formatNumber(grade * 100 + 0, 0).replace('-0', '0').replace('-', '−')} %`;

/** "4,2 s schneller"; gain = Vorsprung, s */
export function gainText(gain: number): string {
  const away = Math.abs(gain);
  if (away < 0.05) return 'genauso schnell';
  return `${away < 60 ? `${formatNumber(away, 1)} s` : `${formatDuration(away * 1000)} min`} ${gain > 0 ? 'schneller' : 'langsamer'}`;
}

/** Vorsprung während der Fahrt: ganze Sekunden, sonst flackert es. */
function leadText(gain: number): string {
  const away = Math.round(Math.abs(gain));
  if (away === 0) return 'gleichauf';
  return `${away < 60 ? `${away} s` : formatDuration(away * 1000)} ${gain > 0 ? 'Vorsprung' : 'Rückstand'}`;
}

export interface SectorText {
  main: string;
  note: string;
  state: 'ahead' | 'behind' | 'level';
}

export function sectorText(view: SectorView): SectorText {
  const { best } = view;
  const stateOf = (gain: number | null, least: number): SectorText['state'] => (gain === null || Math.abs(gain) < least ? 'level' : gain > 0 ? 'ahead' : 'behind');
  if (view.phase === 'soon') return { main: `in ${Math.max(10, Math.round(view.meters / 10) * 10)} m`, note: `${sectorFacts(view.sector)}\n${best === null ? 'Noch keine Bestzeit' : `Bestzeit ${sectorTime(best)}`}`, state: 'level' };
  const { gain, seconds } = view;
  if (view.phase === 'run') return { main: formatDuration(seconds * 1000), note: gain === null ? 'Erste Zeit hier' : leadText(gain), state: stateOf(gain, 0.5) };
  if (!view.counts) return { main: sectorTime(seconds), note: `${gain === null ? '' : `${gainText(gain)}\n`}Demo zählt nicht`, state: stateOf(gain, 0.05) };
  if (gain === null) return { main: sectorTime(seconds), note: 'Erste Bestzeit!', state: 'ahead' };
  return { main: sectorTime(seconds), note: gain > 0 ? `Neue Bestzeit!\n${gainText(gain)}` : gainText(gain), state: stateOf(gain, 0.05) };
}

/** Segment während der Fahrt: Ankündigung, laufende Zeit, Ergebnis. Links neben der Karte. */
export function createSectorPanel(): { element: HTMLElement; set(view: SectorView | null): void } {
  const name = h('p', { class: 'sector-name' });
  const main = h('output', { class: 'sector-main' });
  const note = h('p', { class: 'sector-note', role: 'status' });
  const done = h('span', {});
  const bar = h('div', { class: 'sector-bar', 'aria-hidden': 'true' }, done);
  const element = h('section', { class: 'ride-sector comic', 'aria-label': 'Segment' }, name, main, note, bar);
  element.hidden = true;
  return {
    element,
    set(view) {
      element.hidden = view === null;
      if (!view) return;
      const text = sectorText(view);
      element.dataset['phase'] = view.phase;
      element.dataset['state'] = text.state;
      setText(name, view.sector.name);
      setText(main, text.main);
      setText(note, text.note);
      bar.hidden = view.phase !== 'run';
      if (view.phase === 'run') done.style.width = `${view.share * 100}%`;
    },
  };
}

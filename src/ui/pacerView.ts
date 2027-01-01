import { formatDuration } from '../lib/format';
import { chosenWatts, PACER_LOOKS, type PacerField, type PacerResult } from '../ride/pacers';
import type { Settings } from '../settings';
import { h, setText } from './dom';
import { gapText } from './ghostView';

/** "130 W", "130 und 160 W", "130, 160 und 190 W" */
const wattsText = (watts: readonly number[]): string => `${watts.length > 1 ? `${watts.slice(0, -1).join(', ')} und ` : ''}${watts.at(-1)} W`;

/** Auswahl für die Startseite. */
export function pacerFacts(settings: Settings): { name: string; info: string } {
  if (settings.pacers === 0) return { name: 'Ohne Tempomacher', info: 'allein unterwegs' };
  return { name: settings.pacers === 1 ? '1 Tempomacher' : `${settings.pacers} Tempomacher`, info: `${wattsText(chosenWatts(settings))}, Windschatten ${settings.draft ? 'an' : 'aus'}` };
}

/** Satz für die Auswertung. */
export function pacerReport({ watts, draft, sheltered }: PacerResult): string {
  return `Tempomacher mit ${wattsText(watts)}. ${draft ? `Windschatten war an, ${formatDuration(sheltered * 1000)} min darin gefahren. Bestzeiten dieser Fahrt zählen nur unter Fahrten mit Windschatten.` : 'Windschatten war aus.'}`;
}

/** Schild in der Farbe des Trikots mit der Wattzahl. */
export function pacerBadge(index: number, text = ''): HTMLElement {
  const badge = h('span', { class: 'pacer-badge' }, text);
  badge.style.background = PACER_LOOKS[index]!.color;
  return badge;
}

/** Abstände während der Fahrt und der Hinweis, wenn der Windschatten wirkt. */
export function createPacerPanel(field: PacerField): { element: HTMLElement; set(distance: number, seconds: number, shelter: number): void } {
  const rows = field.riders.map(({ watts }, index) => {
    const arrow = h('span', { class: 'pacer-arrow' });
    const meters = h('strong', {});
    const seconds = h('span', { class: 'pacer-seconds' });
    const element = h('div', { class: 'pacer-row', role: 'group' }, pacerBadge(index, String(watts)), arrow, meters, seconds);
    return { element, arrow, meters, seconds, name: `${PACER_LOOKS[index]!.name}, ${watts} W` };
  });
  const saved = h('strong', {});
  const wind = h('p', { class: 'pacer-wind', role: 'status' }, 'Windschatten', saved);
  wind.hidden = true;
  return {
    element: h('section', { class: 'ride-pacers comic', 'aria-label': 'Tempomacher' }, ...rows.map(({ element }) => element), wind),
    set(distance, seconds, shelter) {
      for (const [index, row] of rows.entries()) {
        const gap = field.gap(index, distance, seconds);
        const text = gapText(gap);
        // Der Platz ist knapp: ganz weit weg genügen volle Kilometer.
        if (Math.abs(gap.meters) >= 10_000) text.meters = `${Math.round(Math.abs(gap.meters) / 1000)} km`;
        const place = { ahead: 'hinter dir', behind: 'vor dir', level: 'gleichauf' }[text.state];
        row.element.dataset['state'] = text.state;
        row.element.setAttribute('aria-label', `${row.name}: ${text.meters}, ${text.seconds} ${place}`);
        setText(row.arrow, { ahead: '▼', behind: '▲', level: '=' }[text.state]);
        setText(row.meters, text.meters);
        setText(row.seconds, text.seconds);
      }
      wind.hidden = shelter <= 0;
      if (shelter > 0) setText(saved, `−${Math.round(shelter * 100)} %`);
    },
  };
}

import type { Services } from '../app';
import { errorText, formatNumber } from '../lib/format';
import { hadDraft, type RideRecord } from '../ride/record';
import type { Route } from '../ride/route';
import { sectorsOf, sectorTimes, type SectorBests } from '../ride/sectors';
import { saveSettings, type Settings } from '../settings';
import { button, card, checkbox, h, setText, type View } from './dom';
import { createProfile } from './profileView';
import { gainText, sectorFacts, sectorTime } from './sectorView';

const day = (at: number): string => new Date(at).toLocaleDateString('de-DE');

/** Segmente einer Strecke mit den eigenen Bestzeiten. */
export function createSectorsView({ sectors }: Services, settings: Settings, route: Route, back: () => void): View {
  const list = sectorsOf(route);
  const status = h('p', { class: 'hint', role: 'status' }, list.length > 0 ? 'Bestzeiten werden gesucht.' : 'Hier gibt es keinen Anstieg und kein ebenes Stück, das lang genug wäre.');
  const table = h('ul', { class: 'sectors' });
  const fill = (free: SectorBests, draft: SectorBests): void => {
    table.replaceChildren(...list.map((sector) => {
      const time = (bests: SectorBests, label: string): HTMLElement => {
        const best = bests.get(sector.id);
        return h('span', { class: 'sector-best' }, h('strong', {}, best ? sectorTime(best.seconds) : '–'), h('small', {}, best?.startedAt ? `${label}, ${day(best.startedAt)}` : label));
      };
      return h('li', {},
        h('span', { class: 'sector-title' }, h('strong', {}, sector.name), h('small', {}, `${sectorFacts(sector)}, ab km ${formatNumber(sector.from / 1000, 1)}`)),
        time(free, 'Bestzeit'),
        time(draft, 'mit Windschatten'),
      );
    }));
  };
  fill(new Map(), new Map());
  return {
    element: h('div', { class: 'page home' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Segmente'), button('Fertig', back, 'primary')),
      card(route.name,
        createProfile(route, list).element,
        checkbox('In der Fahrt anzeigen', settings.sectors, (on) => {
          settings.sectors = on;
          if (!saveSettings(settings)) setText(status, 'Der Browser speichert die Auswahl nicht, sie gilt bis zum Neuladen.');
        }),
        status,
        table,
      ),
    ),
    show() {
      if (list.length === 0) return;
      Promise.all([sectors.bests(route, false), sectors.bests(route, true)]).then(
        ([free, draft]) => {
          fill(free, draft);
          setText(status, `${free.size + draft.size > 0 ? 'Aus allen gespeicherten Fahrten' : 'Noch keine Zeit gefahren'}. Demo-Fahrten zählen nicht, Pausen auch nicht.`);
        },
        (error: unknown) => setText(status, `Bestzeiten nicht lesbar: ${errorText(error)}`),
      );
    },
  };
}

/** Segmente einer beendeten Fahrt, verglichen mit allen anderen. Leer, solange gesucht wird oder keins gefahren ist. */
export function createSectorReport({ sectors, library, recorder }: Services, record: RideRecord): HTMLElement {
  const slot = h('div', {});
  slot.hidden = true;
  void (async () => {
    await library.load();
    const route = library.find(record.courseId);
    const own = route && sectorTimes(route, record.samples);
    if (!route || !own || own.size === 0) return;
    const others = await sectors.bests(route, hadDraft(record), record.id);
    const rows = sectorsOf(route).flatMap((sector) => {
      const time = own.get(sector.id);
      if (!time) return [];
      const best = others.get(sector.id);
      const gain = best ? best.seconds - time.seconds : null;
      const first = !record.demo && (gain === null || gain > 0);
      const text = gain === null ? (record.demo ? '' : 'Erste Zeit') : `${gainText(gain)}${first ? '' : ` als ${sectorTime(best!.seconds)}`}`;
      return h('li', {},
        h('span', { class: 'sector-title' }, h('strong', {}, sector.name), h('small', {}, `${sectorFacts(sector)}${time.count > 1 ? `, beste von ${time.count}` : ''}`)),
        h('span', { class: 'sector-best' }, h('strong', {}, sectorTime(time.seconds)), h('small', {}, text)),
        first ? h('span', { class: 'sector-medal comic' }, 'Bestzeit') : h('span', {}),
      );
    });
    slot.replaceChildren(card('Segmente',
      h('ul', { class: 'sectors' }, ...rows),
      h('p', { class: 'hint' }, `Verglichen mit deinen anderen Fahrten ${hadDraft(record) ? 'mit' : 'ohne'} Windschatten.${record.demo ? ' Diese Demo zählt nicht als Bestzeit.' : ''}`),
    ));
    slot.hidden = false;
  })().catch((error: unknown) => recorder.note('Segmente', `Fehler: ${errorText(error)}`));
  return slot;
}

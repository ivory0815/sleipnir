import type { Services } from '../app';
import { errorText, formatDay, formatDuration, formatNumber } from '../lib/format';
import { requestPersistence } from '../lib/persistence';
import { hadDraft, type RideMeta, type RideRecord } from '../ride/record';
import type { Settings } from '../settings';
import { createBackupCard } from './backupView';
import { confirmButton } from './confirmButton';
import { button, card, h, setText, type View } from './dom';
import { createRideReport } from './rideReport';
import { createSectorReport } from './sectorsView';
import { createWorkoutReport } from './workoutReport';

export interface HistoryActions {
  back(): void;
  open(record: RideRecord): void;
}

export function createHistoryView(services: Services, settings: Settings, { back, open }: HistoryActions): View {
  const { store } = services;
  const backup = createBackupCard(services, settings, () => void refresh());
  const list = h('ul', { class: 'rides' });
  const status = h('p', { class: 'hint', role: 'status' }, 'Fahrten werden gelesen.');
  const persistence = h('p', {}, 'Wird abgefragt.');

  function row(meta: RideMeta): HTMLElement {
    const { id, state, demo, course, startedAt, summary, workout } = meta;
    const item = h(
      'button',
      { type: 'button', class: 'ride-row' },
      h('strong', {}, formatDay(startedAt), h('small', {}, workout ? `${workout.name}, ${course}` : course), hadDraft(meta) && h('small', {}, 'mit Windschatten')),
      h('span', {}, `${formatNumber(summary.distance / 1000, 2)} km`),
      h('span', {}, formatDuration(summary.seconds * 1000)),
      h('span', {}, `Ø ${Math.round(summary.averageWatts)} W`),
      state === 'active' || demo ? h('span', { class: 'ride-tag' }, demo && state !== 'active' ? 'Demo' : 'nicht beendet') : h('span', {}),
    );
    item.addEventListener('click', () => {
      store
        .load(id)
        .then((record) => {
          if (!record) throw new Error('Fahrt nicht gefunden');
          open(record);
        })
        .catch((error: unknown) => setText(status, `Fahrt nicht lesbar: ${errorText(error)}`));
    });
    return h('li', {}, item);
  }

  async function refresh(): Promise<void> {
    try {
      const rides = await store.list();
      list.replaceChildren(...rides.map(row));
      const distance = rides.filter(({ demo }) => !demo).reduce((sum, { summary }) => sum + summary.distance, 0);
      setText(
        status,
        rides.length === 0
          ? 'Noch keine Fahrt gespeichert.'
          : `${rides.length} ${rides.length === 1 ? 'Fahrt' : 'Fahrten'}, ${formatNumber(distance / 1000, 1)} km ohne Demo.`,
      );
    } catch (error) {
      setText(status, `Fahrten nicht lesbar: ${errorText(error)}`);
    }
  }

  return {
    element: h(
      'div',
      { class: 'page home' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Verlauf'), button('Startseite', back, 'primary')),
      h(
        'div',
        { class: 'grid history' },
        card('Fahrten', status, list),
        h('div', { class: 'stack' }, backup.element, card('Speicher', persistence)),
      ),
    ),
    show() {
      void refresh();
      void requestPersistence().then(({ text }) => setText(persistence, text));
    },
  };
}

export function createHistoryDetailView(services: Services, settings: Settings, record: RideRecord, back: () => void): View {
  const { store, recorder } = services;
  const problem = h('p', { class: 'message', role: 'status' });
  problem.hidden = true;
  return {
    element: h(
      'div',
      { class: 'page home' },
      h(
        'header',
        { class: 'topbar' },
        h('h1', {}, `${record.demo ? 'Demo, ' : ''}${formatDay(record.startedAt)}`),
        h(
          'div',
          { class: 'actions' },
          confirmButton('Löschen', 'Endgültig löschen?', () => {
            store.remove(record.id).then(back, (error: unknown) => {
              setText(problem, `Löschen gescheitert: ${errorText(error)}`);
              problem.hidden = false;
            });
          }),
          button('Zum Verlauf', back, 'primary'),
        ),
      ),
      problem,
      createRideReport(record, (text) => recorder.note('Export', text), ...createWorkoutReport(record, settings), createSectorReport(services, record)),
    ),
  };
}

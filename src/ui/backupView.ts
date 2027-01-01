import type { Services } from '../app';
import { createBackup, parseBackup, type Backup } from '../export/backup';
import { addMissing, findMissing, readShelves, type Missing } from '../export/restore';
import type { ExportFile } from '../lib/exporters';
import { errorText, formatDateTime, formatNumber } from '../lib/format';
import type { RideRecord } from '../ride/record';
import { saveSettings, type Settings } from '../settings';
import { button, card, checkbox, h, setText } from './dom';
import { shareButtons } from './shareButtons';

const count = (rides: number): string => `${rides} ${rides === 1 ? 'Fahrt' : 'Fahrten'}`;
const countWorkouts = (workouts: number): string => `${workouts} ${workouts === 1 ? 'Training' : 'Trainings'}`;
/** ", 2 Trainings, 1 Trainingsplan"; was es nicht gibt, fehlt. */
const also = (...parts: [number, (count: number) => string][]): string => parts.map(([amount, text]) => (amount > 0 ? `, ${text(amount)}` : '')).join('');
const countRoutes = (routes: number): string => `${routes} ${routes === 1 ? 'Strecke' : 'Strecken'}`;

/** "3 Fahrten, 1 Strecke und 2 Trainings" */
export function missingText({ rides, routes, workouts }: Missing): string {
  const parts = [count(rides.length), ...(routes.length > 0 ? [countRoutes(routes.length)] : []), ...(workouts.length > 0 ? [countWorkouts(workouts.length)] : [])];
  return `${parts.slice(0, -1).join(', ')}${parts.length > 1 ? ' und ' : ''}${parts.at(-1)}`;
}

/** Alle Fahrten und Einstellungen als eine JSON-Datei, hinaus und wieder herein. */
export function createBackupCard(services: Services, settings: Settings, onImported: () => void): { element: HTMLElement } {
  const { store, library, workouts, recorder } = services;
  const status = h('p', { class: 'hint', role: 'status' });
  status.hidden = true;
  const slot = h('div', { class: 'stack' });
  const say = (text: string): void => {
    setText(status, text);
    status.hidden = text === '';
  };
  const fail = (what: string, error: unknown): void => {
    recorder.note('Backup', `${what}: ${errorText(error)}`);
    say(`${what}: ${errorText(error)}`);
  };

  // Erst zusammenstellen, dann teilen: Das Lesen dauert, Teilen muss direkt am Fingertipp hängen.
  async function prepare(): Promise<void> {
    slot.replaceChildren();
    say('Backup wird zusammengestellt.');
    const rides: RideRecord[] = [];
    for (const { id } of await store.list()) {
      const record = await store.load(id);
      if (record) rides.push(record);
    }
    await readShelves(services);
    const { tracks } = library;
    const { own } = workouts;
    const now = Date.now();
    const content = createBackup(rides, settings, now, tracks, own);
    const stamp = new Date(now - new Date(now).getTimezoneOffset() * 60_000).toISOString().slice(0, 16).replace('T', '-').replace(':', '');
    const file: ExportFile = { name: `sleipnir-backup-${stamp}.json`, type: 'application/json', content };
    say(`Bereit: ${count(rides.length)}${also([tracks.length, countRoutes], [own.length, countWorkouts])} und Einstellungen, ${formatNumber(content.length / 1e6, 1)} MB.`);
    slot.replaceChildren(shareButtons([{ label: 'Backup', create: () => file }], (text) => recorder.note('Backup', text)));
  }

  async function offerImport(file: File): Promise<void> {
    slot.replaceChildren();
    say('Datei wird gelesen.');
    const backup = parseBackup(await file.text());
    const missing = await findMissing(services, backup);
    const { rides: fresh, routes, workouts: trainings } = missing;
    let withSettings = false;
    say(
      `Backup vom ${formatDateTime(backup.createdAt)}: ${count(backup.rides.length)}, davon ${fresh.length} neu.` +
        (backup.routes.length > 0 ? ` ${countRoutes(backup.routes.length)}, davon ${routes.length} neu.` : '') +
        (backup.workouts.length > 0 ? ` ${countWorkouts(backup.workouts.length)}, davon ${trainings.length} neu.` : '') +
        (backup.damagedWorkouts > 0 ? ` ${countWorkouts(backup.damagedWorkouts)} beschädigt.` : '') +
        (backup.damagedRoutes > 0 ? ` ${countRoutes(backup.damagedRoutes)} beschädigt.` : '') +
        (backup.damaged > 0 ? ` ${count(backup.damaged)} beschädigt und nicht importierbar.` : ''),
    );
    slot.replaceChildren(
      checkbox('Auch die Einstellungen ersetzen', false, (on) => (withSettings = on)),
      h(
        'div',
        { class: 'actions' },
        button('Importieren', () => void runImport(backup, missing, withSettings).catch((error: unknown) => fail('Import abgebrochen', error)), 'primary'),
        button('Abbrechen', () => {
          slot.replaceChildren();
          say('');
        }),
      ),
    );
  }

  async function runImport(backup: Backup, missing: Missing, withSettings: boolean): Promise<void> {
    slot.replaceChildren();
    try {
      await addMissing(services, missing);
      let text = `${missingText(missing)} importiert.`;
      if (withSettings) {
        Object.assign(settings, backup.settings);
        text += saveSettings(settings) ? ' Einstellungen ersetzt.' : ' Einstellungen gelten nur bis zum Neuladen, der Browser speichert sie nicht.';
      }
      say(text);
    } finally {
      onImported();
    }
  }

  const input = h('input', { type: 'file', 'aria-label': 'Backup-Datei' });
  input.hidden = true;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) void offerImport(file).catch((error: unknown) => fail('Import nicht möglich', error));
    // Sonst löst dieselbe Datei beim zweiten Mal kein Ereignis aus.
    input.value = '';
  });

  const element = card(
    'Backup',
    h('p', {}, 'Fahrten, Strecken und Trainings liegen nur auf diesem Gerät. Das Backup ist eine Datei mit allem und den Einstellungen.'),
    h(
      'div',
      { class: 'actions' },
      button('Backup erstellen', () => void prepare().catch((error: unknown) => fail('Backup nicht möglich', error))),
      button('Backup importieren', () => input.click()),
      input,
    ),
    status,
    slot,
  );
  return { element };
}

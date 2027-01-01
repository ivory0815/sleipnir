import type { Services } from '../app';
import type { RideRecorder } from '../ride/rideRecorder';
import { button, h, setText, type View } from './dom';
import { createRideReport } from './rideReport';
import type { Settings } from '../settings';
import { createSectorReport } from './sectorsView';
import { createWorkoutReport } from './workoutReport';

/** Zeigt die Werte sofort und speichert nebenbei. Der Export braucht die Datenbank nicht. */
export function createSummaryView(services: Services, settings: Settings, recording: RideRecorder, onDone: () => void): View {
  const { recorder } = services;
  const record = recording.finish();
  const status = h('p', { class: 'save-status', role: 'status' });
  const retry = button('Erneut speichern', () => void save());
  // Erst nach dem Speichern, sonst böte die Startseite die Fahrt noch als nicht beendet an.
  const done = button('Zur Startseite', onDone, 'primary');
  const element = h('div', { class: 'card save' }, status, retry);

  async function save(): Promise<void> {
    retry.hidden = true;
    done.disabled = true;
    element.dataset['tone'] = 'busy';
    setText(status, 'Fahrt wird gespeichert.');
    const saved = await recording.store();
    done.disabled = false;
    if (saved) {
      element.dataset['tone'] = 'good';
      setText(status, 'Gespeichert auf diesem Gerät, zu finden im Verlauf.');
      return;
    }
    recorder.note('Speichern', `Fahrt nicht gespeichert: ${recording.problem}`);
    element.dataset['tone'] = 'bad';
    setText(status, `Speichern gescheitert (${recording.problem}). Jetzt „FIT teilen“, sonst kann die Fahrt verloren gehen.`);
    retry.hidden = false;
  }

  if (recording.empty) {
    retry.hidden = true;
    setText(status, 'Keine Strecke gefahren, deshalb wurde nichts gespeichert.');
  } else void save();

  return {
    element: h(
      'div',
      { class: 'page home' },
      h(
        'header',
        { class: 'topbar' },
        h('h1', {}, record.demo ? 'Demo-Fahrt beendet' : 'Fahrt beendet'),
        done,
      ),
      recording.empty ? element : createRideReport(record, (text) => recorder.note('Export', text), element, ...createWorkoutReport(record, settings), createSectorReport(services, record)),
    ),
  };
}

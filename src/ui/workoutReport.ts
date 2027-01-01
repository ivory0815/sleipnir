import { formatDuration } from '../lib/format';
import type { RideRecord } from '../ride/record';
import type { Settings } from '../settings';
import { fulfilment, ftpProposal, isComplete, type WorkoutLap } from '../workout/result';
import { card, h } from './dom';
import { createFtpChoice } from './ftpChoice';
import { stepName } from './trainingPanel';
import { createWorkoutProfile } from './workoutProfile';

const percent = (share: number): string => `${Math.round(share * 100)} %`;

function lapRow(lap: WorkoutLap): HTMLElement {
  const seconds = lap.end - lap.start;
  const complete = isComplete(lap);
  const share = lap.kind === 'test' ? 'frei' : seconds > 0 ? percent(lap.onTarget / seconds) : '–';
  return h('li', { 'data-complete': String(complete) },
    h('span', {}, stepName(lap)),
    h('span', {}, complete ? formatDuration(Math.round(seconds) * 1000) : `${formatDuration(seconds * 1000)} / ${formatDuration(lap.planned * 1000)}`),
    h('span', {}, seconds > 0 && lap.kind !== 'test' ? `${Math.round(lap.targetWatts)} W` : '–'),
    h('span', {}, seconds > 0 ? `${Math.round(lap.averageWatts)} W` : '–'),
    h('span', {}, share),
  );
}

/** Auswertung des Trainings und, nach einem Test, der Vorschlag für die FTP. Leer bei freien Fahrten. */
export function createWorkoutReport(record: RideRecord, settings: Settings): HTMLElement[] {
  const { workout } = record;
  if (!workout) return [];
  const { share, complete, blocks } = fulfilment(workout);
  const ridden = workout.laps.filter(({ start, end }) => end > start);
  const report = card(
    `Training: ${workout.name}`,
    h('dl', { class: 'summary' },
      h('div', {}, h('dt', {}, 'Im Zielbereich'), h('dd', {}, share === null ? '–' : percent(share))),
      h('div', {}, h('dt', {}, 'Blöcke ganz gefahren'), h('dd', {}, `${complete} von ${blocks}`)),
      h('div', {}, h('dt', {}, 'FTP dabei'), h('dd', {}, `${Math.round(workout.ftpWatts)} W`)),
    ),
    ridden.length > 0 && createWorkoutProfile(ridden.map(({ start, end, targetWatts, averageWatts }) => ({ seconds: end - start, watts: targetWatts, actual: averageWatts })), workout.ftpWatts).element,
    workout.laps.length > 0 && h('ul', { class: 'workout-laps' },
      h('li', { class: 'label' }, ...['Block', 'Dauer', 'Ziel', 'Ø', 'im Ziel'].map((text) => h('span', {}, text))),
      ...workout.laps.map(lapRow),
    ),
    h('p', { class: 'hint' }, 'Im Zielbereich heißt: höchstens 10 % oder 15 W daneben. Im Watt-Modus zählt die eingestellte Zahl, solange du trittst.'),
  );
  const test = testCard(record, settings);
  return test ? [test, report] : [report];
}

function testCard(record: RideRecord, settings: Settings): HTMLElement | null {
  if (!record.workout?.laps.some(({ kind }) => kind === 'test')) return null;
  const proposal = ftpProposal(record);
  if (!proposal) return card('FTP-Test', h('p', {}, 'Kein Vorschlag: Dafür muss der Testblock ganz gefahren sein und mindestens 20 Minuten dauern.'));
  const { averageWatts, ftpWatts, paused } = proposal;
  const choice = createFtpChoice(settings, ftpWatts, !record.demo);
  return card(
    `FTP-Test: Vorschlag ${ftpWatts} W`,
    h('p', {}, `Im Test waren es im Mittel ${Math.round(averageWatts)} W, davon 95 %.`),
    ...choice,
    paused && h('p', { class: 'message' }, 'Während des Tests stand die Fahrt. Das Ergebnis ist eher zu hoch.'),
    record.demo && h('p', { class: 'hint' }, 'Aus einer Demo-Fahrt lässt sich nichts übernehmen.'),
    h('p', { class: 'hint' }, 'Grobe Schätzung: Die Watt kommen aus der Tabelle oder aus deiner Einstellung, nicht aus einer Messung.'),
  );
}

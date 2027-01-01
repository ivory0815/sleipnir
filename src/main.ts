import './style.css';
import { createServices, type RideSensors } from './app';
import { requestPersistence } from './lib/persistence';
import type { GhostPick } from './ride/ghost';
import { draftChosen } from './ride/pacers';
import { closeRide, hadDraft, type RideRecord } from './ride/record';
import type { Route } from './ride/route';
import { loadSettings, saveSettings } from './settings';
import { createDiagnosticsPage } from './ui/diagnosticsPage';
import type { View } from './ui/dom';
import { createHistoryDetailView, createHistoryView } from './ui/historyView';
import { createHomeView } from './ui/homeView';
import { createPacersView } from './ui/pacersView';
import { createRideView } from './ui/rideView';
import { createRoutesView } from './ui/routesView';
import { createSectorsView } from './ui/sectorsView';
import { createSettingsView } from './ui/settingsView';
import { createSoundTestView } from './ui/soundTestView';
import { createSummaryView } from './ui/summaryView';
import { createWorkoutEditor } from './ui/workoutEditor';
import { createWorkoutsView } from './ui/workoutsView';
import { courseForWorkout } from './workout/course';
import { stepsOf, type Workout } from './workout/workout';

const settings = loadSettings();
const services = createServices(settings);
const { recorder, rideDemo, store, library, ghosts, workouts } = services;

window.addEventListener('error', (event) => {
  // "Script error." ohne Quelle stammt aus fremdem Skript, z. B. vom Browser eingefügt.
  const place = event.filename ? ` (${event.filename}:${event.lineno})` : ' (ohne Quellenangabe)';
  recorder.note('Fehler', event.message + place);
});
window.addEventListener('unhandledrejection', (event) => recorder.note('Fehler', String(event.reason)));

const app = document.querySelector<HTMLElement>('#app')!;
let current: View | null = null;

/** Wechselt die Ansicht. Die Sensoren hängen an services und merken davon nichts. */
function show(view: View): void {
  current?.hide?.();
  current = view;
  app.replaceChildren(view.element);
  view.show?.();
  view.tick?.(Date.now());
}

const goHome = (): void => show(home);
const diagnostics = createDiagnosticsPage(services, () => {
  services.diagnosticDemo.disconnect();
  goHome();
});
const showHistory = (): void =>
  show(createHistoryView(services, settings, { back: goHome, open: (record) => show(createHistoryDetailView(services, settings, record, showHistory)) }));
const showWorkouts = (): void =>
  show(createWorkoutsView(services, settings, { back: goHome, edit: (workout, isNew) => show(createWorkoutEditor(services, settings, workout, isNew, (saved) => finishEdit(saved, isNew))) }));
function finishEdit(saved: Workout | null, isNew: boolean): void {
  if (saved && isNew) {
    settings.workout = saved.id;
    saveSettings(settings);
  }
  showWorkouts();
}

const home = createHomeView(services, settings, {
  ride: () => startRide(false, library.chosen(settings.course)),
  demo: () => startRide(true, library.chosen(settings.course)),
  chooseWorkout: showWorkouts,
  choosePacers: () => show(createPacersView(settings, goHome)),
  sectors: () => show(createSectorsView(services, settings, library.chosen(settings.course), goHome)),
  chooseRoute: () => show(createRoutesView(services, settings, goHome)),
  async resume(id) {
    // Noch im Fingertipp: Nach dem Laden erlaubte iOS keinen Ton mehr.
    services.audio.start();
    const record = await loadRide(id);
    await library.load();
    const route = library.find(record.courseId);
    if (!route) throw new Error(`Die Strecke „${record.course}“ ist nicht mehr da. Bitte wieder importieren oder die Fahrt speichern.`);
    startRide(record.demo, route, record);
  },
  async keep(id) {
    const record = closeRide(await loadRide(id));
    await store.saveRecord(record);
    show(createHistoryDetailView(services, settings, record, showHistory));
  },
  history: showHistory,
  settings: () => showSettings(),
  diagnostics: () => show(diagnostics),
});

function showSettings(): void {
  show(createSettingsView(settings, { back: goHome, testSound: () => show(createSoundTestView(services, settings, showSettings)) }));
}

async function loadRide(id: string): Promise<RideRecord> {
  const record = await store.load(id);
  if (!record) throw new Error('Fahrt nicht gefunden');
  return record;
}

/** Beim Fortsetzen fährt derselbe Geist weiter, gleich was inzwischen gewählt ist. */
function searchGhost(demo: boolean, course: Route, previous: RideRecord | null): Promise<GhostPick | null> | null {
  if (previous) return previous.ghost ? ghosts.find(course, previous.ghost) : null;
  return settings.ghost === 'aus' ? null : ghosts.choose(course, settings.ghost, demo, draftChosen(settings));
}

function startRide(demo: boolean, course: Route, previous: RideRecord | null = null): void {
  services.audio.start();
  if (demo) {
    void rideDemo.trainer.connect();
    void rideDemo.heartRate.connect();
  }
  void requestPersistence().then(({ state }) => recorder.note('Speichern', `Dauerhaftes Speichern: ${state}`));
  const workout = previous ? null : workouts.find(settings.workout);
  const steps = previous ? previous.snapshot?.workout?.steps : workout && stepsOf(workout, settings.ftpWatts);
  const ridden = steps ? courseForWorkout(course, steps) : course;
  const sensors: RideSensors = demo ? rideDemo : { trainer: services.trainer, control: services.control, cadence: services.cadence, heartRate: services.heartRate };
  show(
    createRideView({
      services,
      sensors,
      demo,
      course: ridden,
      settings,
      previous,
      workout,
      turnAt: ridden === course ? null : course.length,
      ghost: searchGhost(demo, course, previous),
      sectors: settings.sectors ? { route: course, bests: services.sectors.bests(course, previous ? hadDraft(previous) : draftChosen(settings)) } : null,
      onFinish(recording) {
        rideDemo.trainer.disconnect();
        rideDemo.heartRate.disconnect();
        show(createSummaryView(services, settings, recording, goHome));
      },
    }),
  );
}

goHome();
setInterval(() => {
  const now = Date.now();
  // Läuft auch verdeckt weiter: Der Displaytest misst Lücken zwischen den Aufrufen.
  if (current !== diagnostics) diagnostics.tick?.(now);
  current?.tick?.(now);
}, 250);

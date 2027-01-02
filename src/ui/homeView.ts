import logo from '../icons/logo.svg';
import type { Services } from '../app';
import { errorText, formatDay, formatDuration, formatNumber } from '../lib/format';
import { GHOST_OPTIONS, originalGhost, type BestPick, type GhostChoice } from '../ride/ghost';
import type { RideMeta } from '../ride/record';
import type { Route } from '../ride/route';
import { draftChosen } from '../ride/pacers';
import { saveSettings, type Settings } from '../settings';
import type { Metric } from '../sensors/types';
import type { BleSensorSource } from '../sensors/bleSource';
import { confirmButton } from './confirmButton';
import { button, card, h, segmented, setText, type View } from './dom';
import { pacerFacts } from './pacerView';
import { createProfile } from './profileView';
import { MAP_CREDIT, routeFacts, routeKind, surroundingsOf } from './routesView';
import { STATE_TEXT, stateTone } from './sensorsView';
import { workoutFacts } from './workoutsView';

export interface HomeActions {
  ride(): void;
  demo(): void;
  chooseRoute(): void;
  chooseWorkout(): void;
  choosePacers(): void;
  sectors(): void;
  /** Nicht beendete Fahrt fortsetzen oder als beendet speichern. Wirft bei Speicherfehlern. */
  resume(id: string): Promise<void>;
  keep(id: string): Promise<void>;
  history(): void;
  settings(): void;
  diagnostics(): void;
}

export function createHomeView(services: Services, settings: Settings, actions: HomeActions): View {
  const { recorder, trainer, cadence, heartRate, library } = services;
  const showAll = h('input', { type: 'checkbox' });

  function sensorRow(source: BleSensorSource, metric: Metric, title: string, unit: string) {
    const value = h('strong', { class: 'row-value' });
    const badge = h('span', { class: 'badge' });
    const message = h('p', { class: 'message' });
    const connect = button('Verbinden', () => void source.connect({ showAllDevices: showAll.checked }));
    return {
      element: h(
        'div',
        { class: 'sensor-row' },
        h('div', { class: 'row-text' }, h('h3', {}, title), badge),
        h('p', { class: 'row-reading' }, value, ` ${unit}`),
        connect,
        message,
      ),
      render() {
        const { status } = source;
        const reading = recorder.stateOf(source).values[metric];
        setText(value, reading == null ? '–' : String(Math.round(reading)));
        setText(badge, STATE_TEXT[status.state]);
        badge.dataset['tone'] = stateTone(status.state);
        setText(message, status.message ?? '');
        message.hidden = !status.message;
        const connected = status.state === 'connected';
        setText(connect, connected ? 'Wechseln' : 'Verbinden');
        connect.classList.toggle('primary', !connected && source === trainer);
        connect.disabled = status.state === 'choosing';
      },
    };
  }
  const trainerRow = sensorRow(trainer, 'power', 'Rolle (FTMS)', 'W');
  const cadenceRow = sensorRow(cadence, 'cadence', 'Trittfrequenz (optional)', 'U/min');
  const heartRow = sensorRow(heartRate, 'heartRate', 'Puls (optional)', 'S/min');

  const start = button('Losfahren', actions.ride, 'primary big');
  const startHint = h('p', { class: 'hint' }, 'Erst die Rolle verbinden. Dafür einschalten und kurz treten, damit sie aufwacht.');

  // --- Strecke ---
  const routeSlot = h('div', { class: 'stack' });
  function renderRoute(): void {
    const route = library.chosen(settings.course);
    routeSlot.replaceChildren(
      card(
        route.name,
        createProfile(route).element,
        h('p', {}, `${routeKind(route)}, ${routeFacts(route)}`),
        surroundingsOf(route) && h('p', { class: 'hint' }, `Umgebung: ${MAP_CREDIT}`),
        h('div', { class: 'actions wide-actions' }, button('Strecke wählen', actions.chooseRoute), button('Segmente', actions.sectors)),
        ...ghostChooser(route),
      ),
    );
  }

  // --- Training ---
  const workoutName = h('strong', {});
  const workoutInfo = h('span', {});
  function renderWorkout(): void {
    const workout = services.workouts.find(settings.workout);
    setText(workoutName, workout ? workout.name : 'Ohne Training');
    setText(workoutInfo, workout ? `${workoutFacts(workout, settings.ftpWatts)}, ${settings.workoutMode === 'erg' ? 'ERG' : 'Strecke'}` : 'freie Fahrt');
  }

  // --- Tempomacher ---
  const pacersName = h('strong', {});
  const pacersInfo = h('span', {});
  function renderPacers(): void {
    const { name, info } = pacerFacts(settings);
    setText(pacersName, name);
    setText(pacersInfo, info);
  }

  // --- Geist ---
  /** Zählt jede Anzeige der Strecke: Eine verspätete Suche gilt nicht mehr für eine andere. */
  let shownRoute = 0;
  function ghostChooser(route: Route): HTMLElement[] {
    const id = ++shownRoute;
    const original = originalGhost(route);
    // Mit Windschatten gefahrene Zeiten stehen für sich.
    const draft = draftChosen(settings);
    const hint = h('p', { class: 'hint ghost-hint' });
    let bests: { real: BestPick | null; demo: BestPick | null } | null = null;
    let problem = '';
    const describe = (): void => {
      const choice = effective();
      if (choice === 'aus') setText(hint, original ? 'Bestzeit oder Originaltour fahren auf Wunsch als Geist mit.' : 'Die eigene Bestzeit fährt auf Wunsch als Geist mit.');
      else if (choice === 'original') setText(hint, `Die aufgezeichnete Tour: ${formatDuration(original!.duration * 1000)}${route.loop ? ' je Runde' : ''}, ohne Standpausen.`);
      else if (problem) setText(hint, problem);
      else if (!bests) setText(hint, 'Bestzeit wird gesucht.');
      else {
        const { real, demo } = bests;
        const time = ({ ghost, startedAt }: BestPick): string => `${formatDuration(ghost.duration * 1000)}${route.loop ? ' je Runde' : ''}, ${new Date(startedAt).toLocaleDateString('de-DE')}`;
        setText(hint, `${real ? `Bestzeit${draft ? ' mit Windschatten' : ''}: ${time(real)}.` : `Noch keine ganze ${route.loop ? 'Runde' : 'Fahrt'} hier${draft ? ' mit Windschatten' : ', der Geist kommt danach'}.`}${demo ? ` Demo: ${formatDuration(demo.ghost.duration * 1000)}.` : ''}`);
      }
    };
    /** Ohne Zeiten in der Datei gibt es keine Originaltour. Der Wunsch bleibt für andere Strecken gespeichert. */
    const effective = (): GhostChoice => (settings.ghost === 'original' && !original ? 'aus' : settings.ghost);
    Promise.all([services.ghosts.best(route, false, draft), services.ghosts.best(route, true, draft)])
      .then(
        ([real, demo]) => (bests = { real, demo }),
        (error: unknown) => (problem = `Bestzeit nicht lesbar: ${errorText(error)}`),
      )
      .then(() => {
        if (id === shownRoute) describe();
      });
    describe();
    return [
      h('div', { class: 'ghost-choice' },
        h('h3', {}, 'Geist'),
        segmented<GhostChoice>(GHOST_OPTIONS.map((option) => ({ ...option, disabled: option.value === 'original' && !original })), effective(), (value) => {
          settings.ghost = value;
          saveSettings(settings);
          describe();
        }),
      ),
      hint,
    ];
  }

  // --- Wiederherstellung ---
  const recovery = h('div', { class: 'stack recovery' });
  recovery.hidden = true;

  function recoveryCard(ride: RideMeta): HTMLElement {
    const problem = h('p', { class: 'message', role: 'status' });
    problem.hidden = true;
    const attempt = (action: () => Promise<void>) => (): void => {
      void action().catch((error: unknown) => {
        setText(problem, `Das hat nicht geklappt, die Fahrt bleibt erhalten. ${errorText(error)}`);
        problem.hidden = false;
      });
    };
    const { seconds, distance } = ride.summary;
    return card(
      `Nicht beendete ${ride.demo ? 'Demo-Fahrt' : 'Fahrt'} gefunden`,
      h('p', {}, `${formatDay(ride.startedAt)}, ${formatDuration(seconds * 1000)}, ${formatNumber(distance / 1000, 2)} km, ${ride.course}`),
      h(
        'div',
        { class: 'actions' },
        button('Fortsetzen', attempt(() => actions.resume(ride.id)), 'primary'),
        button('Speichern', attempt(() => actions.keep(ride.id))),
        confirmButton('Verwerfen', 'Fahrt endgültig löschen?', attempt(async () => {
          await services.store.remove(ride.id);
          await refreshRecovery();
        })),
      ),
      problem,
    );
  }

  async function refreshRecovery(): Promise<void> {
    try {
      const open = (await services.store.list()).filter(({ state }) => state === 'active');
      recovery.replaceChildren(...open.map(recoveryCard));
      recovery.hidden = open.length === 0;
    } catch (error) {
      const text = `Gespeicherte Fahrten sind nicht lesbar: ${errorText(error)}. Neue Fahrten lassen sich womöglich nicht sichern.`;
      recorder.note('Speichern', text);
      recovery.replaceChildren(card('Speicher', h('p', { class: 'message' }, text)));
      recovery.hidden = false;
    }
  }

  function render(): void {
    trainerRow.render();
    cadenceRow.render();
    heartRow.render();
    const ready = trainer.status.state === 'connected';
    start.disabled = !ready;
    // Nach einem Fehlversuch sagt die Meldung beim Sensor, was zu tun ist.
    startHint.hidden = ready || Boolean(trainer.status.message);
  }

  return {
    element: h(
      'div',
      { class: 'page home' },
      h(
        'header',
        { class: 'topbar' },
        h('h1', {}, Object.assign(new Image(), { src: logo, alt: '', className: 'logo' }), 'Sleipnir'),
        h(
          'div',
          { class: 'actions' },
          button('Verlauf', actions.history),
          button('Einstellungen', actions.settings),
          button('Diagnose', actions.diagnostics),
        ),
      ),
      recovery,
      h(
        'div',
        { class: 'grid' },
        h(
          'div',
          { class: 'stack' },
          h(
            'section',
            { class: 'card' },
            h('h2', {}, 'Fahren'),
            trainerRow.element,
            cadenceRow.element,
            heartRow.element,
            h('label', { class: 'check' }, showAll, h('span', {}, 'Alle Geräte anzeigen, falls der Sensor in der Liste fehlt')),
            start,
            startHint,
          ),
        ),
        h(
          'div',
          { class: 'stack' },
          routeSlot,
          h('div', { class: 'card choices' },
            h('section', { class: 'workout-choice', 'aria-label': 'Training' }, h('p', {}, workoutName, workoutInfo), button('Training wählen', actions.chooseWorkout)),
            h('section', { class: 'workout-choice pacer-pick', 'aria-label': 'Tempomacher' }, h('p', {}, pacersName, pacersInfo), button('Tempomacher', actions.choosePacers)),
            h('section', { class: 'workout-choice', 'aria-label': 'Demo-Modus' }, h('p', {}, h('strong', {}, 'Demo-Modus'), h('span', {}, 'simulierte Werte, ohne Sensor')), button('Demo fahren', actions.demo)),
          ),
        ),
      ),
    ),
    show() {
      render();
      renderRoute();
      renderWorkout();
      renderPacers();
      void services.workouts.load().then(renderWorkout);
      void library.load().then(renderRoute);
      void refreshRecovery();
    },
    tick: render,
  };
}

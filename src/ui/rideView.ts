import { readInput, type RideSensors, type Services } from '../app';
import { WEBGL_AVAILABLE } from '../diagnostics/environment';
import { AdaptiveResolution } from '../lib/adaptiveResolution';
import { rideScene } from '../audio/mix';
import { errorText, formatDuration, formatNumber, formatTime } from '../lib/format';
import { FramePacer } from '../lib/framePacer';
import { FrameStats } from '../lib/frameStats';
import { Track, type Route } from '../ride/route';
import type { GhostPick } from '../ride/ghost';
import { NOTICEABLE } from '../ride/draft';
import { FuelAdvisor } from '../ride/fuel';
import { newPacerState, PACER_LOOKS } from '../ride/pacers';
import type { RideRecord } from '../ride/record';
import { RideRecorder } from '../ride/rideRecorder';
import { SectorRun } from '../ride/sectorRun';
import type { SectorBests } from '../ride/sectors';
import { MAX_WATTS, RideSession, type PowerMode } from '../ride/session';
import { POWER_ZONES, ZONE_SCALE_END, zoneOf } from '../ride/zones';
import { QUALITY_OPTIONS, type Quality } from '../scene/quality';
import type { ComicWorld, Offen } from '../scene/comic/welt';
import { GRAPHICS_SWITCHES, saveSettings, type Settings } from '../settings';
import { newWorkoutState, WorkoutRun } from '../workout/run';
import type { Workout } from '../workout/workout';
import { CONTROL_TEXT } from '../sensors/trainerControl';
import { button, checkbox, h, segmented, setText, type View } from './dom';
import { createAhead } from './aheadView';
import { createFuelHint } from './fuelView';
import { createGhostPanel, gapText, type GapText } from './ghostView';
import { createMap } from './mapView';
import { createPacerPanel } from './pacerView';
import { createProfile } from './profileView';
import { createSectorPanel } from './sectorView';
import { createTrainingPanel } from './trainingPanel';

/** Länger verdeckt als das: Hinweis anzeigen, dass die Zeit nicht zählt. */
const NOTICE_AFTER_S = 3;
const NOTICE_MS = 8000;
/** Begrenzung für gleichmäßige Abstände, und ab wann dann noch die Auflösung sinkt. */
const LIMITED_FPS = 30;
const LIMITED_MIN_FPS = 27;
/** So bremst das Rad hinter dem Ziel, m/s². */
const COAST_BRAKE = 2;
/** So oft folgt der Ton der Fahrt. */
const AUDIO_EVERY_MS = 100;

export interface RideOptions {
  services: Services;
  sensors: RideSensors;
  demo: boolean;
  course: Route;
  settings: Settings;
  /** Wiederhergestellte Fahrt: geht weiter, beginnt aber in der Pause. */
  previous: RideRecord | null;
  /** Mitfahrer, wird noch gesucht. null = ohne; ergibt die Suche null, gibt es (noch) keinen. */
  ghost: Promise<GhostPick | null> | null;
  /** Training einer neuen Fahrt. Eine wiederhergestellte bringt ihr eigenes mit. */
  workout: Workout | null;
  /** Wendepunkt, wenn eine Strecke von A nach B für das Training zum Pendel wurde. Der Geist fährt nur bis dorthin. */
  turnAt: number | null;
  /** Segmente der Strecke ohne Rückweg und die Bestzeiten, die noch gesucht werden. null = abgeschaltet. */
  sectors: { route: Route; bests: Promise<SectorBests> } | null;
  onFinish(recording: RideRecorder): void;
}

export function createRideView({ services, sensors, demo, course, settings, previous, ghost: search, workout, turnAt, sectors, onFinish }: RideOptions): View {
  const { recorder, keepAwake, audio } = services;
  const session = new RideSession(course, settings, previous?.snapshot);
  if (previous) session.pause();
  else if (workout) {
    session.workout = newWorkoutState(workout, settings.ftpWatts);
    session.mode = settings.workoutMode;
  }
  // Startwert für ERG ohne Training: locker.
  if (!previous && !workout) session.targetWatts = Math.round((settings.ftpWatts * 0.55) / 5) * 5;
  if (!previous) session.addPacers(newPacerState(settings));
  const recording = new RideRecorder(session, services.store, {
    demo,
    previous,
    onProblem: (text) => recorder.note('Speichern', `Fehler: ${text}`),
  });

  let ghost: GhostPick | null = null;
  const ghostPanel = createGhostPanel();
  // Kommt er erst später dazu, steht er trotzdem richtig: Sein Ort hängt nur an der Fahrzeit.
  search?.then(
    (pick) => {
      ghost = pick;
      recording.ghost = pick?.ref ?? recording.ghost;
      if (!pick && previous) ghostPanel.fail();
    },
    (error: unknown) => {
      recorder.note('Geist', `Fehler: ${errorText(error)}`);
      ghostPanel.fail();
    },
  );

  const sectorRun = sectors && new SectorRun(sectors.route, !demo);
  // Fortgesetzt läuft auch ein angefangenes Segment weiter.
  for (const { distance, seconds } of previous?.samples ?? []) sectorRun?.update(distance, seconds);
  sectors?.bests.then(
    (bests) => sectorRun!.learn(bests),
    (error: unknown) => recorder.note('Segmente', `Fehler: ${errorText(error)}`),
  );
  const sectorPanel = createSectorPanel();
  const pacerPanel = session.pacers && createPacerPanel(session.pacers);

  const training = session.workout && new WorkoutRun(session, session.workout);
  const fuel = new FuelAdvisor(session, settings, training ?? { current: null, announcesWithin: () => false });
  const trainingPanel = training && createTrainingPanel(session, training, () => session.mode === 'erg' && sensors.control.features.erg, () => {
    void recording.flush();
    render();
  });

  // --- Anzeige ---
  const metric = (label: string, unit: string, variant = '') => {
    const value = h('output', {}, '–');
    const note = h('p', { class: 'metric-note' });
    const element = h(
      'div',
      { class: `metric ${variant}`.trim() },
      h('p', { class: 'metric-label' }, label),
      h('p', { class: 'metric-value' }, value, h('span', {}, unit)),
      note,
    );
    return { element, value, note };
  };
  const watts = metric('Leistung', 'W', 'main');
  const cadence = metric('Trittfrequenz', 'U/min');
  const speed = metric('Tempo', 'km/h');
  const heart = metric('Puls', 'S/min');
  const time = metric('Zeit', '', 'minor');
  const distance = metric('Distanz', 'km', 'minor');
  const grade = metric('Steigung', '%', 'minor');

  // Leistungsbereich: Farbe der Wattzahl, Name und Balken mit Zeiger
  const zoneName = h('p', { class: 'zone-name' });
  const zonePointer = h('span', { class: 'zone-pointer' });
  const zoneBar = h(
    'div',
    { class: 'zone-bar', 'aria-hidden': 'true' },
    ...POWER_ZONES.map(({ from, color }, index) => {
      const part = h('span', {});
      part.style.flexGrow = String((POWER_ZONES[index + 1]?.from ?? ZONE_SCALE_END) - from);
      part.style.background = color;
      return part;
    }),
    zonePointer,
  );
  watts.element.append(zoneBar, zoneName);

  const map = createMap(course);
  const ahead = createAhead(course);
  const profile = createProfile(course);
  const fuelHint = createFuelHint();
  const lapName = h('span', { class: 'lap-name' });
  const lapPlace = h('span', {});
  const lap = h('p', { class: 'metric-label lap' }, lapName, lapPlace);
  const notice = h('p', { class: 'ride-notice', role: 'status' });
  const performanceText = h('p', { class: 'ride-fps' });
  performanceText.hidden = true;
  const stage = h('div', { class: 'ride-stage' });
  const stageMessage = h('p', { class: 'ride-stage-message' });

  // --- Leistung einstellen ---
  const setting = h('output', { class: 'setting-value' });
  const change = (label: string, name: string, action: () => void): HTMLButtonElement => {
    const element = button(label, () => {
      action();
      render();
    }, 'step');
    element.setAttribute('aria-label', name);
    return element;
  };
  function setStrength(percent: number): void {
    settings.gradeStrength = Math.min(100, Math.max(0, percent));
    saveSettings(settings);
  }
  const flatter = change('−', 'Steigungsstärke verringern', () => setStrength(settings.gradeStrength - 10));
  const steeper = change('+', 'Steigungsstärke erhöhen', () => setStrength(settings.gradeStrength + 10));
  const wattSteps = [-25, -5, 5, 25].map((step) => ({
    step,
    element: change(step < 0 ? `−${-step}` : `+${step}`, `${step} Watt`, () => (session.targetWatts += step)),
  }));
  const control = h('div', { class: 'control' });
  const showMode = (mode: PowerMode): void => {
    if (mode !== session.mode) {
      session.mode = mode;
      training?.modeChanged();
    }
    if (mode === 'sim') control.replaceChildren(flatter, setting, steeper);
    else {
      const [bigDown, down, up, bigUp] = wattSteps.map(({ element }) => element);
      control.replaceChildren(bigDown!, down!, setting, up!, bigUp!);
    }
    render();
  };

  // --- Pause ---
  const pauseTitle = h('h2', {}, 'Pause');
  const pauseText = h('p', {});
  const displayText = h('p', { class: 'hint' });
  const resume = button('Weiter', () => {
    audio.start();
    session.resume();
    render();
  }, 'primary big');
  const reconnect = button('Rolle verbinden', () => void sensors.trainer.connect(), 'primary big');
  // Nach einem Neustart der App sind alle Sensoren getrennt, auch der Pulsgurt.
  const connectHeart = button('Pulsgurt verbinden', () => void sensors.heartRate.connect());
  const heartText = h('p', { class: 'message' });
  const end = button('Fahrt beenden', finish, 'big');
  const overlay = h(
    'div',
    { class: 'ride-overlay' },
    h(
      'section',
      { class: 'card', role: 'dialog', 'aria-label': 'Fahrt pausiert' },
      pauseTitle,
      pauseText,
      h('div', { class: 'actions' }, resume, reconnect, end, connectHeart),
      heartText,
      h(
        'div',
        { class: 'pause-options' },
        h('p', { class: 'label' }, 'Grafikqualität'),
        segmented<Quality>(QUALITY_OPTIONS, settings.quality, (value) => {
          settings.quality = value;
          saveSettings(settings);
          void loadWorld();
        }),
      ),
      h(
        'div',
        { class: 'checks' },
        checkbox('Ton an', settings.sound, (on) => {
          settings.sound = on;
          saveSettings(settings);
          audio.settingsChanged();
        }),
        checkbox('Trinken und Essen erinnern', settings.fuelReminders, (on) => {
          settings.fuelReminders = on;
          saveSettings(settings);
        }),
        ...GRAPHICS_SWITCHES.map(({ key, label }) =>
          checkbox(label, settings[key], (on) => {
            settings[key] = on;
            saveSettings(settings);
            if (key !== 'showFps') resetResolution();
            render();
          }),
        ),
      ),
      displayText,
    ),
  );
  overlay.hidden = true;
  const pauseButton = button('Pause', () => {
    session.pause();
    render();
  }, 'pause');

  const values = h(
    'div',
    { class: 'ride-values' },
    watts.element,
    cadence.element,
    speed.element,
    heart.element,
  );
  const element = h(
    'div',
    { class: `page ride${training ? ' training' : ''}` },
    stage,
    stageMessage,
    values,
    h('div', { class: 'ride-trip' }, time.element, distance.element, grade.element),
    map.element,
    sectorPanel.element,
    h('div', { class: 'ride-side' }, h('div', { class: 'ride-gaps' }, pacerPanel?.element, ghostPanel.element), performanceText),
    // Im Training stehen Hinweise unter der Anzeige, sonst an ihrem festen Platz.
    ...(trainingPanel ? [h('div', { class: 'training-column' }, trainingPanel.panel, notice, fuelHint.element), trainingPanel.controls] : [notice, fuelHint.element]),
    h(
      'div',
      { class: 'ride-bottom' },
      h(
        'div',
        { class: 'ride-panel power-panel' },
        segmented<PowerMode>(
          [
            { value: 'sim', label: 'Strecke' },
            { value: 'erg', label: 'ERG' },
          ],
          session.mode,
          showMode,
        ),
        control,
      ),
      h('div', { class: 'ride-panel profile-panel' }, ahead.element, h('div', { class: 'lap-row' }, lap, profile.element)),
      pauseButton,
    ),
    overlay,
  );
  const modeSwitch = element.querySelector<HTMLElement>('.power-panel > :first-child')!;

  // --- 3D-Welt ---
  let world: ComicWorld | null = null;
  let stats = new FrameStats();
  const pacer = new FramePacer();
  let resolution: AdaptiveResolution | null = null;
  let fullPixelRatio = 1;
  /** Steigt bei jedem Laden und beim Verlassen; verspätete Ladevorgänge verwerfen sich selbst. */
  let loadId = 0;
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => resize());
  observer?.observe(stage);

  function resize(): void {
    world?.resize(stage.clientWidth, stage.clientHeight);
  }

  function minFps(): number {
    const target = world?.minFps ?? LIMITED_FPS;
    return settings.limitFps ? Math.min(target, LIMITED_MIN_FPS) : target;
  }

  /** Beginnt mit voller Auflösung und misst neu. */
  function resetResolution(): void {
    stats = new FrameStats();
    world?.setPixelRatio(fullPixelRatio);
    resolution = world && settings.autoResolution ? new AdaptiveResolution(fullPixelRatio, minFps()) : null;
  }

  function measure(now: number): void {
    stats.frame(now);
    const ratio = resolution?.frame(now) ?? null;
    if (ratio === null) return;
    world?.setPixelRatio(ratio);
    recorder.note('3D', `Pixeldichte ${formatNumber(ratio, 2)} (voll: ${formatNumber(fullPixelRatio, 2)})`);
  }

  function showStageMessage(text: string): void {
    setText(stageMessage, text);
    stageMessage.hidden = text === '';
  }

  function unloadWorld(): void {
    loadId++;
    const old = world;
    world = null;
    resolution = null;
    old?.renderer.domElement.remove();
    old?.dispose();
  }

  /** Ohne 3D läuft die Fahrt mit allen Anzeigen weiter. */
  async function loadWorld(): Promise<void> {
    unloadWorld();
    if (!WEBGL_AVAILABLE) {
      showStageMessage('Dieser Browser stellt kein WebGL 2 bereit. Die Fahrt läuft ohne 3D-Ansicht.');
      return;
    }
    const id = loadId;
    const { quality } = settings;
    const say = (text: string): void => { if (id === loadId) showStageMessage(text); };
    const note = (text: string): void => recorder.note('Strecke', text);
    say('Strecke wird geladen');
    const canvas = document.createElement('canvas');
    let lost = false;
    canvas.addEventListener('webglcontextlost', () => {
      lost = true;
      if (world?.renderer.domElement !== canvas) return;
      recorder.note('3D', 'WebGL-Kontext in der Fahrt verloren');
      unloadWorld();
      showStageMessage('Der Browser hat die 3D-Ansicht beendet. Die Fahrt läuft weiter. Neu laden: Pause, dann Grafikqualität wählen.');
    });
    let open: Offen | null = null;
    let built: ComicWorld | null = null;
    try {
      const { ComicWorld, openComic } = await import('../scene/comic/welt');
      if (id !== loadId) return;
      open = await openComic(course, quality, session.position, (share) => say(`Strecke wird geladen, ${Math.round(share * 100)} %`), note);
      if (id !== loadId) return open.world.close();
      if (open.broken || open.world.problem) sceneryNotice = 'Die echte Strecke ließ sich nicht öffnen, du fährst in einer erfundenen Landschaft. Unter „Strecke wählen“ lässt sie sich neu laden.';
      built = new ComicWorld(canvas, course, quality, settings.heightCm, open, session.position, search !== null, note, session.pacers?.riders.map((_, index) => PACER_LOOKS[index]!.color));
      stage.append(canvas);
      built.resize(stage.clientWidth, stage.clientHeight);
      // Der Boden in Sichtweite wird vor dem ersten Bild gemalt; die Anzeigen laufen weiter.
      await built.prepare((share) => say(`Boden wird gemalt, ${Math.round(share * 100)} %`), () => id === loadId);
      if (lost) throw new Error('Der Browser hat die 3D-Grafik beendet.');
      if (id === loadId) {
        world = built;
        resize();
        fullPixelRatio = built.info().pixelRatio;
        resetResolution();
        showStageMessage('');
        return;
      }
    } catch (error) {
      if (id === loadId) {
        recorder.note('3D', `Fehler: ${errorText(error)}`);
        showStageMessage(`Die 3D-Ansicht konnte nicht starten, die Fahrt läuft trotzdem. ${errorText(error)}`);
      }
    }
    canvas.remove();
    if (built) built.dispose();
    else open?.world.close();
  }

  // --- Rolle ---
  /** Sagt der Rolle, was gerade gilt. Wie oft geschrieben wird, entscheidet die Steuerung. */
  function driveTrainer(): void {
    // Nach dem letzten Block gibt es kein Ziel mehr: wieder der Strecke folgen.
    if (training?.finished && session.mode === 'erg' && !ergEnded) {
      ergEnded = true;
      modeSwitch.querySelector('button')?.click();
    }
    sensors.control.drive(
      !session.running ? { kind: 'idle' }
        : session.mode === 'erg' ? { kind: 'erg', watts: session.targetWatts }
          : { kind: 'sim', grade: course.gradeAt(session.position) * (settings.gradeStrength / 100), crr: settings.crr, cw: 0.5 * settings.airDensity * settings.cdA },
    );
  }
  let ergEnded = false;

  // --- Ablauf ---
  let frameRequest = 0;
  let lastFrame: number | null = null;
  let skippedBefore = 0;
  let noticeUntil = 0;
  /** Einmaliger Hinweis zur echten Strecke, sobald gefahren wird. */
  let sceneryNotice = '';
  let sceneryUntil = 0;
  let lastAudio = -Infinity;
  let extrasProblem = '';
  /** Ausrollen hinter dem Ziel, m und m/s. null = nichts gefahren, z. B. am Ziel wiederhergestellt. */
  let rolled: number | null = null;
  let rolling: number | null = null;

  function loop(now: number): void {
    frameRequest = requestAnimationFrame(loop);
    const input = readInput(recorder, sensors);
    session.advance(now, input);
    recording.tick(now, input);
    extras(now, input.cadence);
    if (!pacer.due(now, settings.limitFps ? LIMITED_FPS : null)) return;
    const seconds = lastFrame === null ? 0 : Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    if (!world) return;
    // Hinter dem Ziel rollt das Rad im Bild noch aus, Zeit und Distanz stehen schon.
    if (session.finished) {
      rolling = Math.max(0, (rolling ?? (rolled === null ? 0 : session.speed)) - seconds * COAST_BRAKE);
      rolled = (rolled ?? 0) + rolling * seconds;
    } else rolled = 0;
    const coasting = session.finished && rolling !== null && rolling > 0;
    // Steht die Fahrt, vergeht in der Welt keine Zeit: Die Figur friert ein.
    world.update(session.running || coasting ? seconds : 0, {
      distance: session.position + (rolled ?? 0),
      speed: session.finished ? (rolling ?? 0) : session.speed,
      cadence: session.finished ? 0 : (input.cadence ?? 0),
      load: session.watts / Math.max(1, settings.ftpWatts),
      tuck: session.finished ? 0 : session.tuck,
      // Am Ziel steht die Fahrzeit, also auch der Geist.
      ghost: ghost && { distance: ghost.ghost.distanceAt(session.elapsed), speed: session.finished ? 0 : ghost.ghost.speedAt(session.elapsed) },
      pacers: pacersNow().map(({ distance, speed, watts }) => ({ distance, speed: session.finished ? 0 : speed, load: watts / Math.max(1, settings.ftpWatts) })),
    });
    // Vor dem Zeichnen: Eine neue Pixeldichte leert die Zeichenfläche.
    measure(now);
    world.render();
  }

  /** Tempomacher am selben Augenblick wie session.position. */
  function pacersNow(): { distance: number; speed: number; watts: number }[] {
    return (session.pacers?.riders ?? []).map(({ previous, distance, speed, watts }) => ({ distance: previous + (distance - previous) * session.between, speed, watts }));
  }

  /** Ansagen und Ton. Nach der Aufzeichnung und abgeschirmt: Ein Fehler hier darf die Fahrt nicht stören. */
  function extras(now: number, cadence: number | null): void {
    try {
      if (session.running || session.finished) sectorRun?.update(session.position, session.elapsed);
      const event = training?.update(cadence) ?? null;
      if (event) audio.signal(event);
      if (event && event !== 'count') render();
      if (fuel.update()) {
        audio.signal('fuel');
        // Gleich sichern, sonst käme derselbe Hinweis nach einem Absturz noch einmal.
        void recording.flush();
        render();
      }
      if (now - lastAudio < AUDIO_EVERY_MS) return;
      lastAudio = now;
      driveTrainer();
      audio.update(session.running ? rideScene(session.speed, cadence ?? 0, course.wrap(session.position), course instanceof Track ? { birds: course.birdsAt(session.position), brook: 0 } : undefined) : null);
    } catch (error) {
      const text = errorText(error);
      if (text !== extrasProblem) recorder.note('Ansagen', `Fehler: ${text}`);
      extrasProblem = text;
    }
  }

  const onVisibility = (): void => {
    if (document.visibilityState !== 'hidden') return;
    session.suspend(performance.now());
    stats.pause();
    void recording.flush();
  };
  const onPageHide = (): void => void recording.flush();

  function finish(): void {
    onFinish(recording);
  }

  function savedText(): string {
    if (recording.problem !== null) return `Sichern gescheitert: ${recording.problem}.`;
    if (recording.savedAt !== null) return `Fahrt gesichert um ${formatTime(recording.savedAt)}.`;
    return previous ? 'Die bisherige Fahrt ist gesichert.' : 'Gesichert wird, sobald das Rad rollt.';
  }

  function noticeText(now: number, held: boolean): string {
    const { status } = sensors.trainer;
    if (recording.problem !== null) return 'Sichern klappt gerade nicht. App offen lassen, nach der Fahrt gleich teilen.';
    if (!held && status.state !== 'connected') return 'Rolle getrennt, verbinde neu. Das Rad rollt aus.';
    const skipped = session.skippedSeconds - skippedBefore;
    if (skipped > 0) {
      skippedBefore = session.skippedSeconds;
      if (skipped >= NOTICE_AFTER_S) {
        noticeUntil = now + NOTICE_MS;
        lastSkipped = skipped;
      }
    }
    if (now < noticeUntil) return `Seite war ${formatDuration(lastSkipped * 1000)} verdeckt. Diese Zeit zählt nicht.`;
    if (sceneryNotice && sceneryUntil === 0 && !held) sceneryUntil = now + NOTICE_MS;
    if (now < sceneryUntil) return sceneryNotice;
    return demo ? 'Demo: simulierte Rolle und simulierter Puls' : '';
  }
  let lastSkipped = 0;

  function renderPerformance(): void {
    const summary = settings.showFps && world ? stats.summary() : null;
    performanceText.hidden = summary === null;
    if (!summary || !world) return;
    const { drawCalls, triangles, pixelRatio } = world.info();
    setText(
      performanceText,
      `${formatNumber(summary.fps, 0)} FPS, längstes Bild ${formatNumber(summary.worstMs, 0)} ms\n` +
        `${drawCalls} Aufrufe, ${formatNumber(triangles / 1000, 0)} Tsd. Dreiecke, Pixeldichte ${formatNumber(pixelRatio, 2)}`,
    );
  }

  function render(): void {
    const now = Date.now();
    const input = readInput(recorder, sensors);
    const summary = session.summary();
    driveTrainer();
    const { position, mode } = session;
    const held = !session.running;
    const power = session.watts;

    setText(watts.value, String(Math.round(power)));
    const share = `${Math.round((power / settings.ftpWatts) * 100)} % FTP`;
    const state = sensors.control.state;
    const stuck = state === 'unsupported' || state === 'refused';
    setText(watts.note, stuck ? `${share} · ${CONTROL_TEXT[state]}` : share);
    watts.note.classList.toggle('warning', stuck);
    const zone = zoneOf(power, settings.ftpWatts);
    values.style.setProperty('--zone', zone.color);
    setText(zoneName, `Z${zone.number} ${zone.name}`);
    zonePointer.style.left = `${Math.min(1, power / settings.ftpWatts / ZONE_SCALE_END) * 100}%`;
    setText(cadence.value, input.cadence === null ? '–' : String(Math.round(input.cadence)));
    setText(speed.value, formatNumber(session.finished ? 0 : session.speed * 3.6, 1));
    setText(heart.value, input.heartRate === null ? '–' : String(Math.round(input.heartRate)));
    setText(time.value, formatDuration(summary.seconds * 1000));
    setText(distance.value, formatNumber(summary.distance / 1000, 2));
    // "+ 0" macht aus -0 eine 0, sonst stünde auf ebener Strecke "-0,0".
    const percent = Math.round(course.gradeAt(position) * 1000) / 10 + 0;
    setText(grade.value, formatNumber(percent, 1).replace('-', '−'));
    const ghostAt = ghost?.ghost.distanceAt(session.elapsed) ?? null;
    const gap = ghost?.ghost.gap(position, session.elapsed) ?? null;
    if (ghost && gap && position <= (turnAt ?? Infinity)) ghostPanel.set(ghost.ref.kind, gap);
    profile.set(position, ghostAt);
    ahead.set(position);
    map.set(position, ghostAt, pacersNow().map(({ distance }, index) => ({ distance, color: PACER_LOOKS[index]!.color })));
    pacerPanel?.set(position, session.elapsed, held || session.pacers!.shelter < NOTICEABLE ? 0 : session.pacers!.shelter);
    sectorPanel.set(sectorRun?.view(position, session.elapsed, session.speed) ?? null);
    setText(lapName, course.name);
    setText(lapPlace, turnAt !== null ? (course.wrap(position) < turnAt ? 'hin' : 'zurück') : course.loop ? `Runde ${Math.floor(position / course.length) + 1}` : `noch ${formatNumber(Math.max(0, course.length - position) / 1000, 1)} km`);

    setText(setting, mode === 'sim' ? `${settings.gradeStrength} %` : `${session.targetWatts} W`);
    setting.dataset['label'] = mode === 'sim' ? 'Steigung' : 'Ziel';
    flatter.disabled = settings.gradeStrength <= 0;
    steeper.disabled = settings.gradeStrength >= 100;
    fuelHint.set(held ? null : fuel.current);
    trainingPanel?.render();
    for (const { step, element } of wattSteps) element.disabled = step < 0 ? session.targetWatts <= 0 : session.targetWatts >= MAX_WATTS;

    const text = noticeText(now, held);
    setText(notice, text);
    notice.hidden = text === '' || held;
    notice.classList.toggle('info', demo && now >= noticeUntil && recording.problem === null);

    renderPerformance();

    overlay.hidden = !held;
    pauseButton.disabled = held;
    if (held) {
      const byUser = session.isHeld('user');
      const lost = sensors.trainer.status.state !== 'connected';
      const { finished } = session;
      setText(pauseTitle, finished ? 'Ziel erreicht' : byUser ? 'Pause' : 'Rolle getrennt');
      setText(
        pauseText,
        finished
          ? `${course.name}: ${formatNumber(summary.distance / 1000, 1)} km und ${Math.round(summary.ascent)} Höhenmeter in ${formatDuration(summary.seconds * 1000)}.${gap ? ` ${finishText(gapText(gap))}` : ''}`
          : lost
          ? `${byUser ? 'Die Rolle ist getrennt.' : 'Die Fahrt ist angehalten und bleibt erhalten.'} ${
              sensors.trainer.status.message ?? 'Rolle einschalten.'
            }${byUser ? '' : ' Sobald er wieder da ist, geht es von selbst weiter.'}`
          : training ? 'Zeit, Distanz und Training stehen.' : 'Zeit und Distanz stehen.',
      );
      end.classList.toggle('primary', finished);
      resume.hidden = finished || !byUser;
      reconnect.hidden = finished || !lost;
      const heartStatus = sensors.heartRate.status;
      connectHeart.hidden = finished || demo || heartStatus.state === 'connected';
      setText(heartText, demo ? '' : (heartStatus.message ?? ''));
      heartText.hidden = heartText.textContent === '';
      setText(displayText, `${savedText()} ${keepAwake.describe()}`);
    }
  }
  showMode(session.mode);

  return {
    element,
    show() {
      keepAwake.enable();
      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('pagehide', onPageHide);
      frameRequest = requestAnimationFrame(loop);
      void loadWorld();
    },
    /** Eine Fahrtansicht wird genau einmal benutzt; danach ist sie verbraucht. */
    hide() {
      cancelAnimationFrame(frameRequest);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      observer?.disconnect();
      unloadWorld();
      keepAwake.disable();
      audio.end();
      sensors.control.release();
    },
    tick: render,
  };
}

/** "12 s vor dem Geist." */
function finishText({ state, seconds, place }: GapText): string {
  return state === 'level' ? 'Gleichauf mit dem Geist.' : `${seconds} ${place}.`;
}

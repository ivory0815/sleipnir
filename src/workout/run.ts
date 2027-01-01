import type { RideSession } from '../ride/session';
import type { WorkoutLap, WorkoutResult } from './result';
import { roundWatts, stepsOf, type Workout, type WorkoutStep } from './workout';

/** So lange vor dem Wechsel kommt die Ansage, s. */
export const LEAD_S = 10;
/** So lange steht die Ansage nach dem Wechsel, s Fahrzeit. */
const DONE_S = 6;
export const INTENSITY_STEP = 5;
export const INTENSITY_RANGE = [50, 150] as const;
/** So weit darf die Leistung vom Ziel abweichen: 10 %, mindestens aber 15 W. */
const BAND_SHARE = 0.1;
const BAND_WATTS = 15;
/** Ab diesem Anteil der FTP wartet eine Trink-Erinnerung lieber auf die nächste Erholung. */
const HARD_SHARE = 0.9;

/**
 * Stand des Trainings. Gehört zur Fahrt und wird mit ihr gesichert, samt Ablauf: Wird das Training
 * inzwischen geändert oder gelöscht, geht die Fahrt trotzdem richtig weiter. Alle Zeiten sind Fahrzeit.
 */
export interface WorkoutState {
  id: string;
  name: string;
  /** FTP zu Beginn. Eine spätere Änderung verschiebt die Ziele nicht mitten in der Fahrt. */
  ftpWatts: number;
  steps: readonly WorkoutStep[];
  /** Das Training beginnt mit dem ersten Tritt. */
  started: boolean;
  /** Laufender Block; steps.length = geschafft. */
  index: number;
  /** % */
  intensity: number;
  /** Fahrzeit und Arbeit zu Beginn des laufenden Blocks. */
  stepStart: number;
  stepJoules: number;
  /** Zeit im Zielbereich und Arbeit genau nach Vorgabe, laufender Block. */
  onTarget: number;
  targetJoules: number;
  laps: WorkoutLap[];
}

export function newWorkoutState(workout: Workout, ftpWatts: number): WorkoutState {
  return {
    id: workout.id, name: workout.name, ftpWatts, steps: stepsOf(workout, ftpWatts),
    started: false, index: 0, intensity: 100, stepStart: 0, stepJoules: 0, onTarget: 0, targetJoules: 0, laps: [],
  };
}

/** Unabhängig vom laufenden Stand, denn gespeichert wird erst etwas später. steps und fertige laps ändern sich nie. */
export const copyWorkoutState = (state: WorkoutState): WorkoutState => ({ ...state, laps: [...state.laps] });

/** Ergebnis bis hierher, der angefangene Block eingeschlossen. */
export function workoutResult(state: WorkoutState, seconds: number, joules: number): WorkoutResult {
  const { id, name, ftpWatts, steps, laps } = state;
  const open = state.started && state.index < steps.length && seconds > state.stepStart ? [lapOf(state, seconds, joules)] : [];
  return { id, name, ftpWatts, blocks: steps.length, laps: [...laps, ...open] };
}

function lapOf(state: WorkoutState, end: number, joules: number): WorkoutLap {
  const { kind, round, seconds: planned } = state.steps[state.index]!;
  const { stepStart: start } = state;
  const seconds = end - start;
  const tenth = (value: number): number => Math.round(value * 10) / 10;
  return {
    kind, round, planned, start, end,
    targetWatts: seconds > 0 ? tenth(state.targetJoules / seconds) : 0,
    averageWatts: seconds > 0 ? tenth((joules - state.stepJoules) / seconds) : 0,
    onTarget: Math.min(seconds, state.onTarget),
  };
}

export const inBand = (watts: number, target: number): boolean => Math.abs(watts - target) <= Math.max(BAND_WATTS, target * BAND_SHARE);

export interface WorkoutCue {
  phase: 'soon' | 'done';
  /** null = Ende des Trainings. */
  watts: number | null;
  /** Die Vorgabe ändert sich nicht. */
  same: boolean;
  /** Ganze Sekunden bis zum Wechsel. */
  seconds: number;
}

export type WorkoutEvent = 'up' | 'down' | 'count' | 'change';

/**
 * Führt durch ein Training: zählt die Blöcke herunter, sagt Wechsel an und setzt die Zielleistung der Fahrt.
 * Im ERG-Modus geht sie von dort an die Rolle.
 */
export class WorkoutRun {
  current: WorkoutCue | null = null;
  readonly state: WorkoutState;
  private changedAt: number;
  private lastSeconds: number;

  constructor(private readonly session: RideSession, state: WorkoutState) {
    this.state = state;
    this.lastSeconds = this.changedAt = session.seconds;
    if (!state.started) this.apply();
    // Nach dem Neuladen gilt die Zielleistung aus der Sicherung; die Anzeige erinnert nur daran.
    else if (!this.finished) this.current = this.cue('done', this.targetAt(state.index), false);
  }

  get finished(): boolean {
    return this.state.index >= this.state.steps.length;
  }

  get step(): WorkoutStep | null {
    return this.state.steps[this.state.index] ?? null;
  }

  /** Zielleistung des laufenden Blocks. null = Training beendet. */
  get target(): number | null {
    return this.finished ? null : this.targetAt(this.state.index);
  }

  targetAt(index: number): number {
    const { steps, intensity } = this.state;
    return roundWatts((steps[index]!.watts * intensity) / 100);
  }

  /** Restzeit des Blocks, s. */
  get left(): number {
    const { step, state, session } = this;
    if (!step) return 0;
    return state.started ? Math.max(0, state.stepStart + step.seconds - session.seconds) : step.seconds;
  }

  /** Nach jedem session.advance() aufrufen. Liefert, was gerade passiert ist, für den Ton. */
  update(cadence: number | null): WorkoutEvent | null {
    const { session, state } = this;
    const passed = session.seconds - this.lastSeconds;
    this.lastSeconds = session.seconds;
    if (!session.running || passed <= 0) return null;
    if (!state.started) {
      if (cadence === null ? session.watts <= 0 : cadence <= 0) return null;
      this.begin();
      this.announceNow();
      return 'change';
    }
    if (this.current?.phase === 'done' && session.seconds - this.changedAt >= DONE_S) this.current = null;
    if (this.finished) return null;

    this.collect(passed);
    let changed = false;
    while (!this.finished && session.seconds >= state.stepStart + this.step!.seconds) {
      // Der nächste Block beginnt am genauen Ende, nicht erst mit diesem Bild: So läuft die Dauer nicht davon.
      this.close(state.stepStart + this.step!.seconds);
      changed = true;
    }
    if (changed) {
      this.enter();
      return 'change';
    }
    return this.countDown();
  }

  /** Nächster Block sofort. */
  skip(): void {
    if (this.finished) return;
    if (!this.state.started) this.begin();
    this.close(this.session.seconds);
    this.enter();
  }

  /** Alle Ziele ab sofort um so viele Prozentpunkte höher oder niedriger. */
  changeIntensity(points: number): void {
    const { state } = this;
    if (this.finished) return;
    const [min, max] = INTENSITY_RANGE;
    const before = this.targetAt(state.index);
    state.intensity = Math.min(max, Math.max(min, state.intensity + points));
    if (this.targetAt(state.index) !== before) this.apply();
    const { current } = this;
    if (current?.phase === 'soon') this.current = { ...this.upcoming(), seconds: current.seconds };
    else if (state.started) this.announceNow(this.targetAt(state.index) === before);
  }

  /** Zwischen Strecke und ERG umgeschaltet: Die Ansage wird neu geschrieben. */
  modeChanged(): void {
    if (!this.state.started || this.finished) return;
    if (this.current?.phase === 'soon') this.current = { ...this.upcoming(), seconds: this.current.seconds };
    else this.announceNow();
  }

  /** Für die Trink-Erinnerungen: Kommt gleich eine Ansage, oder ist es gerade zu hart? */
  announcesWithin(seconds: number): boolean {
    const { state, step } = this;
    if (!step || !state.started) return false;
    if (this.current || this.left - LEAD_S <= seconds) return true;
    return step.kind !== 'rest' && this.targetAt(state.index) >= HARD_SHARE * state.ftpWatts;
  }

  private begin(): void {
    const { state, session } = this;
    state.started = true;
    state.stepStart = session.seconds;
    state.stepJoules = session.joules;
  }

  private collect(passed: number): void {
    const { state, session } = this;
    const target = this.targetAt(state.index);
    state.targetJoules += target * passed;
    if (inBand(session.watts, target)) state.onTarget += passed;
  }

  private close(at: number): void {
    const { state, session } = this;
    state.laps.push(lapOf(state, at, session.joules));
    Object.assign(state, { index: state.index + 1, stepStart: at, stepJoules: session.joules, onTarget: 0, targetJoules: 0 });
  }

  /** Stellt die Zielleistung auf den laufenden Block. */
  private apply(): void {
    this.session.targetWatts = this.targetAt(this.state.index);
  }

  private enter(): void {
    const before = this.session.targetWatts;
    if (!this.finished) this.apply();
    this.announceNow(this.session.targetWatts === before);
  }

  private announceNow(same = false): void {
    this.changedAt = this.session.seconds;
    this.current = this.cue('done', this.target, same);
  }

  private countDown(): WorkoutEvent | null {
    const { left, current, session } = this;
    if (current?.phase !== 'soon') {
      if (left > Math.min(LEAD_S, this.step!.seconds / 2)) return null;
      const next = (this.current = this.upcoming());
      if (next.same) return null;
      return next.watts !== null && next.watts > session.targetWatts ? 'up' : 'down';
    }
    const seconds = Math.ceil(left);
    if (seconds >= current.seconds) return null;
    current.seconds = seconds;
    return seconds <= 3 ? 'count' : null;
  }

  private upcoming(): WorkoutCue {
    const { session, state } = this;
    const next = state.index + 1;
    const seconds = Math.ceil(this.left);
    if (next >= state.steps.length) return { ...this.cue('soon', null, false), seconds };
    const watts = this.targetAt(next);
    return { ...this.cue('soon', watts, watts === session.targetWatts), seconds };
  }

  private cue(phase: WorkoutCue['phase'], watts: number | null, same: boolean): WorkoutCue {
    return { phase, watts, same, seconds: 0 };
  }
}

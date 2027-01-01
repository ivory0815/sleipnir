import type { Settings } from '../settings';
import type { Route } from './route';
import { drinkOn, fuelStateAfter, newFuelState, type FuelState } from './fuel';
import { PacerField, type PacerState } from './pacers';
import { followDrive, followTuck, stepSpeed, type PhysicsParameters } from './physics';
import { copyWorkoutState, type WorkoutState } from '../workout/run';

/** Was die Rolle vorgegeben bekommt: die Steigung der Strecke oder eine Zielleistung. */
export type PowerMode = 'sim' | 'erg';

/** Gründe, aus denen die Fahrt steht. Sie läuft, solange keiner davon vorliegt. */
export type Hold = 'user' | 'sensor' | 'finish';

export interface RideInput {
  /** Gemessene Leistung in W. null = kein gültiger Wert, zählt als 0. */
  power: number | null;
  /** null = kein gültiger Wert. */
  cadence: number | null;
  heartRate: number | null;
  connected: boolean;
}

export interface RideSummary {
  seconds: number;
  distance: number;
  ascent: number;
  workKj: number;
  averageWatts: number;
  maxWatts: number;
  averageSpeed: number;
  maxSpeed: number;
  /** Nur über die Zeit, in der getreten wurde. */
  averageCadence: number | null;
  maxCadence: number | null;
  averageHeartRate: number | null;
  maxHeartRate: number | null;
  /** Grob empfohlene Trinkmenge, ml. Fehlt ohne Trink-Erinnerungen und in älteren Fahrten. */
  drinkMl?: number;
}

/** Alle Zählerstände, mit denen eine Fahrt nach einem Neustart der App weitergehen kann. */
export interface SessionSnapshot {
  mode: PowerMode;
  targetWatts: number;
  steps: number;
  distance: number;
  ascent: number;
  work: number;
  maxSpeed: number;
  maxWatts: number;
  cadenceSum: number;
  cadenceSteps: number;
  maxCadence: number;
  heartSum: number;
  heartSteps: number;
  maxHeart: number;
  /** Fehlt in Fahrten aus der Zeit vor den Erinnerungen. */
  fuel?: FuelState;
  /** Nur in Trainingsfahrten. */
  workout?: WorkoutState;
  /** Nur in Fahrten mit Tempomachern. */
  pacers?: PacerState;
}

/** Fester Simulationsschritt in s, unabhängig von der Bildrate. */
export const STEP_S = 0.02;
/** Längere Lücken zwischen zwei Bildern gelten als Unterbrechung und werden nicht nachgeholt. */
export const MAX_CATCH_UP_S = 2;
/** Erst nach dieser Zeit ohne Sensor pausiert die Fahrt; kurze Aussetzer lässt sie ausrollen. */
export const SENSOR_GRACE_S = 5;

export const MAX_WATTS = 1500;

/** Zustand einer Fahrt. Kennt weder DOM noch Bluetooth; die Uhr kommt von außen. */
export class RideSession {
  mode: PowerMode = 'sim';
  speed = 0;
  /** Zeit in der Fahrt verdeckter oder eingefrorener Seite, s. Nicht in der Fahrzeit enthalten. */
  skippedSeconds = 0;
  /** Stand der Erinnerungen an Trinken, Elektrolyte und Snack. */
  readonly fuel: FuelState = newFuelState();
  /** Stand des Trainings. null = freie Fahrt. */
  workout: WorkoutState | null = null;
  /** Virtuelle Mitfahrer. null = ohne. */
  pacers: PacerField | null = null;

  private currentWatts = 100;
  private readonly holds = new Set<Hold>();
  private readonly physics: PhysicsParameters;
  /** Antrieb und Haltung hängen wie das Tempo am Augenblick und stehen nicht in der Sicherung. */
  private drive = 0;
  private crouch = 0;
  private last: number | null = null;
  private pending = 0;
  private steps = 0;
  private distance = 0;
  private previousDistance = 0;
  private disconnectedSeconds = 0;
  private input: RideInput = { power: null, cadence: null, heartRate: null, connected: true };

  private ascent = 0;
  private work = 0;
  private maxSpeed = 0;
  private maxWatts = 0;
  private cadenceSum = 0;
  private cadenceSteps = 0;
  private maxCadence = 0;
  private heartSum = 0;
  private heartSteps = 0;
  private maxHeart = 0;

  constructor(
    readonly course: Route,
    private readonly settings: Settings,
    previous: SessionSnapshot | null = null,
  ) {
    this.physics = {
      totalMassKg: settings.riderKg + settings.bikeKg,
      crr: settings.crr,
      cdA: settings.cdA,
      airDensity: settings.airDensity,
      efficiency: settings.efficiency,
    };
    if (previous) this.restore(previous);
  }

  get targetWatts(): number {
    return this.currentWatts;
  }
  set targetWatts(value: number) {
    this.currentWatts = Math.min(MAX_WATTS, Math.max(0, Math.round(value)));
  }

  /** Fahrzeit ohne Pausen, s. */
  get seconds(): number {
    return this.steps * STEP_S;
  }

  /** Bisher geleistete Arbeit, J. */
  get joules(): number {
    return this.work;
  }

  /** Zwischen zwei Simulationsschritten interpoliert, damit das Bild nicht ruckelt. */
  get position(): number {
    return this.previousDistance + ((this.distance - this.previousDistance) * this.pending) / STEP_S;
  }

  /** Wie weit das Bild zwischen den letzten beiden Schritten steht, 0 bis 1. */
  get between(): number {
    return this.pending / STEP_S;
  }

  /** Fahrzeit passend zu position, s. */
  get elapsed(): number {
    return Math.max(0, this.seconds - STEP_S + this.pending);
  }

  get running(): boolean {
    return this.holds.size === 0;
  }

  /** Ziel einer Strecke von Punkt zu Punkt erreicht. Die Fahrt steht dann endgültig. */
  get finished(): boolean {
    return this.holds.has('finish');
  }

  isHeld(reason: Hold): boolean {
    return this.holds.has(reason);
  }

  /** Vor der Fahrt: Tempomacher dazunehmen. */
  addPacers(state: PacerState | null): void {
    this.pacers = state && new PacerField(this.course, this.physics, state, this.distance, this.seconds);
  }

  pause(): void {
    this.holds.add('user');
  }

  resume(): void {
    this.holds.delete('user');
  }

  /** Gemessene Leistung; steht die Fahrt, ist sie 0. */
  get watts(): number {
    const { power } = this.input;
    return this.running && power !== null ? Math.max(0, power) : 0;
  }

  /** Wird getreten? Ohne Messung der Trittfrequenz zählt die Leistung. */
  get pedalling(): boolean {
    const { cadence } = this.input;
    return cadence === null ? this.watts > 0 : cadence > 0;
  }

  /** Haltung beim Rollen: 0 = aufrecht, 1 = ganz geduckt. */
  get tuck(): number {
    return this.crouch;
  }

  /** Seite wird verdeckt: Die Zeit bis zum nächsten advance() zählt nicht. */
  suspend(now: number): void {
    this.countGap(now);
    this.last = now;
    this.suspended = true;
  }
  private suspended = false;

  /** Bei jedem Bild aufrufen. now in ms, monoton. */
  advance(now: number, input: RideInput): void {
    const interrupted = this.suspended;
    this.suspended = false;
    this.input = input;
    const gap = this.countGap(now, interrupted);
    this.last = now;

    if (input.connected) {
      this.disconnectedSeconds = 0;
      this.holds.delete('sensor');
    } else {
      this.disconnectedSeconds += gap;
      if (this.disconnectedSeconds >= SENSOR_GRACE_S) this.holds.add('sensor');
    }
    if (!this.running) return;

    this.pending += gap;
    while (this.pending >= STEP_S && this.running) {
      this.pending -= STEP_S;
      this.step();
    }
  }

  summary(): RideSummary {
    const { seconds } = this;
    return {
      seconds,
      distance: this.distance,
      ascent: this.ascent,
      workKj: this.work / 1000,
      averageWatts: seconds > 0 ? this.work / seconds : 0,
      maxWatts: this.maxWatts,
      averageSpeed: seconds > 0 ? this.distance / seconds : 0,
      maxSpeed: this.maxSpeed,
      averageCadence: this.cadenceSteps > 0 ? this.cadenceSum / this.cadenceSteps : null,
      maxCadence: this.cadenceSteps > 0 ? this.maxCadence : null,
      averageHeartRate: this.heartSteps > 0 ? this.heartSum / this.heartSteps : null,
      maxHeartRate: this.heartSteps > 0 ? this.maxHeart : null,
      ...(drinkOn(this.settings) && this.fuel.totalMl > 0 && { drinkMl: Math.round(this.fuel.totalMl) }),
    };
  }

  snapshot(): SessionSnapshot {
    const { mode, targetWatts, steps, distance, ascent, work, maxSpeed, maxWatts } = this;
    const { cadenceSum, cadenceSteps, maxCadence, heartSum, heartSteps, maxHeart } = this;
    return {
      mode, targetWatts, steps, distance, ascent, work, maxSpeed, maxWatts,
      cadenceSum, cadenceSteps, maxCadence, heartSum, heartSteps, maxHeart,
      fuel: { ...this.fuel },
      ...(this.workout && { workout: copyWorkoutState(this.workout) }),
      ...(this.pacers && { pacers: this.pacers.state() }),
    };
  }

  /** Das Tempo beginnt bei 0: Nach einem Neustart steht der Fahrer. */
  private restore(previous: SessionSnapshot): void {
    this.mode = previous.mode;
    this.targetWatts = previous.targetWatts;
    this.steps = previous.steps;
    this.distance = this.previousDistance = previous.distance;
    this.ascent = previous.ascent;
    this.work = previous.work;
    this.maxSpeed = previous.maxSpeed;
    this.maxWatts = previous.maxWatts;
    this.cadenceSum = previous.cadenceSum;
    this.cadenceSteps = previous.cadenceSteps;
    this.maxCadence = previous.maxCadence;
    this.heartSum = previous.heartSum;
    this.heartSteps = previous.heartSteps;
    this.maxHeart = previous.maxHeart;
    Object.assign(this.fuel, previous.fuel ?? fuelStateAfter(this.seconds, this.work, this.settings));
    if (previous.workout) this.workout = copyWorkoutState(previous.workout);
    if (previous.pacers) this.addPacers(previous.pacers);
    this.stopAtFinish();
  }

  private stopAtFinish(): void {
    const { course } = this;
    if (course.loop || this.distance < course.length) return;
    this.distance = this.previousDistance = course.length;
    this.holds.add('finish');
  }

  /** Zu simulierende Sekunden seit dem letzten Aufruf. */
  private countGap(now: number, interrupted = false): number {
    if (this.last === null) return 0;
    const gap = Math.max(0, (now - this.last) / 1000);
    if (!interrupted && gap <= MAX_CATCH_UP_S) return gap;
    if (this.running) this.skippedSeconds += gap;
    return 0;
  }

  private step(): void {
    const { watts } = this;
    const { cadence, heartRate } = this.input;
    const grade = this.course.gradeAt(this.distance);
    const before = this.speed;
    this.drive = followDrive(this.drive, watts, STEP_S);
    this.crouch = followTuck(this.crouch, watts === 0, before, STEP_S);
    this.speed = stepSpeed(before, this.drive, grade, STEP_S, this.physics, this.crouch, this.pacers?.shelterAt(this.distance, STEP_S));
    const travelled = ((before + this.speed) / 2) * STEP_S;
    this.previousDistance = this.distance;
    this.distance += travelled;
    this.stopAtFinish();
    this.steps++;
    this.pacers?.step(STEP_S, watts > 0, this.distance, this.seconds);

    this.ascent += Math.max(0, grade) * travelled;
    this.work += watts * STEP_S;
    this.maxSpeed = Math.max(this.maxSpeed, this.speed);
    this.maxWatts = Math.max(this.maxWatts, watts);
    if (cadence !== null && cadence > 0) {
      this.cadenceSum += cadence;
      this.cadenceSteps++;
      this.maxCadence = Math.max(this.maxCadence, cadence);
    }
    if (heartRate !== null) {
      this.heartSum += heartRate;
      this.heartSteps++;
      this.maxHeart = Math.max(this.maxHeart, heartRate);
    }
  }
}

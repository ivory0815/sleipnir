import type { Settings } from '../settings';
import type { Route } from './route';
import type { RideSession } from './session';

/**
 * Erinnerungen an Trinken, Elektrolyte und Snack. Alles hier sind grobe Richtwerte aus Fahrzeit und
 * der Leistung, keine medizinische Beratung. Alle Zeiten sind Fahrzeit ohne Pausen.
 */

/** So lange steht ein Hinweis, s. */
export const HINT_S = 10;
/** Kommt eine Trainingsansage dazwischen, gilt ein Hinweis nach dieser Zeit als gelesen, s. */
const READ_S = 5;
/** So lange wartet ein fälliger Hinweis höchstens auf einen ruhigen Moment, s. */
export const MAX_WAIT_S = 180;
/** Abstand zwischen zwei Hinweisen, gleich welcher Art, s. */
export const MIN_HINT_GAP_S = 120;
const MIN_DRINK_GAP_S = 300;
/** Ab dieser Steigung gilt ein Anstieg als steil. */
export const STEEP_GRADE = 0.05;
/** Ab diesem Anteil der FTP ist es gerade zu hart für einen Griff zur Flasche. */
const HARD_NOW = 1.1;

/** Trinkmenge und Kohlenhydrate je Stunde, von lockerer bis harter Fahrt (Anteil der FTP). */
const EASY = 0.55;
const HARD = 0.9;
const DRINK_ML_H = [500, 750] as const;
const CARBS_G_H = [30, 60] as const;
/** Mehr nimmt der Magen kaum auf, auch wenn die eigene Schweißrate höher liegt. */
export const MAX_DRINK_ML_H = 1000;

const FIRST_ELECTROLYTES_S = 60 * 60;
const FIRST_ELECTROLYTES_STRONG_S = 40 * 60;
/** Starkes Schwitzen: eigene Schweißrate in ml/h oder mittlere Anstrengung. */
const STRONG_SWEAT_ML_H = 1000;
const STRONG_EFFORT = 0.85;

const LONG_RIDE_S = 60 * 60;
const FIRST_SNACK_HARD_S = 45 * 60;
/** So viel Arbeit wie in einer Stunde bei diesem Anteil der FTP: Dann ist der erste Snack früher dran. */
const SNACK_WORK_SHARE = 0.75;

/** Glättung der Anstrengung, s. */
const EFFORT_S = 300;

export type FuelSettings = Pick<
  Settings,
  | 'ftpWatts' | 'fuelReminders' | 'drinkReminders' | 'electrolyteReminders' | 'snackReminders'
  | 'bottleMl' | 'sipMl' | 'drinkMinutes' | 'electrolyteMinutes' | 'snackCarbs' | 'sweatMl'
>;

/** Wer ansagt: WorkoutRun im Training. In freien Fahrten gibt es keine Ansagen. */
export interface Announcer {
  /** Laufende Ansage. */
  readonly current: object | null;
  announcesWithin(seconds: number): boolean;
}

/** Gehört zur Fahrt und wird mit ihr gesichert, damit nach dem Neuladen nichts doppelt kommt. */
export interface FuelState {
  /** Geglättete Leistung als Anteil der FTP. */
  effort: number;
  /** Geschätzter Bedarf der ganzen Fahrt, ml. */
  totalMl: number;
  /** Bedarf seit der letzten Erinnerung, ml. */
  pendingMl: number;
  /** Bisher in Hinweisen empfohlen, ml. */
  suggestedMl: number;
  drinkAt: number;
  /** null = noch keine Erinnerung an Elektrolyte. */
  electrolyteAt: number | null;
  /** Kohlenhydrate seit dem letzten Snack, g. null = noch kein Snack. */
  carbs: number | null;
  /** Fahrzeit des letzten Hinweises. */
  hintAt: number;
  /** Seit wann ein Hinweis auf einen ruhigen Moment wartet. */
  dueSince: number | null;
}

export interface FuelHint {
  /** 0 = nicht dabei. */
  drinkMl: number;
  bottleMl: number;
  /** Nach dieser Menge wäre eine Flasche leer. */
  bottleEmpty: boolean;
  electrolytes: boolean;
  /** 0 = nicht dabei. */
  snackCarbs: number;
  /** Fahrt ist noch unter einer Stunde: Der Snack lohnt nur, wenn sie länger wird. */
  early: boolean;
}

function between([easy, hard]: readonly [number, number], effort: number): number {
  return easy + (hard - easy) * Math.min(1, Math.max(0, (effort - EASY) / (HARD - EASY)));
}

/** Trinkmenge in ml/h. Eine eigene Schweißrate ersetzt die Schätzung. */
export function drinkRate(effort: number, sweatMl: number): number {
  return sweatMl > 0 ? Math.min(MAX_DRINK_ML_H, sweatMl) : between(DRINK_ML_H, effort);
}

/** Kohlenhydrate in g/h. */
export const carbRate = (effort: number): number => between(CARBS_G_H, effort);

export const drinkOn = (settings: FuelSettings): boolean => settings.fuelReminders && settings.drinkReminders;

export function newFuelState(): FuelState {
  return { effort: 0, totalMl: 0, pendingMl: 0, suggestedMl: 0, drinkAt: 0, electrolyteAt: null, carbs: null, hintAt: 0, dueSince: null };
}

/** Für Fahrten, die vor den Erinnerungen begonnen haben: Bisheriges gilt als erledigt. */
export function fuelStateAfter(seconds: number, joules: number, settings: FuelSettings): FuelState {
  const effort = seconds > 0 ? joules / seconds / settings.ftpWatts : 0;
  return {
    ...newFuelState(),
    effort,
    totalMl: (drinkRate(effort, settings.sweatMl) * seconds) / 3600,
    drinkAt: seconds,
    electrolyteAt: seconds >= FIRST_ELECTROLYTES_S ? seconds : null,
    carbs: seconds >= LONG_RIDE_S ? 0 : null,
    hintAt: seconds,
  };
}

/** Grob genug für einen Richtwert: auf 25 ml, kleine Mengen auf 10 ml. */
function roughMl(ml: number): number {
  const step = ml >= 100 ? 25 : 10;
  return Math.max(step, Math.round(ml / step) * step);
}

/** Mittlere Steigung des Stücks voraus. Kurze Kuppen gehen darin unter. */
export function averageGrade(course: Route, from: number, length: number): number {
  return (course.heightAt(from + length) - course.heightAt(from)) / length;
}

/** Sammelt den Bedarf und meldet ihn in ruhigen Momenten. Was zugleich fällig ist, kommt in einem Hinweis. */
export class FuelAdvisor {
  private hint: FuelHint | null = null;
  /** So lange war der Hinweis schon zu sehen, s. */
  private shown = 0;
  private lastSeconds: number;
  private lastJoules: number;
  private checkedAt = -Infinity;

  constructor(
    private readonly session: RideSession,
    private readonly settings: FuelSettings,
    private readonly levels: Announcer,
  ) {
    this.lastSeconds = session.seconds;
    this.lastJoules = session.joules;
  }

  /** Was gerade anzuzeigen ist. Eine Trainingsansage hat Vorrang. */
  get current(): FuelHint | null {
    return this.levels.current || !this.settings.fuelReminders ? null : this.hint;
  }

  /** Nach jedem WorkoutRun.update() aufrufen. true = ein neuer Hinweis beginnt, Zeit für den Ton. */
  update(): boolean {
    const { session } = this;
    const { fuel, seconds, joules } = session;
    const passed = seconds - this.lastSeconds;
    const work = joules - this.lastJoules;
    this.lastSeconds = seconds;
    this.lastJoules = joules;
    if (!session.running || passed <= 0) return false;
    this.collect(passed, work / passed);
    this.age(passed);

    const due = this.due();
    if (!due.drink && !due.electrolytes && !due.snack) {
      fuel.dueSince = null;
      return false;
    }
    fuel.dueSince ??= seconds;
    if (this.hint || seconds - fuel.hintAt < MIN_HINT_GAP_S || !this.calm(seconds - fuel.dueSince)) return false;
    this.show(due);
    return true;
  }

  private collect(passed: number, watts: number): void {
    const { session: { fuel }, settings } = this;
    fuel.effort += (watts / settings.ftpWatts - fuel.effort) * (1 - Math.exp(-passed / EFFORT_S));
    const ml = (drinkRate(fuel.effort, settings.sweatMl) * passed) / 3600;
    fuel.totalMl += ml;
    fuel.pendingMl += ml;
    if (fuel.carbs !== null) fuel.carbs += (carbRate(fuel.effort) * passed) / 3600;
  }

  private age(passed: number): void {
    if (!this.hint) return;
    if (!this.levels.current) this.shown += passed;
    if (this.shown >= (this.levels.current ? READ_S : HINT_S)) this.hint = null;
  }

  /** Fällig und eingeschaltet. Ausgeschaltetes gilt als erledigt, sonst käme es beim Einschalten auf einmal. */
  private due(): { drink: boolean; electrolytes: boolean; snack: boolean } {
    const { session: { fuel, seconds, joules }, settings } = this;
    const { ftpWatts, fuelReminders } = settings;
    const sinceDrink = seconds - fuel.drinkAt;
    const drink = sinceDrink >= settings.drinkMinutes * 60 || (fuel.pendingMl >= settings.sipMl && sinceDrink >= MIN_DRINK_GAP_S);
    const strong = settings.sweatMl >= STRONG_SWEAT_ML_H || joules >= STRONG_EFFORT * ftpWatts * seconds;
    const electrolytes = fuel.electrolyteAt === null
      ? seconds >= (strong ? FIRST_ELECTROLYTES_STRONG_S : FIRST_ELECTROLYTES_S)
      : seconds - fuel.electrolyteAt >= settings.electrolyteMinutes * 60;
    const snack = fuel.carbs === null
      ? seconds >= LONG_RIDE_S || (seconds >= FIRST_SNACK_HARD_S && joules >= SNACK_WORK_SHARE * ftpWatts * 3600)
      : fuel.carbs >= settings.snackCarbs;
    const wanted = {
      drink: drink && drinkOn(settings),
      electrolytes: electrolytes && fuelReminders && settings.electrolyteReminders,
      snack: snack && fuelReminders && settings.snackReminders,
    };
    this.settle({ drink: drink && !wanted.drink, electrolytes: electrolytes && !wanted.electrolytes, snack: snack && !wanted.snack });
    return wanted;
  }

  private settle({ drink, electrolytes, snack }: { drink: boolean; electrolytes: boolean; snack: boolean }): void {
    const { fuel, seconds } = this.session;
    if (drink) {
      fuel.pendingMl = 0;
      fuel.drinkAt = seconds;
    }
    if (electrolytes) fuel.electrolyteAt = seconds;
    if (snack) fuel.carbs = 0;
  }

  /** Nie in eine Trainingsansage hinein. Alles andere schiebt nur begrenzt auf. */
  private calm(waited: number): boolean {
    const { session, settings, levels } = this;
    if (levels.current) return false;
    if (waited >= MAX_WAIT_S) return true;
    // Einmal je Sekunde genügt; der Blick voraus soll nicht in jedem Bild rechnen.
    if (session.seconds - this.checkedAt < 1) return false;
    this.checkedAt = session.seconds;
    const { course, position, speed } = session;
    if (session.watts >= HARD_NOW * settings.ftpWatts) return false;
    if (course.gradeAt(position) >= STEEP_GRADE || averageGrade(course, position, Math.max(60, speed * HINT_S)) >= STEEP_GRADE) return false;
    return !levels.announcesWithin(HINT_S + 2);
  }

  private show(due: { drink: boolean; electrolytes: boolean; snack: boolean }): void {
    const { session, settings } = this;
    const { fuel, seconds } = session;
    // Wer ohnehin zur Flasche greift, muss es nicht kurz darauf noch einmal tun.
    const drink = due.drink || (drinkOn(settings) && fuel.pendingMl >= settings.sipMl / 2);
    const drinkMl = drink ? roughMl(fuel.pendingMl) : 0;
    const bottles = Math.floor(fuel.suggestedMl / settings.bottleMl);
    fuel.suggestedMl += drinkMl;
    this.hint = {
      drinkMl,
      bottleMl: settings.bottleMl,
      bottleEmpty: Math.floor(fuel.suggestedMl / settings.bottleMl) > bottles,
      electrolytes: due.electrolytes,
      snackCarbs: due.snack ? settings.snackCarbs : 0,
      early: seconds < LONG_RIDE_S,
    };
    this.settle({ ...due, drink });
    this.shown = 0;
    fuel.hintAt = seconds;
    fuel.dueSince = null;
  }
}

/** Zeilen des Hinweises: was und wie viel. */
export function hintLines({ drinkMl, bottleMl, bottleEmpty, electrolytes, snackCarbs, early }: FuelHint): { name: string; text: string }[] {
  const lines: { name: string; text: string }[] = [];
  if (drinkMl > 0) {
    const part = Math.round(bottleMl / drinkMl);
    const share = part > 1 ? `1/${part} Flasche` : 'eine Flasche';
    lines.push({ name: 'Trinken', text: `etwa ${drinkMl} ml, ${bottleEmpty ? 'Flasche leer?' : share}` });
  }
  if (electrolytes) lines.push({ name: 'Elektrolyte', text: 'z. B. Tablette ins Wasser' });
  if (snackCarbs > 0) lines.push({ name: 'Snack', text: early ? `${snackCarbs} g Kohlenhydrate, falls über 1 h` : `etwa ${snackCarbs} g Kohlenhydrate` });
  return lines;
}

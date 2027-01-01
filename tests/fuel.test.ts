import { fed } from './feed';
import { describe, expect, it } from 'vitest';
import { createBackup, parseBackup } from '../src/export/backup';
import { Course } from '../src/ride/course';
import {
  carbRate, drinkRate, FuelAdvisor, HINT_S, hintLines, MAX_WAIT_S, MIN_HINT_GAP_S, STEEP_GRADE, type FuelHint,
} from '../src/ride/fuel';
import type { Route } from '../src/ride/route';
import { RideSession, type SessionSnapshot } from '../src/ride/session';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../src/settings';
import { createRecordedRide } from './recordedRide';

/** Gleichmäßige Steigung ohne Ende; grade darf vom Ort abhängen. */
function road(grade: (at: number) => number = () => 0): Route {
  const base = new Course();
  return Object.assign(Object.create(base) as Route, {
    gradeAt: grade,
    heightAt: (at: number) => {
      let height = 0;
      for (let step = 0; step < at; step += 10) height += grade(step) * Math.min(10, at - step);
      return height;
    },
  });
}

interface Entry { seconds: number; hint: FuelHint }

/** Watt-Modus, damit die Anstrengung feststeht. share = Anteil der FTP. */
function start(share: number, options: Partial<Settings> = {}, previous: SessionSnapshot | null = null, course: Route = road()) {
  const settings: Settings = { ...DEFAULT_SETTINGS, ...options };
  const session = new RideSession(course, settings, previous);
  session.mode = 'erg';
  session.targetWatts = share * settings.ftpWatts;
  const levels = { current: null as object | null, announcesWithin: (_seconds: number) => false };
  const fuel = new FuelAdvisor(session, settings, levels);
  const log: Entry[] = [];
  let now = 0;
  const input = { cadence: 80, heartRate: null, connected: true };
  session.advance(now, fed(session, input));
  const run = (minutes: number, each: () => void = () => {}): void => {
    for (const end = now + minutes * 60_000; now < end; ) {
      now += 250;
      session.advance(now, fed(session, input));
      if (fuel.update()) log.push({ seconds: session.seconds, hint: fuel.current! });
      each();
    }
  };
  return { session, settings, levels, fuel, log, run };
}
const minutes = (log: Entry[]): number[] => log.map(({ seconds }) => Math.round(seconds / 60));
const total = (log: Entry[]): number => log.reduce((sum, { hint }) => sum + hint.drinkMl, 0);
const copy = (session: RideSession): SessionSnapshot => JSON.parse(JSON.stringify(session.snapshot())) as SessionSnapshot;

describe('Richtwerte', () => {
  it('bleiben zwischen 500 und 750 ml sowie 30 und 60 g je Stunde', () => {
    expect([0, 0.55, 0.9, 1.4].map((effort) => drinkRate(effort, 0))).toEqual([500, 500, 750, 750]);
    expect([0, 0.55, 0.9, 1.4].map(carbRate)).toEqual([30, 30, 60, 60]);
  });

  it('eine eigene Schweißrate ersetzt die Schätzung, aber nie über 1000 ml je Stunde', () => {
    expect(drinkRate(0.5, 850)).toBe(850);
    expect(drinkRate(0.5, 2500)).toBe(1000);
  });
});

describe('Erinnerungen', () => {
  it('locker: Trinken alle 15 min, nach einer Stunde Elektrolyte und Snack in einem Hinweis', () => {
    const { log, run } = start(0.5);
    run(61);
    expect(minutes(log)).toEqual([15, 30, 45, 60]);
    expect(log.slice(0, 3).every(({ hint }) => hint.drinkMl === 125 && !hint.electrolytes && hint.snackCarbs === 0)).toBe(true);
    expect(log[3]!.hint).toMatchObject({ drinkMl: 125, electrolytes: true, snackCarbs: 25, early: false });
  });

  it('hart: Trinken etwa alle 10 min, Elektrolyte und Snack früher als nach einer Stunde', () => {
    const { log, run } = start(1);
    run(60);
    const gaps = log.map(({ seconds }, index) => seconds - (log[index - 1]?.seconds ?? 0)).slice(1);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(MIN_HINT_GAP_S);
    const electrolytes = log.find(({ hint }) => hint.electrolytes)!;
    const snack = log.find(({ hint }) => hint.snackCarbs > 0)!;
    expect(electrolytes.seconds / 60).toBeCloseTo(40, 0);
    expect(snack.seconds / 60).toBeGreaterThanOrEqual(45);
    expect(snack.seconds / 60).toBeLessThan(50);
    expect(snack.hint.early).toBe(true);
  });

  it('empfehlen über drei Stunden zusammen, was die Zusammenfassung nennt, und 30 bis 60 g je Stunde', () => {
    for (const share of [0.5, 0.75, 1]) {
      const { log, run, session } = start(share);
      run(180);
      const { drinkMl } = session.summary();
      expect(drinkMl! / 3).toBeGreaterThanOrEqual(499);
      expect(drinkMl! / 3).toBeLessThanOrEqual(751);
      expect(Math.abs(total(log) - drinkMl!)).toBeLessThan(200);
      const carbs = log.reduce((sum, { hint }) => sum + hint.snackCarbs, 0);
      expect(carbs / 3).toBeGreaterThan(20);
      expect(carbs / 3).toBeLessThanOrEqual(60);
    }
  });

  it('folgen Menge, Abstand und Schweißrate aus den Einstellungen', () => {
    const often = start(0.5, { drinkMinutes: 6 });
    often.run(30);
    expect(minutes(often.log)).toEqual([6, 12, 18, 24, 30]);
    expect(often.log[0]!.hint.drinkMl).toBe(50);
    const sweaty = start(0.5, { sweatMl: 1200, sipMl: 200, drinkMinutes: 30 });
    sweaty.run(41);
    expect(sweaty.log[0]!.seconds / 60).toBeCloseTo(12, 0);
    expect(sweaty.log.some(({ hint }) => hint.electrolytes)).toBe(true);
  });

  it('melden eine leere Flasche nach ihrer Größe', () => {
    const { log, run } = start(0.5, { bottleMl: 250, snackReminders: false, electrolyteReminders: false });
    run(61);
    expect(log.map(({ hint }) => hint.bottleEmpty)).toEqual([false, true, false, true]);
  });

  it('lassen sich einzeln und zusammen abschalten', () => {
    const only = (options: Partial<Settings>): FuelHint[] => {
      const ride = start(0.5, options);
      ride.run(130);
      return ride.log.map(({ hint }) => hint);
    };
    const off = { drinkReminders: false, electrolyteReminders: false, snackReminders: false };
    expect(only({ fuelReminders: false })).toEqual([]);
    expect(only(off)).toEqual([]);
    expect(only({ ...off, drinkReminders: true }).every((hint) => hint.drinkMl > 0 && !hint.electrolytes && !hint.snackCarbs)).toBe(true);
    const electrolytes = only({ ...off, electrolyteReminders: true });
    expect(electrolytes).toHaveLength(2);
    expect(electrolytes.every((hint) => hint.electrolytes && hint.drinkMl === 0)).toBe(true);
    expect(only({ ...off, snackReminders: true }).map((hint) => [hint.snackCarbs, hint.drinkMl])).toEqual([[25, 0], [25, 0]]);
  });

  it('holen beim Einschalten mitten in der Fahrt nichts nach', () => {
    const { log, run, settings, session } = start(0.5, { fuelReminders: false });
    run(100);
    expect(session.summary().drinkMl).toBeUndefined();
    settings.fuelReminders = true;
    run(2);
    expect(log).toEqual([]);
    run(15);
    expect(log[0]!.hint.drinkMl).toBeLessThanOrEqual(150);
  });
});

describe('Ruhiger Moment', () => {
  it('wartet das Ende eines steilen Anstiegs ab', () => {
    const top = { at: Infinity };
    const { log, run, session } = start(0.5, {}, null, road((at) => (at < top.at ? 0.08 : 0)));
    run(16);
    expect(log).toEqual([]);
    top.at = session.position;
    run(0.1);
    expect(log).toHaveLength(1);
  });

  it('wartet aber höchstens drei Minuten', () => {
    const { log, run } = start(0.5, {}, null, road(() => STEEP_GRADE + 0.03));
    run(20);
    expect(log).toHaveLength(1);
    expect(log[0]!.seconds).toBeGreaterThan(900 + MAX_WAIT_S - 2);
    expect(log[0]!.seconds).toBeLessThan(900 + MAX_WAIT_S + 2);
  });

  it('gibt den Platz für eine Ansage frei und zeigt den Rest danach', () => {
    const { session, settings } = start(0.5);
    const levels = { current: null as object | null, announcesWithin: () => false };
    const fuel = new FuelAdvisor(session, settings, levels);
    let now = 0;
    const pass = (seconds: number): boolean => {
      let begun = false;
      for (const end = now + seconds * 1000; now < end; ) {
        now += 250;
        session.advance(now, fed(session, { cadence: 80, heartRate: null, connected: true }));
        begun = fuel.update() || begun;
      }
      return begun;
    };
    while (!pass(0.25));
    pass(2);
    const { current } = fuel;
    levels.current = { phase: 'soon', watts: 220, seconds: 10 };
    expect(fuel.current).toBeNull();
    pass(14);
    levels.current = null;
    expect(fuel.current).toBe(current);
    pass(HINT_S - 1.5);
    expect(fuel.current).toBeNull();
  });

  it('verschwindet von selbst', () => {
    const { fuel, run, log } = start(0.5);
    run(15.1);
    expect(log).toHaveLength(1);
    run((HINT_S + 1) / 60);
    expect(fuel.current).toBeNull();
  });
});

describe('Pause und Wiederherstellung', () => {
  it('zählt Pausen nicht mit', () => {
    const { session, run, log } = start(0.5);
    run(14);
    session.pause();
    const before = copy(session);
    run(60);
    expect(copy(session)).toEqual(before);
    expect(log).toEqual([]);
    session.resume();
    run(1.1);
    expect(log).toHaveLength(1);
  });

  it('wiederholt nach dem Neuladen nichts und lässt nichts aus', () => {
    const whole = start(0.8);
    whole.run(120);
    const log: Entry[] = [];
    let previous: SessionSnapshot | null = null;
    for (let part = 0; part < 24; part++) {
      const ride = start(0.8, {}, previous);
      ride.run(5);
      log.push(...ride.log);
      previous = copy(ride.session);
    }
    expect(log.length).toBe(whole.log.length);
    log.forEach(({ seconds, hint }, index) => {
      expect(Math.abs(seconds - whole.log[index]!.seconds)).toBeLessThan(30);
      expect(hint.electrolytes).toBe(whole.log[index]!.hint.electrolytes);
      expect(hint.snackCarbs).toBe(whole.log[index]!.hint.snackCarbs);
    });
  });

  it('kommt direkt nach einem Hinweis neu geladen nicht noch einmal', () => {
    const first = start(0.5);
    while (first.log.length === 0) first.run(0.25 / 60);
    const again = start(0.5, {}, copy(first.session));
    again.run(14);
    expect(again.log).toEqual([]);
  });

  it('verlängert den Aufschub durch Neuladen nicht', () => {
    const steep = road(() => 0.08);
    const first = start(0.5, {}, null, steep);
    first.run(16.5);
    const again = start(0.5, {}, copy(first.session), steep);
    again.run(2);
    expect(again.log).toHaveLength(1);
    expect(again.log[0]!.seconds).toBeLessThan(900 + MAX_WAIT_S + 2);
  });

  it('nimmt Fahrten von vor den Erinnerungen ohne Nachholen auf', () => {
    const first = start(0.5);
    first.run(90);
    const { fuel: _, ...old } = copy(first.session);
    const again = start(0.5, {}, old);
    expect(again.session.summary().drinkMl).toBeGreaterThan(700);
    again.run(14);
    expect(again.log).toEqual([]);
    again.run(2);
    expect(again.log).toHaveLength(1);
  });
});

describe('Text, Einstellungen, Backup', () => {
  const hint: FuelHint = { drinkMl: 125, bottleMl: 750, bottleEmpty: false, electrolytes: true, snackCarbs: 25, early: false };

  it('nennt Menge und Anteil der Flasche', () => {
    expect(hintLines(hint)).toEqual([
      { name: 'Trinken', text: 'etwa 125 ml, 1/6 Flasche' },
      { name: 'Elektrolyte', text: 'z. B. Tablette ins Wasser' },
      { name: 'Snack', text: 'etwa 25 g Kohlenhydrate' },
    ]);
    expect(hintLines({ ...hint, bottleEmpty: true, electrolytes: false, early: true }).map(({ text }) => text)).toEqual([
      'etwa 125 ml, Flasche leer?', '25 g Kohlenhydrate, falls über 1 h',
    ]);
  });

  it('prüft gespeicherte Werte einzeln', () => {
    const good = { fuelReminders: false, snackReminders: false, bottleMl: 500, sipMl: 100, drinkMinutes: 10, electrolyteMinutes: 60, snackCarbs: 40, sweatMl: 900 };
    expect(parseSettings(JSON.stringify(good))).toMatchObject(good);
    const bad = { fuelReminders: 'ja', drinkReminders: 1, bottleMl: 0, sipMl: 0, drinkMinutes: 0, electrolyteMinutes: -5, snackCarbs: null, sweatMl: 50 };
    expect(parseSettings(JSON.stringify(bad))).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings(JSON.stringify({ sweatMl: 0 })).sweatMl).toBe(0);
  });

  it('die Trinkmenge steht auch im Backup, alte Fahrten bleiben ohne', () => {
    const ride = createRecordedRide({ save: async () => {} });
    ride.run(5);
    const record = ride.recorder.finish();
    expect(record.summary.drinkMl).toBeUndefined();
    const withDrink = { ...record, summary: { ...record.summary, drinkMl: 640 } };
    expect(parseBackup(createBackup([withDrink], DEFAULT_SETTINGS, 5)).rides).toEqual([withDrink]);
    expect(parseBackup(createBackup([record], DEFAULT_SETTINGS, 5)).rides).toEqual([record]);
  });
});

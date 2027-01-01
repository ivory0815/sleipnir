import { fed } from './feed';
import { describe, expect, it } from 'vitest';
import { Course } from '../src/ride/course';
import { resistance, stepSpeed, type PhysicsParameters } from '../src/ride/physics';
import { MAX_CATCH_UP_S, RideSession, SENSOR_GRACE_S, STEP_S, type RideInput } from '../src/ride/session';
import { BLOCK } from '../src/real/types';
import { ErfundeneWelt } from '../src/erfunden/welt';
import { zoneOf } from '../src/ride/zones';
import { DEFAULT_SETTINGS, parseNumber, parseSettings } from '../src/settings';
import { gradeColor, steepestAhead } from '../src/ui/aheadView';

const course = new Course();

const physics: PhysicsParameters = { totalMassKg: 85, crr: 0.005, cdA: 0.35, airDensity: 1.2, efficiency: 0.97 };

function simulate(start: number, watts: number, grade: number, seconds: number, step = STEP_S): number {
  let speed = start;
  for (let index = 0; index < Math.round(seconds / step); index++) speed = stepSpeed(speed, watts, grade, step, physics);
  return speed;
}

describe('Physik', () => {
  it.each([[100, 0], [200, 0], [200, 0.06], [350, 0.03]])('%i W bei Steigung %f: Kräfte im Gleichgewicht', (watts, grade) => {
    const speed = simulate(0, watts, grade, 900);
    expect(speed * resistance(speed, grade, physics)).toBeCloseTo(watts * physics.efficiency, 1);
  });

  it('ergibt plausible Tempi', () => {
    expect(simulate(0, 200, 0, 900) * 3.6).toBeGreaterThan(30);
    expect(simulate(0, 200, 0, 900) * 3.6).toBeLessThan(34);
    expect(simulate(0, 200, 0.06, 900) * 3.6).toBeCloseTo(12.3, 0);
  });

  it('rollt ohne Leistung aus und bleibt stehen, nie rückwärts', () => {
    const later = simulate(9, 0, 0, 20);
    expect(later).toBeGreaterThan(5);
    expect(later).toBeLessThan(9);
    expect(simulate(9, 0, 0, 600)).toBe(0);
    expect(simulate(3, 0, 0.08, 60)).toBe(0);
  });

  it('rollt bergab von selbst an und erreicht eine Endgeschwindigkeit', () => {
    const speed = simulate(0, 0, -0.05, 600);
    expect(resistance(speed, -0.05, physics)).toBeCloseTo(0, 2);
    expect(speed * 3.6).toBeGreaterThan(40);
    expect(speed * 3.6).toBeLessThan(65);
  });

  it('bleibt auch bei groben Schritten endlich und nicht negativ', () => {
    for (const step of [0.001, 0.02, 0.5, 5]) {
      for (const watts of [0, 5, 1500]) {
        for (const grade of [-0.1, 0, 0.1]) {
          let speed = 0;
          for (let index = 0; index < 500; index++) {
            speed = stepSpeed(speed, watts, grade, step, physics);
            expect(speed).toBeGreaterThanOrEqual(0);
            expect(speed).toBeLessThan(60);
          }
        }
      }
    }
  });

  it('beschleunigt mit mehr Masse langsamer', () => {
    const heavy = { ...physics, totalMassKg: 140 };
    expect(stepSpeed(3, 200, 0, 1, heavy)).toBeLessThan(stepSpeed(3, 200, 0, 1, physics));
  });
});

describe('Strecke', () => {
  it('schließt sich in Lage, Höhe, Steigung und Richtung', () => {
    const start = course.at(0);
    const end = course.at(course.length - 0.001);
    for (const key of ['x', 'z', 'height', 'dirX', 'dirZ'] as const) expect(end[key]).toBeCloseTo(start[key], 2);
    expect(course.gradeAt(course.length - 0.001)).toBeCloseTo(course.gradeAt(0), 4);
    expect(course.at(course.length * 3 + 100)).toEqual(course.at(100));
  });

  it('hat Flachstück, Anstieg und Abfahrt mit fahrbaren Steigungen', () => {
    const grades = Array.from({ length: 1040 }, (_, index) => course.gradeAt(index * 5));
    expect(Math.max(...grades)).toBeGreaterThan(0.055);
    expect(Math.max(...grades)).toBeLessThan(0.08);
    expect(Math.min(...grades)).toBeLessThan(-0.045);
    expect(Math.min(...grades)).toBeGreaterThan(-0.08);
    expect(grades.filter((grade) => Math.abs(grade) < 0.01).length).toBeGreaterThan(200);
    for (let index = 1; index < grades.length; index++) expect(Math.abs(grades[index]! - grades[index - 1]!)).toBeLessThan(0.006);
  });

  it('Steigung ist die Ableitung der Höhe, Distanz entspricht dem Weg', () => {
    for (let at = 3; at < course.length; at += 37) {
      expect(course.gradeAt(at)).toBeCloseTo((course.heightAt(at + 0.01) - course.heightAt(at - 0.01)) / 0.02, 4);
      const a = course.at(at);
      const b = course.at(at + 1);
      expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeCloseTo(1, 2);
      expect(b.x - a.x).toBeCloseTo(a.dirX, 1);
      expect(b.z - a.z).toBeCloseTo(a.dirZ, 1);
    }
  });

  it('liegt mit Abstand zum Rand auf dem Gelände', () => {
    // Dass der Boden nirgends in die Fahrbahn ragt, prüft scene.test.ts an den fertigen Blöcken.
    const known = new Set(new ErfundeneWelt(course).head.blocks.map(String));
    for (let at = 0; at < course.length; at += 7) {
      const { x, z } = course.at(at);
      for (const dx of [-600, 0, 600]) for (const dz of [-600, 0, 600]) expect(known.has(String([Math.floor((x + dx) / BLOCK), Math.floor((z + dz) / BLOCK)]))).toBe(true);
    }
  });
});

const riding: Omit<RideInput, 'power'> = { cadence: 80, heartRate: 130, connected: true };

function createRide(): { ride: RideSession; run(seconds: number, input?: Omit<RideInput, 'power'>, frameMs?: number): void; clock: { now: number } } {
  const ride = new RideSession(course, DEFAULT_SETTINGS);
  const clock = { now: 1000 };
  ride.advance(clock.now, fed(ride, riding));
  return {
    ride,
    clock,
    run(seconds, input = riding, frameMs = 1000 / 60) {
      const end = clock.now + seconds * 1000;
      while (clock.now < end - 1e-6) {
        clock.now = Math.min(end, clock.now + frameMs);
        ride.advance(clock.now, fed(ride, input));
      }
    },
  };
}

describe('Fahrt', () => {
  it('zählt Zeit und Distanz', () => {
    const { ride, run } = createRide();
    run(60);
    const summary = ride.summary();
    expect(summary.seconds).toBeCloseTo(60, 1);
    expect(summary.distance).toBeGreaterThan(200);
    expect(summary.averageSpeed).toBeCloseTo(summary.distance / summary.seconds);
    expect(summary.averageCadence).toBeCloseTo(80);
    expect(summary.averageHeartRate).toBeCloseTo(130);
    expect(summary.workKj * 1000).toBeCloseTo(summary.averageWatts * summary.seconds);
  });

  it('kommt bei jeder Bildrate zum selben Ergebnis', () => {
    const distances = [1000 / 120, 1000 / 60, 1000 / 24, 700].map((frameMs) => {
      const { ride, run } = createRide();
      run(120, riding, frameMs);
      return ride.summary().distance;
    });
    for (const distance of distances) expect(Math.abs(distance - distances[0]!)).toBeLessThan(0.5);
  });

  it('steht in der Pause still und zählt danach ohne Sprung weiter', () => {
    const { ride, run } = createRide();
    run(30);
    const before = ride.summary();
    ride.pause();
    expect(ride.watts).toBe(0);
    run(300);
    expect(ride.summary()).toEqual(before);
    ride.resume();
    run(1);
    expect(ride.summary().seconds).toBeCloseTo(before.seconds + 1, 1);
    expect(ride.summary().distance - before.distance).toBeLessThan(15);
  });

  it('rechnet verdeckte Zeit nicht nach', () => {
    const { ride, run, clock } = createRide();
    run(30);
    const before = ride.summary();
    ride.suspend(clock.now);
    clock.now += 600_000;
    ride.advance(clock.now, fed(ride, riding));
    expect(ride.summary()).toEqual(before);
    expect(ride.skippedSeconds).toBeCloseTo(600);
    run(10);
    expect(ride.summary().seconds).toBeCloseTo(before.seconds + 10, 1);
  });

  it('verwirft auch lange Lücken ohne Ereignis, holt kurze Ruckler aber nach', () => {
    const { ride, clock } = createRide();
    clock.now += MAX_CATCH_UP_S * 1000;
    ride.advance(clock.now, fed(ride, riding));
    expect(ride.seconds).toBeCloseTo(MAX_CATCH_UP_S, 1);
    clock.now += 30_000;
    ride.advance(clock.now, fed(ride, riding));
    expect(ride.seconds).toBeCloseTo(MAX_CATCH_UP_S, 1);
    expect(ride.skippedSeconds).toBeCloseTo(30);
  });

  it('rollt bei Sensorabbruch aus, pausiert dann und fährt nach dem Neuverbinden weiter', () => {
    const { ride, run } = createRide();
    run(60);
    const before = ride.summary();
    const { speed } = ride;
    const lost: Omit<RideInput, 'power'> = { cadence: null, heartRate: null, connected: false };
    run(SENSOR_GRACE_S - 1, lost);
    expect(ride.running).toBe(true);
    expect(ride.watts).toBe(0);
    expect(ride.speed).toBeLessThan(speed);
    run(120, lost);
    expect(ride.isHeld('sensor')).toBe(true);
    expect(ride.summary().seconds).toBeCloseTo(before.seconds + SENSOR_GRACE_S, 1);
    expect(ride.summary().distance).toBeGreaterThan(before.distance);
    run(10);
    expect(ride.running).toBe(true);
    expect(ride.summary().seconds).toBeCloseTo(before.seconds + SENSOR_GRACE_S + 10, 1);
  });

  it('bleibt nach dem Neuverbinden pausiert, wenn der Fahrer pausiert hat', () => {
    const { ride, run } = createRide();
    ride.pause();
    run(20, { cadence: null, heartRate: null, connected: false });
    run(1);
    expect(ride.running).toBe(false);
    ride.resume();
    expect(ride.running).toBe(true);
  });

  it('misst, was die Rolle meldet; ohne Treten nichts', () => {
    const { ride, run } = createRide();
    ride.mode = 'erg';
    ride.targetWatts = 180;
    run(1);
    expect(ride.watts).toBe(180);
    run(1, { ...riding, cadence: 0 });
    expect(ride.watts).toBe(0);
    run(1, { ...riding, cadence: null });
    expect(ride.watts).toBe(0);
  });

  it('begrenzt die Zielleistung', () => {
    const { ride } = createRide();
    ride.targetWatts = -25;
    expect(ride.targetWatts).toBe(0);
  });

  it('kommt ohne Puls und ohne Treten aus', () => {
    const { ride, run } = createRide();
    ride.speed = 0;
    run(10, { cadence: null, heartRate: null, connected: true });
    expect(ride.running).toBe(true);
    const fresh = new RideSession(course, DEFAULT_SETTINGS).summary();
    expect(fresh).toMatchObject({ averageHeartRate: null, averageCadence: null, averageWatts: 0, averageSpeed: 0 });
  });

  it('bewegt die Bildposition stetig und nie rückwärts', () => {
    const { ride, run } = createRide();
    let last = ride.position;
    for (let frame = 0; frame < 2000; frame++) {
      run(1 / 60);
      expect(ride.position).toBeGreaterThanOrEqual(last);
      last = ride.position;
    }
    expect(ride.summary().distance - last).toBeLessThan(ride.speed * STEP_S + 1e-9);
  });

  it('eine ganze Runde sammelt die Höhenmeter der Strecke', () => {
    const { ride, run } = createRide();
    ride.mode = 'erg';
    ride.targetWatts = 250;
    while (ride.summary().distance < course.length) run(1);
    expect(ride.summary().ascent).toBeCloseTo(course.ascent, 0);
  });
});

describe('Einstellungen', () => {
  it('liefert die Vorgaben bei leerem oder kaputtem Speicher', () => {
    for (const text of [null, '', 'kaputt', 'null', '[]', '5']) expect(parseSettings(text)).toEqual(DEFAULT_SETTINGS);
  });

  it('übernimmt gültige Werte und verwirft unsinnige einzeln', () => {
    const settings = parseSettings(JSON.stringify({ riderKg: 80, bikeKg: -3, crr: 'x', ftpWatts: 1e9, quality: 'ultra' }));
    expect(settings).toEqual({ ...DEFAULT_SETTINGS, riderKg: 80 });
    expect(parseSettings(JSON.stringify({ quality: 'hoch' })).quality).toBe('hoch');
    expect(parseSettings(JSON.stringify({ showFps: true, autoResolution: 'nein' }))).toEqual({ ...DEFAULT_SETTINGS, showFps: true });
  });

  it('versteht Komma und Punkt', () => {
    expect(parseNumber(' 0,005 ')).toBe(0.005);
    expect(parseNumber('96.5')).toBe(96.5);
    for (const text of ['', 'abc', '1,2,3', '-5']) expect(parseNumber(text)).toBeNull();
  });
});

describe('Leistungsbereiche', () => {
  it('richten sich nach der FTP', () => {
    const numbers = [0, 109, 110, 150, 180, 210, 240, 300, 900].map((watts) => zoneOf(watts, 200).number);
    expect(numbers).toEqual([1, 1, 2, 3, 4, 5, 6, 7, 7]);
  });
});

describe('Steigung voraus', () => {
  it('kündigt den Anstieg vor dem Bergwald an und färbt ihn wärmer', () => {
    const course = new Course();
    expect(steepestAhead(course, 1000)).toBeGreaterThan(0.05);
    expect(steepestAhead(course, 2750)).toBeLessThan(0.005);
    expect(new Set([-0.05, 0, 0.02, 0.04, 0.07].map(gradeColor)).size).toBe(5);
  });

  it('geht über das Rundenende hinweg', () => {
    const course = new Course();
    expect(steepestAhead(course, course.length - 100)).toBeCloseTo(steepestAhead(course, 2 * course.length - 100), 6);
  });
});

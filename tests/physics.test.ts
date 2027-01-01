import { fed } from './feed';
import { describe, expect, it } from 'vitest';
import { followDrive, followTuck, resistance, stepSpeed, tuckAt, type PhysicsParameters } from '../src/ride/physics';
import type { Route } from '../src/ride/route';
import { BUILT_IN, FJELL } from '../src/ride/routes';
import { RideSession, STEP_S, type RideInput } from '../src/ride/session';
import { DEFAULT_SETTINGS } from '../src/settings';

const physics: PhysicsParameters = { totalMassKg: 85, crr: 0.005, cdA: 0.35, airDensity: 1.2, efficiency: 0.97 };

/** Endlose Straße mit gleicher Steigung. */
const slope = (grade: number): Route => ({
  id: 'rampe', name: 'Rampe', length: 1e9, ascent: 0, minHeight: 0, maxHeight: 0, loop: true,
  wrap: (distance) => distance, heightAt: (distance) => distance * grade, gradeAt: () => grade,
  at: () => ({ x: 0, z: 0, height: 0, dirX: 1, dirZ: 0 }), plan: () => ({ x: 0, z: 0, dirX: 1, dirZ: 0 }),
});

const PEDAL: Omit<RideInput, 'power'> = { cadence: 80, heartRate: null, connected: true };
const ROLL: Omit<RideInput, 'power'> = { cadence: 0, heartRate: null, connected: true };

function start(route: Route, watts: number, kmh = 0) {
  const ride = new RideSession(route, DEFAULT_SETTINGS);
  ride.mode = 'erg';
  ride.targetWatts = watts;
  let steps = 0;
  ride.advance(0, fed(ride, ROLL));
  ride.speed = kmh / 3.6;
  const run = (seconds: number, input: Omit<RideInput, 'power'>, each: () => void = () => {}): void => {
    for (let step = 0; step < Math.round(seconds / STEP_S); step++) {
      // Eine Spur später, damit trotz Rundung genau ein Schritt auf jeden Aufruf fällt.
      ride.advance(++steps * STEP_S * 1000 + 0.001, fed(ride, input));
      each();
    }
  };
  return { ride, run, kmh: () => ride.speed * 3.6 };
}

/** Größter Beschleunigungssprung zwischen zwei Schritten, m/s². */
function jerkOf(ride: RideSession) {
  let [speed, pull, most] = [ride.speed, 0, 0];
  return {
    note(): void {
      const next = (ride.speed - speed) / STEP_S;
      most = Math.max(most, Math.abs(next - pull));
      [speed, pull] = [ride.speed, next];
    },
    get most() {
      return most;
    },
  };
}

describe('Trägheit und Anfahren', () => {
  it('die Laufräder machen das Beschleunigen um etwa 2 % zäher, das Gleichgewicht bleibt', () => {
    const gain = stepSpeed(5, 0, -0.05, 0.02, physics) - 5;
    const without = (-resistance(5, -0.05, physics) * 0.02) / physics.totalMassKg;
    expect(gain / without).toBeCloseTo(85 / 87.2, 6);
  });

  it('fährt ohne Satz an, kommt aber zügig in Gang', () => {
    for (const watts of [100, 200, 400]) {
      const { ride, run, kmh } = start(slope(0), watts);
      let [before, most] = [0, 0];
      run(5, PEDAL, () => {
        most = Math.max(most, (ride.speed - before) / STEP_S);
        before = ride.speed;
      });
      // Vorher 6,7 bis 13,5 m/s² im ersten Schritt
      expect(most).toBeLessThan(2.5);
      expect(kmh()).toBeGreaterThan(8);
    }
  });

  it('kommt auch mit wenig Leistung jede Rampe hoch', () => {
    const { ride, run } = start(slope(0.15), 63);
    run(60, PEDAL);
    expect(ride.speed).toBeGreaterThan(0.3);
  });

  it('rollt aus 30 km/h auf ebener Straße 290 bis 340 m weit', () => {
    const { ride, run } = start(slope(0), 0, 30);
    run(200, ROLL);
    expect(ride.speed).toBe(0);
    expect(ride.summary().distance).toBeGreaterThan(290);
    expect(ride.summary().distance).toBeLessThan(340);
  });
});

describe('Kurze Leistungslücken', () => {
  it('der Antrieb folgt weich, verliert keine Energie und endet bei genau 0', () => {
    let [drive, given, arrived] = [0, 0, 0];
    for (let step = 0; step < 1000; step++) {
      const watts = step < 500 ? 200 : 0;
      drive = followDrive(drive, watts, STEP_S);
      given += watts * STEP_S;
      arrived += drive * STEP_S;
    }
    expect(drive).toBe(0);
    expect(arrived / given).toBeGreaterThan(0.99);
    expect(arrived / given).toBeLessThan(1.01);
  });

  it('eine Sekunde ohne Leistung ruckt nicht und kostet kaum Tempo', () => {
    const { ride, run, kmh } = start(slope(0), 200, 32);
    run(120, PEDAL);
    const before = kmh();
    const jerk = jerkOf(ride);
    run(1, ROLL, jerk.note);
    run(3, PEDAL, jerk.note);
    // Vorher 0,21 m/s² auf einen Schlag
    expect(jerk.most).toBeLessThan(0.02);
    expect(before - kmh()).toBeLessThan(1);
  });

  it('gezählt und aufgezeichnet werden die Watt selbst, nicht der geglättete Antrieb', () => {
    const { ride, run } = start(slope(0), 200);
    run(10, PEDAL);
    expect(ride.watts).toBe(200);
    run(2, ROLL);
    expect(ride.watts).toBe(0);
    run(10, PEDAL);
    expect(ride.joules).toBeCloseTo(200 * 20, 6);
    expect(ride.summary().maxWatts).toBe(200);
  });
});

describe('Abfahrt', () => {
  it('duckt sich nur beim Rollen und nur bei Tempo, weich in beide Richtungen', () => {
    expect([0, 30, 50, 90].map((kmh) => tuckAt(kmh / 3.6))).toEqual([0, 0, 1, 1]);
    let tuck = 0;
    for (const coasting of [true, false]) {
      for (let step = 0; step < 500; step++) {
        const next = followTuck(tuck, coasting, 15, STEP_S);
        expect(Math.abs(next - tuck)).toBeLessThan(0.02);
        tuck = next;
      }
      expect(tuck).toBeCloseTo(coasting ? 1 : 0, 2);
    }
    const { ride, run } = start(slope(-0.06), 150, 55);
    run(20, PEDAL);
    expect(ride.tuck).toBe(0);
    run(20, ROLL);
    expect(ride.tuck).toBeGreaterThan(0.95);
  });

  it('rollt bei 6 % auf etwa 59 km/h, aufrecht wären es 53', () => {
    const { ride, run, kmh } = start(slope(-0.06), 0);
    run(300, ROLL);
    expect(kmh()).toBeGreaterThan(57);
    expect(kmh()).toBeLessThan(62);
    expect(resistance(ride.speed, -0.06, physics, 1)).toBeCloseTo(0, 1);
    expect(resistance(53.2 / 3.6, -0.06, physics)).toBeCloseTo(0, 0);
  });

  it('bleibt auch auf der steilsten erlaubten Abfahrt unter 90 km/h, auch schwer und mit Tritt', () => {
    for (const [watts, input] of [[0, ROLL], [400, PEDAL]] as const) {
      const { run, kmh } = start(slope(-0.15), watts);
      run(300, input);
      expect(kmh()).toBeGreaterThan(75);
      expect(kmh()).toBeLessThan(90);
    }
    const heavy = { ...physics, totalMassKg: 300 };
    expect(resistance(90 / 3.6, -0.15, heavy, 1)).toBeGreaterThan(0);
  });

  it('unter 70 km/h bremst niemand', () => {
    const air = (kmh: number) => 0.5 * 1.2 * 0.35 * (kmh / 3.6) ** 2;
    expect(resistance(69 / 3.6, 0, physics)).toBeCloseTo(85 * 9.81 * 0.005 + air(69), 6);
  });
});

describe('Ganze Fahrt', () => {
  it('Steigungen wechseln auf allen Strecken ohne Sprung', () => {
    for (const route of BUILT_IN) {
      for (let at = 0; at < route.length; at += 0.5) {
        expect(Math.abs(route.gradeAt(at + 0.5) - route.gradeAt(at))).toBeLessThan(0.0005);
      }
    }
  });

  /** Gerechnete Zeiten mit den Vorgabewerten, s. Ändert sich die Physik, sind alte Bestzeiten nicht mehr vergleichbar. */
  const BEFORE: Record<string, readonly [number, number, number]> = {
    fjellrunde: [1077.6, 698.3, 562.9], auenrunde: [1194.2, 899.2, 770.3], huegelland: [1974.9, 1251.9, 999.6], wolkenpass: [5518.9, 2876.6, 2014.8],
  };
  it.each(BUILT_IN.map((route) => [route.name, route] as const))('%s: Rundenzeiten bleiben auf 1 % gleich', (_, route) => {
    for (const [index, watts] of [100, 200, 300].entries()) {
      const { ride, run } = start(route, watts);
      while (ride.summary().distance < route.length - 0.01) run(STEP_S, PEDAL);
      expect(Math.abs(ride.seconds / BEFORE[route.id]![index]! - 1)).toBeLessThan(0.01);
    }
  }, 20_000);

  it('hängt nicht von der Bildrate ab, auch mit Lücken, Rollen und gebündelten Bildern', () => {
    const results = [1000 / 120, 1000 / 60, 1000 / 24, 250, 1000].map((frameMs) => {
      const ride = new RideSession(FJELL, DEFAULT_SETTINGS);
      ride.advance(0, fed(ride, PEDAL));
      const frames = Math.round(1000 / frameMs);
      for (let second = 0; second < 900; second++) {
        const input = second % 17 === 0 || second % 200 > 150 ? ROLL : PEDAL;
        for (let frame = 1; frame <= frames; frame++) ride.advance((second + frame / frames) * 1000, fed(ride, input));
      }
      return ride.summary();
    });
    for (const { distance, workKj, maxSpeed } of results) {
      expect(Math.abs(distance - results[0]!.distance)).toBeLessThan(1);
      expect(Math.abs(workKj - results[0]!.workKj)).toBeLessThan(0.3);
      expect(Math.abs(maxSpeed - results[0]!.maxSpeed)).toBeLessThan(0.02);
    }
  });

  it('die Sicherung hat dieselben Felder wie vorher, und eine alte lädt', () => {
    const { ride, run } = start(slope(-0.06), 200);
    run(40, ROLL);
    const snapshot = ride.snapshot();
    expect(Object.keys(snapshot).sort()).toEqual([
      'ascent', 'cadenceSteps', 'cadenceSum', 'distance', 'fuel', 'heartSteps', 'heartSum', 'maxCadence',
      'maxHeart', 'maxSpeed', 'maxWatts', 'mode', 'steps', 'targetWatts', 'work',
    ]);
    const { fuel: _, ...old } = snapshot;
    const again = new RideSession(slope(-0.06), DEFAULT_SETTINGS, JSON.parse(JSON.stringify(old)));
    expect([again.speed, again.tuck]).toEqual([0, 0]);
    // Die Trinkmenge trägt die App bei alten Fahrten seit jeher nach.
    expect({ ...again.summary(), drinkMl: 0 }).toEqual({ ...ride.summary(), drinkMl: 0 });
  });
});

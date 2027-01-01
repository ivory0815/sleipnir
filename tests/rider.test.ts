import { MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { Course } from '../src/ride/course';
import { BUILT_IN } from '../src/ride/routes';
import { chainLine } from '../src/scene/bike';
import { ChaseCamera } from '../src/scene/chaseCamera';
import { CrankMotion, Spring, Stance } from '../src/scene/motion';
import { headingChange, leanFor, Rider } from '../src/scene/rider';
import { RIDER } from '../src/scene/tailor';
import { loadBody } from './erfundeneWelt';

const { rider: loaded } = await loadBody();
const plain = new MeshBasicMaterial();
const materials = { gloss: plain, moving: plain, body: plain };

describe('Kurbel', () => {
  it('springt nie und läuft nie rückwärts, auch bei gebündelten Paketen und Aussetzern', () => {
    const crank = new CrankMotion();
    const values = [90, 90, 140, 0, 95, 30, 30, 180, 0, 0, 0, 60, 0, 85];
    const dt = 1 / 30;
    let before = crank.angle;
    let rate = crank.rate;
    for (let step = 0; step < values.length * 20; step++) {
      crank.update(dt, values[Math.floor(step / 20)]!);
      const turned = (crank.angle - before + Math.PI * 2) % (Math.PI * 2);
      expect(turned).toBeLessThan((190 / 60) * Math.PI * 2 * dt);
      expect(Math.abs(crank.rate - rate)).toBeLessThan(3.2);
      before = crank.angle;
      rate = crank.rate;
    }
  });

  it('rollt ohne Tritt weich in die Waagerechte aus', () => {
    for (const cadence of [25, 60, 90, 120]) {
      for (const seconds of [1.1, 1.37, 1.62, 1.9]) {
        const crank = new CrankMotion();
        for (let time = 0; time < seconds; time += 1 / 60) crank.update(1 / 60, cadence);
        let { rate } = crank;
        for (let step = 0; step < 60 * 6; step++) {
          crank.update(1 / 60, 0);
          expect(crank.rate).toBeLessThanOrEqual(Math.max(rate + 0.03, 1.1));
          rate = crank.rate;
        }
        expect(Math.abs(Math.cos(crank.angle))).toBeLessThan(0.01);
        expect(crank.rate).toBeLessThan(0.01);
      }
    }
  });

  it('bewegt sich bei 20 und 60 Bildern je Sekunde gleich', () => {
    const [slow, fast] = [new CrankMotion(), new CrankMotion()];
    for (let tick = 0; tick < 100; tick++) {
      const cadence = tick < 50 ? 84 : tick < 70 ? 0 : 66;
      slow.update(1 / 20, cadence);
      for (let part = 0; part < 3; part++) fast.update(1 / 60, cadence);
      expect(Math.cos(slow.angle - fast.angle)).toBeGreaterThan(0.9999);
    }
    const [a, b] = [new Spring(3), new Spring(3)];
    a.follow(5, 0.3);
    for (let part = 0; part < 10; part++) b.follow(5, 0.03);
    expect(a.value).toBeCloseTo(b.value, 9);
  });
});

describe('Wiegetritt', () => {
  it('kommt nur am Berg unter Last, weich und ohne Hin und Her', () => {
    const run = (load: (time: number) => number, grade: number, seconds: number): { most: number; changes: number; step: number } => {
      const stance = new Stance();
      let [most, changes, step, before, up] = [0, 0, 0, 0, false];
      for (let time = 0; time < seconds; time += 1 / 30) {
        stance.update(1 / 30, load(time), grade, 70);
        const { value } = stance;
        most = Math.max(most, value);
        step = Math.max(step, Math.abs(value - before));
        if (value > 0.5 !== up) {
          up = !up;
          changes++;
        }
        before = value;
      }
      return { most, changes, step };
    };
    expect(run(() => 1.3, 0.01, 120).most).toBe(0);
    expect(run(() => 0.7, 0.09, 120).most).toBe(0);
    const climb = run(() => 1.1, 0.08, 120);
    expect(climb.most).toBeGreaterThan(0.95);
    expect(climb.step).toBeLessThan(0.05);
    // Last pendelt um die Schwelle
    expect(run((time) => 0.95 + Math.sin(time * 1.5) * 0.12, 0.06, 120).changes).toBeLessThanOrEqual(6);
  });
});

describe('Beine des Fahrers', () => {
  it('Knie sind nie überstreckt und springen nie: sitzend, stehend, dazwischen, beim Ausrollen', () => {
    const rider = new Rider(180, materials, loaded);
    const pose = rider.figure.pose;
    const [hip, knee, end, ankle] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
    const before = [new Vector3(), new Vector3()];
    const bends: number[] = [];
    const dt = 1 / 60;
    let most = 0;
    for (let step = 0; step < 60 * 60; step++) {
      const time = step * dt;
      // Flach, Rampe mit Wiegetritt, Rollen, Sprint
      const [cadence, load, grade] = time < 8 ? [90, 0.7, 0] : time < 36 ? [68, 1.25, 0.09] : time < 42 ? [0, 0, -0.03] : [115, 1.5, 0];
      rider.update(dt, { cadence, speed: 8, load }, grade);
      most = Math.max(most, rider.standing);
      for (const [index, side] of ([-1, 1] as const).entries()) {
        const offset = side > 0 ? 0 : 1;
        pose.place(hip, 16 + offset, RIDER.hip, side);
        pose.place(knee, 18 + offset, RIDER.knee, side);
        pose.place(end, 18 + offset, RIDER.ankle, side);
        pose.place(ankle, 20 + offset, RIDER.ankle, side);
        // Der Unterschenkel endet im Fuß: Das Bein reicht immer bis zum Pedal.
        expect(end.distanceTo(ankle)).toBeLessThan(0.004);
        bends.push((knee.clone().sub(hip).angleTo(end.clone().sub(knee)) * 180) / Math.PI);
        if (step > 0) expect(knee.distanceTo(before[index]!)).toBeLessThan(0.055);
        before[index]!.copy(knee);
      }
      const [wrist, fore] = [pose.place(new Vector3(), 10, RIDER.wrist), pose.place(new Vector3(), 8, RIDER.wrist)];
      expect(wrist.distanceTo(fore)).toBeLessThan(0.004);
    }
    expect(most).toBeGreaterThan(0.95);
    expect(Math.min(...bends)).toBeGreaterThan(9);
    expect(Math.max(...bends)).toBeLessThan(125);
  });
});

describe('Abfahrtshaltung', () => {
  const body = () => new Rider(180, materials, loaded);
  const at = new Vector3();

  it('Rücken flacher, Kopf tiefer, Hände am Lenker, nichts springt', () => {
    const rider = body();
    const { pose } = rider.figure;
    const height = (): number => pose.place(at, 5, RIDER.head).y;
    const roll = (seconds: number, tuck: number): number => {
      let [most, before] = [0, height()];
      for (let step = 0; step < seconds * 30; step++) {
        rider.update(1 / 30, { cadence: 0, speed: 15, load: 0, tuck }, -0.06);
        most = Math.max(most, Math.abs(height() - before));
        before = height();
        for (const [offset, side] of [[0, 1], [1, -1]] as const) {
          const wrist = pose.place(new Vector3(), 10 + offset, RIDER.wrist, side);
          expect(wrist.distanceTo(pose.place(new Vector3(), 8 + offset, RIDER.wrist, side))).toBeLessThan(0.004);
          const ankle = pose.place(new Vector3(), 20 + offset, RIDER.ankle, side);
          expect(ankle.distanceTo(pose.place(new Vector3(), 18 + offset, RIDER.ankle, side))).toBeLessThan(0.004);
        }
      }
      return most;
    };
    roll(5, 0);
    const upright = height();
    expect(roll(5, 1)).toBeLessThan(0.02);
    expect(upright - height()).toBeGreaterThan(0.05);
    expect(upright - height()).toBeLessThan(0.25);
    expect(roll(5, 0)).toBeLessThan(0.02);
    expect(height()).toBeCloseTo(upright, 1);
  });
});

describe('Kurvenlage', () => {
  it('entspricht Tempo und Radius und bleibt unter 25°', () => {
    expect(leanFor(1 / 100, 10)).toBeCloseTo(Math.atan(100 / 981), 2);
    expect(leanFor(-1 / 100, 10)).toBe(-leanFor(1 / 100, 10));
    expect(leanFor(1 / 70, 40)).toBeLessThan(0.44);
    expect(leanFor(0, 20)).toBe(0);
  });

  it('kommt auf jeder Strecke mit der Kurve, weich und bei jeder Bildrate gleich', () => {
    for (const route of BUILT_IN) {
      const ride = (rate: number): number[] => {
        const rider = new Rider(180, materials, loaded);
        const leans: number[] = [];
        let [before, turned] = [0, 0];
        for (let step = 0; step <= 200 * rate; step++) {
          const place = 100 + (step / rate) * 14;
          rider.ride(step === 0 ? 0 : 1 / rate, route, route, place, 1.3, { cadence: 0, speed: 14, load: 0 }, step === 0);
          if (step > 0) turned = Math.max(turned, Math.abs(rider.lean - before) * rate);
          before = rider.lean;
          const wanted = leanFor(headingChange(route.at(place - 4), route.at(place + 4)) / 8, 14);
          expect(Math.abs(rider.lean - wanted), route.name).toBeLessThan(0.06);
          if (step % rate === 0) leans.push(rider.lean);
        }
        // Höchstens 20° je Sekunde
        expect(turned, route.name).toBeLessThan(0.35);
        return leans;
      };
      const [slow, fast] = [ride(20), ride(60)];
      for (const [index, lean] of slow.entries()) expect(Math.abs(lean - fast[index]!)).toBeLessThan(0.02);
    }
  }, 20_000);
});

describe('Kette', () => {
  it('ist geschlossen und ohne Knick', () => {
    const line = chainLine();
    const run = (index: number): Vector3 => line[(index + 1) % line.length]!.clone().sub(line[index % line.length]!);
    for (let index = 0; index < line.length; index++) {
      expect(run(index).length()).toBeGreaterThan(0.0005);
      expect(run(index).angleTo(run(index + 1))).toBeLessThan(0.62);
    }
  });
});

describe('Kamera', () => {
  const routes = [new Course(), ...BUILT_IN.filter(({ id }) => id !== 'fjellrunde')];

  it.each([0, 1])('bleibt über der Straße, hält den Fahrer im Bild und bewegt sich ruhig (Abfahrtshaltung %i)', (tuck) => {
    for (const route of routes) {
      const camera = new PerspectiveCamera(47, 1180 / 708, 0.3, 5000);
      const chase = new ChaseCamera(camera);
      const rider = new Vector3();
      const look = new Vector3();
      const last = new Vector3();
      let [distance, speed] = [20, 0];
      let [low, high, beside, across, up, swing] = [9, 0, 0, 0, 0, 0];
      const dt = 1 / 30;
      for (let step = 0; distance < Math.min(route.length - 30, 6000); step++) {
        speed += Math.max(-1.5 * dt, Math.min(1.5 * dt, 9 - route.gradeAt(distance) * 70 - speed));
        distance += speed * dt;
        chase.update(dt, route, distance, speed, 0, step === 0, tuck);
        camera.updateMatrixWorld();
        const here = route.at(distance);
        const under = route.at(distance - 4.6);
        low = Math.min(low, camera.position.y - under.height);
        high = Math.max(high, camera.position.y - under.height);
        beside = Math.max(beside, Math.hypot(camera.position.x - under.x, camera.position.z - under.z));
        rider.set(here.x - here.dirZ * 1.3, here.height + 1, here.z + here.dirX * 1.3).project(camera);
        across = Math.max(across, Math.abs(rider.x));
        up = Math.max(up, Math.abs(rider.y));
        camera.getWorldDirection(look);
        if (step > 0) swing = Math.max(swing, look.angleTo(last) / dt);
        last.copy(look);
      }
      expect(low, route.name).toBeGreaterThan(1.3);
      expect(high, route.name).toBeLessThan(2.6);
      // Auf der Fahrbahn: keine zwei Meter neben der Mitte
      expect(beside, route.name).toBeLessThan(2);
      expect(across, route.name).toBeLessThan(0.42);
      expect(up, route.name).toBeLessThan(0.75);
      // Höchstens 25° je Sekunde
      expect(swing, route.name).toBeLessThan(0.44);
    }
  }, 20_000);

  it('kommt bei 20 und 60 Bildern je Sekunde am selben Ort an', () => {
    const route = new Course();
    const at = (rate: number): Vector3 => {
      const camera = new PerspectiveCamera(47, 1.6, 0.3, 5000);
      const chase = new ChaseCamera(camera);
      for (let step = 0; step <= 40 * rate; step++) chase.update(1 / rate, route, 500 + (step / rate) * 9, 9, 0, step === 0);
      return camera.position.clone().add(camera.getWorldDirection(new Vector3()));
    };
    expect(at(20).distanceTo(at(60))).toBeLessThan(0.06);
  });
});

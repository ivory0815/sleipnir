import { fed } from './feed';
import 'fake-indexeddb/auto';
import { Mesh, SkinnedMesh, Texture } from 'three';
import { describe, expect, it } from 'vitest';
import { createBackup, parseBackup } from '../src/export/backup';
import { fitFile, tcxFile } from '../src/export/files';
import { NOTICEABLE, shelterBehind } from '../src/ride/draft';
import { GhostFinder } from '../src/ride/ghost';
import { chosenWatts, newPacerState, suggestWatts, type PacerState } from '../src/ride/pacers';
import { closeRide, type RideRecord } from '../src/ride/record';
import { RideRecorder } from '../src/ride/rideRecorder';
import type { Route } from '../src/ride/route';
import { BUILT_IN, FJELL } from '../src/ride/routes';
import { RideSession, STEP_S, type RideInput } from '../src/ride/session';
import { spuren, Tempomacher, type PacerFrame } from '../src/scene/comic/tempomacher';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../src/settings';
import { RideStore } from '../src/storage/rideStore';
import { loadBody } from './erfundeneWelt';

const PASS = BUILT_IN.find(({ id }) => id === 'wolkenpass')!;
const FLAT = BUILT_IN.find(({ id }) => id === 'auenrunde')!;
const PEDAL: Omit<RideInput, 'power'> = { cadence: 85, heartRate: null, connected: true };
const REST: Omit<RideInput, 'power'> = { cadence: 0, heartRate: null, connected: true };
const riders = (draft: boolean, ...watts: number[]): PacerState => ({ draft, sheltered: 0, riders: watts.map((value) => ({ watts: value, distance: 0 })) });

function start(route: Route, watts: number, pacers: PacerState | null, settings: Settings = { ...DEFAULT_SETTINGS }) {
  const ride = new RideSession(route, settings);
  ride.mode = 'erg';
  ride.targetWatts = watts;
  ride.addPacers(pacers);
  let steps = 0;
  ride.advance(0, fed(ride, REST));
  const run = (seconds: number, input: Omit<RideInput, 'power'> = PEDAL, each: () => void = () => {}): void => {
    for (let step = 0; step < Math.round(seconds / STEP_S); step++) {
      ride.advance(++steps * STEP_S * 1000 + 0.001, fed(ride, input));
      each();
    }
  };
  return { ride, run };
}

describe('Tempomacher', () => {
  it('fahren exakt wie man selbst mit denselben Watt, auch am Berg', () => {
    for (const route of [FJELL, PASS]) {
      const { ride, run } = start(route, 180, riders(false, 180, 120));
      run(900);
      const [same, slower] = ride.pacers!.riders;
      expect(same!.distance).toBeCloseTo(ride.summary().distance, 6);
      expect(slower!.distance).toBeLessThan(same!.distance - 300);
    }
  });

  it('warten auf den ersten Tritt und stehen in der Pause', () => {
    const { ride, run } = start(FLAT, 150, riders(true, 200));
    run(10, REST);
    expect(ride.pacers!.riders[0]!.distance).toBe(0);
    run(60);
    const { distance } = ride.pacers!.riders[0]!;
    expect(distance).toBeGreaterThan(200);
    ride.pause();
    run(30);
    expect(ride.pacers!.riders[0]!.distance).toBe(distance);
    ride.resume();
    // Wer nicht mehr tritt, wird abgehängt: Sie fahren weiter.
    run(30, REST);
    expect(ride.pacers!.riders[0]!.distance).toBeGreaterThan(distance + 200);
  });

  it('halten am Ziel an, auf Rundkursen fahren sie weiter', () => {
    const short: Route = { ...FLAT, id: 'kurz', length: 1000, loop: false, wrap: (at) => at, gradeAt: () => 0, heightAt: () => 0, at: FLAT.at.bind(FLAT), plan: FLAT.plan.bind(FLAT) };
    const { ride, run } = start(short, 60, riders(false, 400));
    run(130);
    expect(ride.pacers!.riders[0]!).toMatchObject({ distance: 1000, speed: 0 });
    expect(ride.finished).toBe(false);
    const round = start(FLAT, 60, riders(false, 500));
    round.run(1000);
    expect(round.ride.pacers!.riders[0]!.distance).toBeGreaterThan(FLAT.length);
  });

  it('Abstand: Sekunden sagen, wann der Vordere hier war', () => {
    const { ride, run } = start(FLAT, 150, riders(false, 220, 100));
    const seen = new Map<number, number>();
    run(300, PEDAL, () => seen.set(Math.round(ride.pacers!.riders[0]!.distance), ride.seconds));
    const { distance } = ride.summary();
    const [front, back] = [0, 1].map((index) => ride.pacers!.gap(index, distance, ride.seconds));
    expect(front!.meters).toBeCloseTo(distance - ride.pacers!.riders[0]!.distance, 6);
    expect(front!.seconds).toBeCloseTo(-(ride.seconds - seen.get(Math.round(distance))!), 0);
    expect(back!.meters).toBeGreaterThan(0);
    expect(back!.seconds).toBeGreaterThan(5);
  });

  it('Vorschläge kommen aus der FTP, eigene Watt bleiben fest', () => {
    const settings = { ...DEFAULT_SETTINGS, ftpWatts: 200, pacers: 3, pacerWatts: [0, 175, 0] };
    expect(chosenWatts(settings)).toEqual([130, 175, 190]);
    expect(chosenWatts({ ...settings, ftpWatts: 300 })).toEqual([195, 175, 285]);
    expect(suggestWatts(65, 233) % 5).toBe(0);
    expect(newPacerState({ ...settings, pacers: 0 })).toBeNull();
  });

  it('Einstellungen: ohne Angabe aus, Unsinn fällt weg', () => {
    expect(parseSettings('{}')).toMatchObject({ pacers: 0, pacerWatts: [0, 0, 0], draft: true, sectors: true });
    expect(parseSettings('{"pacers":2,"pacerWatts":[150,"x",9999],"draft":false,"sectors":false}')).toMatchObject({ pacers: 2, pacerWatts: [150, 0, 600], draft: false, sectors: false });
    expect(parseSettings('{"pacers":9,"pacerWatts":7}')).toMatchObject({ pacers: 0, pacerWatts: [0, 0, 0] });
  });
});

describe('Windschatten', () => {
  it('spart nah dahinter etwa ein Viertel, weiter weg immer weniger, daneben und davor nichts', () => {
    const at = (ahead: number): number => shelterBehind(ahead, 9);
    const most = Math.max(...Array.from({ length: 200 }, (_, index) => at(index / 10)));
    expect(most).toBeGreaterThan(0.18);
    expect(most).toBeLessThan(0.27);
    for (const ahead of [-10, -1, 0, 1, 1.7, 20, 200]) expect(at(ahead)).toBe(0);
    for (let ahead = 5; ahead < 19; ahead++) expect(at(ahead + 1)).toBeLessThan(at(ahead));
    for (let ahead = 0; ahead < 25; ahead += 0.05) expect(Math.abs(at(ahead + 0.05) - at(ahead))).toBeLessThan(0.01);
    expect(shelterBehind(4, 1)).toBe(0);
  });

  it('macht schneller, ändert aber nie die Watt; abgeschaltet ändert er nichts', () => {
    const [on, off, alone] = [riders(true, 200), riders(false, 200), null].map((pacers) => {
      const { ride, run } = start(FLAT, 185, pacers);
      run(600);
      return ride;
    });
    expect(off!.summary()).toEqual(alone!.summary());
    expect(on!.summary().distance).toBeGreaterThan(off!.summary().distance + 50);
    expect(on!.summary().workKj).toBe(off!.summary().workKj);
    expect(on!.watts).toBe(185);
    expect(off!.pacers!.shelter).toBe(0);
    expect(off!.pacers!.result().sheltered).toBe(0);
  });

  it('mit etwas weniger Watt hält man das Hinterrad ruhig, mit viel weniger reißt es ab, mit mehr fährt man vorbei', () => {
    const { ride, run } = start(FLAT, 186, riders(true, 200));
    run(240);
    const gaps: number[] = [];
    run(300, PEDAL, () => gaps.push(ride.pacers!.riders[0]!.distance - ride.summary().distance));
    expect(Math.min(...gaps)).toBeGreaterThan(1.7);
    expect(Math.max(...gaps)).toBeLessThan(4);
    expect(ride.pacers!.shelter).toBeGreaterThan(NOTICEABLE);
    expect(ride.pacers!.result().sheltered).toBeGreaterThan(400);
    const weak = start(FLAT, 120, riders(true, 200));
    weak.run(400);
    expect(weak.ride.pacers!.riders[0]!.distance - weak.ride.summary().distance).toBeGreaterThan(100);
    const strong = start(FLAT, 215, riders(true, 200));
    strong.run(400);
    expect(strong.ride.summary().distance).toBeGreaterThan(strong.ride.pacers!.riders[0]!.distance);
  });
});

describe('Tempomacher in der Aufzeichnung', () => {
  function ridden(store: RideStore, pacers: PacerState | null, previous: RideRecord | null = null, begin = 1_790_000_000_000) {
    const session = new RideSession(FLAT, DEFAULT_SETTINGS, previous?.snapshot);
    if (!previous) session.addPacers(pacers);
    session.mode = 'erg';
    session.targetWatts = 190;
    let now = 0;
    const recorder = new RideRecorder(session, store, { demo: false, clock: () => begin + now, previous });
    const run = (seconds: number): void => {
      for (let step = 0; step < seconds * 20; step++) {
        now += 50;
        session.advance(now, fed(session, PEDAL));
        recorder.tick(now, fed(session, PEDAL));
      }
    };
    return { session, recorder, run };
  }

  it('fahren nach dem Neuladen an derselben Stelle weiter, das Ergebnis bleibt an der Fahrt und im Backup', async () => {
    const store = new RideStore('tempomacher');
    const first = ridden(store, riders(true, 200, 150));
    first.run(120);
    await first.recorder.flush();
    const open = (await store.load((await store.list())[0]!.id))!;
    const second = ridden(store, null, open, 1_790_000_500_000);
    const gap = (session: RideSession, index: number) => session.pacers!.gap(index, session.summary().distance, session.seconds);
    expect(second.session.pacers!.draft).toBe(true);
    for (const index of [0, 1]) {
      expect(Math.abs(gap(second.session, index).meters - gap(first.session, index).meters)).toBeLessThan(2);
      expect(Math.abs(gap(second.session, index).seconds - gap(first.session, index).seconds)).toBeLessThan(3);
    }
    second.run(60);
    const record = second.recorder.finish();
    expect(record.pacers).toMatchObject({ watts: [200, 150], draft: true });
    expect(record.pacers!.sheltered).toBeGreaterThan(5);
    expect(closeRide(record).pacers).toEqual(record.pacers);
    expect(await second.recorder.store()).toBe(true);
    expect((await store.load(record.id))!.pacers).toEqual(record.pacers);
    expect(parseBackup(createBackup([record], DEFAULT_SETTINGS, 1)).rides[0]!.pacers).toEqual(record.pacers);
    // Kaputtes kostet nur diese Angabe, nicht die Fahrt.
    const broken = createBackup([{ ...record, pacers: { watts: 'x' } as never }], DEFAULT_SETTINGS, 1);
    expect(parseBackup(broken)).toMatchObject({ damaged: 0 });
    expect('pacers' in parseBackup(broken).rides[0]!).toBe(false);
  });

  it('ohne Tempomacher ist die Fahrt gespeichert wie bisher, und der Export ändert sich nie', () => {
    const plain = ridden(new RideStore('ohne'), null);
    plain.run(60);
    const record = plain.recorder.finish();
    expect('pacers' in record).toBe(false);
    expect(plain.session.snapshot()).not.toHaveProperty('pacers');
    const marked = { ...record, pacers: { watts: [200], draft: true, sheltered: 9 } };
    expect(fitFile(marked)).toEqual(fitFile(record));
    expect(tcxFile(marked)).toEqual(tcxFile(record));
  });

  it('Bestzeiten mit und ohne Windschatten stehen getrennt, alte Fahrten zählen als ohne', async () => {
    const ride = (id: string, speed: number, pacers?: RideRecord['pacers']): RideRecord => {
      const samples = Array.from({ length: Math.ceil(PASS.length / speed) }, (_, index) => ({ t: 1_780_000_000 + index, seconds: index + 1, distance: Math.min(PASS.length, (index + 1) * speed), speed, watts: 100, cadence: 80, grade: 0, height: 0, heartRate: null }));
      const summary = { seconds: samples.length, distance: PASS.length, ascent: 0, workKj: 1, averageWatts: 100, maxWatts: 100, averageSpeed: 1, maxSpeed: 1, averageCadence: 80, maxCadence: 80, averageHeartRate: null, maxHeartRate: null };
      return { id, state: 'done', demo: false, course: PASS.name, courseId: PASS.id, startedAt: 1_780_000_000_000, endedAt: 1_780_001_000_000, events: [], summary, snapshot: null, samples, ...(pacers && { pacers }) };
    };
    const records = [ride('alt', 6), ride('frei', 7, { watts: [150], draft: false, sheltered: 0 }), ride('schatten', 9, { watts: [150], draft: true, sheltered: 80 })];
    const finder = new GhostFinder({ list: async () => records, load: async (id) => records.find((record) => record.id === id)! });
    expect((await finder.best(PASS, false))!.ref).toMatchObject({ ride: 'frei' });
    expect((await finder.best(PASS, false, true))!.ref).toMatchObject({ ride: 'schatten' });
    expect((await finder.choose(PASS, 'bestzeit', false, true))!.ref).toMatchObject({ ride: 'schatten' });
  });
});

describe('Tempomacher in der 3D-Welt', () => {
  it('fahren vorn in der Spur, überholen links und stehen nie ineinander', () => {
    expect(spuren([30, 60, 90]).map((side) => side + 0)).toEqual([0, 0, 0]);
    // Am Start stehen alle nebeneinander auf der linken Seite, aber noch auf der Straße.
    const [first, second, third] = spuren([0, 0, 0]);
    expect([first, second, third].every((side, index, all) => index === 0 || side! < all[index - 1]! - 0.6)).toBe(true);
    expect(third).toBeGreaterThan(-2.6);
    for (let gap = -8; gap < 8; gap += 0.05) {
      const [now, next] = [spuren([gap])[0]!, spuren([gap + 0.05])[0]!];
      expect(Math.abs(next - now)).toBeLessThan(0.06);
      if (Math.abs(gap) < 1.7) expect(now).toBeLessThan(-0.6);
      // Die Kamera fährt gut 4 m hinter dem Fahrer.
      if (gap < 0) expect(now).toBeCloseTo(-0.85);
    }
  });

  it('jeder trägt seine Farbe, kostet wenig und verschwindet, wo ihn niemand sieht', async () => {
    const { rider, ghost } = await loadBody();
    const model = { rider, ghost, color: new Texture() };
    const before = Array.from(ghost.geometry.getAttribute('color').array);
    const pacer = new Tempomacher(FLAT, 180, model, '#ff0000', null);
    const road = { at: (distance: number) => FLAT.at(distance) };
    const show = (ahead: number, frame: PacerFrame | undefined = { distance: 0, speed: 8, load: 0.8 }): { calls: number; triangles: number } => {
      pacer.update(0.016, road, 1000 + ahead, ahead, 0, frame, 1);
      let [calls, triangles] = [0, 0];
      pacer.group.traverseVisible((item) => { if (item instanceof Mesh) (calls++, (triangles += item.geometry.index ? item.geometry.index.count / 3 : item.geometry.getAttribute('position').count / 3)); });
      return { calls, triangles };
    };
    expect(show(5).calls).toBeLessThanOrEqual(8);
    expect(show(5).triangles).toBeLessThan(22_000);
    expect(show(100).calls).toBeLessThanOrEqual(4);
    expect(show(100).triangles).toBeLessThan(12_000);
    for (const [ahead, frame] of [[-10, undefined], [500, undefined], [-10, { distance: 0, speed: 8, load: 1 }], [500, { distance: 0, speed: 8, load: 1 }]] as const) {
      pacer.update(0.016, road, 1000, ahead, 0, frame, 1);
      expect(pacer.group.visible).toBe(false);
    }
    // Die Vorlage gehört auch dem Geist und bleibt, wie sie ist.
    expect(Array.from(ghost.geometry.getAttribute('color').array)).toEqual(before);
    let red = 0;
    pacer.group.traverse((item) => {
      if (!(item instanceof SkinnedMesh)) return;
      const colors = item.geometry.getAttribute('color');
      for (let index = 0; index < colors.count; index++) if (colors.getX(index) > 0.9 && colors.getY(index) < 0.1) red++;
    });
    expect(red).toBeGreaterThan(300);
    pacer.dispose();
  });
});

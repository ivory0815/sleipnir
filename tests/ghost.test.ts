import { fed } from './feed';
import 'fake-indexeddb/auto';
import { Mesh, MeshBasicMaterial, SkinnedMesh } from 'three';
import { describe, expect, it } from 'vitest';
import { createBackup, parseBackup } from '../src/export/backup';
import { Ghost, GhostFinder, ghostOfLap, originalGhost, type GhostRides } from '../src/ride/ghost';
import { checkTrack, importGpx } from '../src/ride/gpx';
import { movingTime } from '../src/ride/movingTime';
import { aheadOnRoad } from '../src/ride/pacers';
import { closeRide, type RideRecord, type RideSample } from '../src/ride/record';
import { RideRecorder } from '../src/ride/rideRecorder';
import { Track, type Route } from '../src/ride/route';
import { RouteLibrary } from '../src/ride/routeLibrary';
import { BUILT_IN, FJELL } from '../src/ride/routes';
import { RideSession } from '../src/ride/session';
import { ghostOpacity, GhostRider } from '../src/scene/ghostRider';
import { DEFAULT_SETTINGS, parseSettings } from '../src/settings';
import { RideStore } from '../src/storage/rideStore';
import { RouteStore } from '../src/storage/routeStore';
import { gapText } from '../src/ui/ghostView';
import { loadBody } from './erfundeneWelt';
import { createNoise, points, gpx, tour, track, type Place } from './gpxFiles';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const read = (text: string) => importGpx(encode(text), 'x.gpx', 'gpx-test', 1);
const PASS = BUILT_IN.find(({ id }) => id === 'wolkenpass')!;

/** Tour mit gleichmäßigem Tempo. */
const timed = (kilometers: number, speed: number, options: Parameters<typeof tour>[1] = {}): Place[] =>
  tour(kilometers, options).map((place, index) => ({ ...place, time: (index * (options.every ?? 20)) / speed }));
/** Alles ab einem Punkt um so viele Sekunden später. */
const delay = (places: Place[], from: number, seconds: number): Place[] => places.map((place, index) => (index >= from ? { ...place, time: place.time! + seconds } : place));

/** Gespeicherte Fahrt mit einem Messpunkt je Sekunde. speeds = Tempo je Runde. */
function ride(route: Route, speeds: number[], extra: Partial<RideRecord> = {}, until = speeds.length * route.length): RideRecord {
  const samples: RideSample[] = [];
  let [distance, seconds] = [0, 0];
  while (distance < until) {
    const speed = speeds[Math.min(speeds.length - 1, Math.floor(distance / route.length))]!;
    const step = Math.min(1, (until - distance) / speed);
    [distance, seconds] = [distance + speed * step, seconds + step];
    samples.push({ t: 1_780_000_000 + samples.length, seconds, distance, speed, watts: 100, cadence: 80, grade: 0, height: 0, heartRate: null });
  }
  const summary = { seconds, distance, ascent: 0, workKj: 1, averageWatts: 100, maxWatts: 100, averageSpeed: 1, maxSpeed: 1, averageCadence: 80, maxCadence: 80, averageHeartRate: null, maxHeartRate: null };
  return { id: `f${speeds.join('-')}`, state: 'done', demo: false, course: route.name, courseId: route.id, startedAt: 1_780_000_000_000, endedAt: 1_780_000_000_000 + seconds * 1000, events: [], summary, snapshot: null, samples, ...extra };
}
const rides = (...records: RideRecord[]): GhostRides => ({ list: async () => records, load: async (id) => records.find((record) => record.id === id) ?? null });

describe('Bewegte Zeit', () => {
  const line = (times: (number | undefined)[], places: number[]) => movingTime(times, (from, to) => Math.abs(places[to]! - places[from]!));

  it('rechnet Stillstand und Lücken heraus, kurze Halte nicht', () => {
    // 5 m/s, dann 10 min Stand mit Punkten, 100 m weiter eine Lücke von 5 min, danach 12 s an der Ampel.
    const [times, places] = [[0], [0]];
    const go = (seconds: number, speed: number): void => {
      for (let step = 0; step < seconds; step++) [times[times.length], places[places.length]] = [times.at(-1)! + 1, places.at(-1)! + speed];
    };
    go(200, 5);
    go(600, 0);
    go(100, 5);
    [times[times.length], places[places.length]] = [times.at(-1)! + 300, places.at(-1)! + 50];
    go(100, 5);
    go(12, 0);
    go(100, 5);
    const { clock, speed } = line(times, places)!;
    expect(speed).toBeGreaterThan(4.7);
    // 510 s Fahrt samt Lücke und Ampel
    expect(clock.at(-1)).toBeGreaterThan(518);
    expect(clock.at(-1)).toBeLessThan(526);
    for (let index = 1; index < clock.length; index++) expect(clock[index]).toBeGreaterThanOrEqual(clock[index - 1]!);
  });

  it('seltene Punkte sind keine Lücken', () => {
    const times = Array.from({ length: 50 }, (_, index) => index * 60);
    expect(line(times, times.map((time) => time * 4))!.clock.at(-1)).toBeCloseTo(49 * 60);
  });

  it('ergänzt einzelne fehlende Zeiten und verwirft unbrauchbare', () => {
    const times: (number | undefined)[] = Array.from({ length: 40 }, (_, index) => index * 4);
    const places = times.map((time) => time! * 5);
    times[7] = undefined;
    times[20] = 3;
    const { clock } = line(times, places)!;
    expect(clock[7]).toBeCloseTo(28);
    expect(clock[20]).toBeCloseTo(80);
    expect(line(times.map((time, index) => (index % 2 ? time : undefined)), places)).toBeNull();
    expect(line(times.map(() => 5), places)).toBeNull();
    expect(line(times.map((time) => time && time / 100), places)).toBeNull();
    expect(line([1], [0])).toBeNull();
  });
});

describe('Originaltour aus GPX', () => {
  it('fährt an jeder Stelle zur richtigen Zeit vorbei, auch wenn die geglättete Strecke anders lang ist', () => {
    // Zitternde Aufzeichnung: Die rohe Strecke ist deutlich länger als die geglättete.
    const places = timed(20, 5, { every: 5, jitter: 2.5 });
    const { data, notes } = read(track(places));
    const route = new Track(data);
    const ghost = originalGhost(route)!;
    expect(notes.join()).toContain('Originaltour');
    expect(data.times).toHaveLength(data.heights.length);
    expect(Math.abs(ghost.duration - 4000)).toBeLessThan(15);
    for (const index of [400, 1000, 2000, 3000, 3900]) {
      const { x, y } = places[index]!;
      const at = route.plan(ghost.distanceAt(places[index]!.time!));
      expect(Math.hypot(at.x - (x - places[0]!.x), at.z + (y - places[0]!.y))).toBeLessThan(25);
    }
  });

  it('ohne Standpausen: Die Zeit stimmt auch hinter der Pause', () => {
    const plain = originalGhost(new Track(read(track(timed(10, 6))).data))!;
    const paused = originalGhost(new Track(read(track(delay(timed(10, 6), 250, 1800))).data))!;
    expect(Math.abs(paused.duration - plain.duration)).toBeLessThan(3);
    expect(Math.abs(paused.timeAt(8000) - plain.timeAt(8000))).toBeLessThan(3);
    // Zittern im Stand
    const noise = createNoise(4);
    const wait = timed(10, 6);
    const stop = wait[250]!;
    const standing = Array.from({ length: 900 }, (_, index) => ({ ...stop, x: stop.x + noise() * 1.5, y: stop.y + noise() * 1.5, time: stop.time! + index }));
    const shaky = originalGhost(new Track(read(track([...wait.slice(0, 250), ...standing, ...delay(wait, 0, 900).slice(250)])).data))!;
    expect(Math.abs(shaky.duration - plain.duration)).toBeLessThan(40);
  });

  it('zwei Teile mit Lücke dazwischen', () => {
    const places = delay(timed(10, 6), 250, 3000);
    const text = gpx(`<trk>${[places.slice(0, 250), places.slice(265)].map((part) => `<trkseg>${points(part)}</trkseg>`).join('')}</trk>`);
    expect(Math.abs(originalGhost(new Track(read(text).data))!.duration - 10_000 / 6)).toBeLessThan(15);
  });

  it('auf einer Runde gehört das fehlende Stück bis zum Start dazu', () => {
    const circle = Array.from({ length: 300 }, (_, index) => {
      const angle = (index / 305) * Math.PI * 2;
      return { x: Math.cos(angle) * 800, y: Math.sin(angle) * 800, height: 100, time: index * 3 };
    });
    const route = new Track(read(track(circle)).data);
    const ghost = originalGhost(route)!;
    expect(route.loop).toBe(true);
    expect(Math.abs(ghost.duration - 305 * 3)).toBeLessThan(4);
    expect(ghost.distanceAt(ghost.duration * 2.5)).toBeCloseTo(route.length * 2 + ghost.distanceAt(ghost.duration / 2), 3);
  });

  it('Dateien ohne brauchbare Zeiten und ältere Importe bleiben fahrbar', () => {
    const { data } = read(track(tour(5)));
    expect('times' in data).toBe(false);
    expect(originalGhost(new Track(data))).toBeNull();
    expect(checkTrack(data)).toEqual(data);
    expect(originalGhost(FJELL)).toBeNull();
  });

  it('Zeiten überstehen Speicher und Backup, kaputte kosten nur den Geist', async () => {
    const { data } = read(track(timed(5, 6)));
    const store = new RouteStore('geist-strecken');
    await store.save(data);
    expect(await store.list()).toEqual([data]);
    expect(parseBackup(createBackup([], DEFAULT_SETTINGS, 5, [data])).routes).toEqual([data]);
    for (const times of [[0, 1], data.times!.map(() => 0), data.times!.map(String), 'x']) {
      const checked = checkTrack({ ...data, times });
      expect(checked?.id).toBe(data.id);
      expect(checked?.times).toBeUndefined();
    }
  });

  it('erneuter Import trägt die Zeiten bei früher importierten Strecken nach', async () => {
    const store = new RouteStore('geist-nachtrag');
    const bytes = encode(track(timed(5, 6), 'Alt'));
    const first = new RouteLibrary(store);
    const { route } = await first.importFile(bytes, 'a.gpx', 10);
    const { times, ...old } = route.data;
    await store.save(old);
    const library = new RouteLibrary(store);
    await library.load();
    expect(originalGhost(library.find(route.id)!)).toBeNull();
    const again = await library.importFile(bytes, 'a.gpx', 99);
    expect(again.notes.join()).toContain('ergänzt');
    expect(again.route.data).toEqual({ ...old, times });
    expect(await store.list()).toEqual([{ ...old, times }]);
    expect(library.tracks).toHaveLength(1);
  });
});

describe('Geist', () => {
  it('Ort und Zeit gehören zusammen, auch über mehrere Runden', () => {
    const ghost = new Ghost([0, 100, 100, 400], [0, 20, 30, 60], true);
    expect(ghost.distanceAt(10)).toBe(50);
    expect(ghost.distanceAt(25)).toBe(100);
    expect(ghost.distanceAt(60)).toBe(400);
    expect(ghost.distanceAt(130)).toBe(850);
    expect(ghost.timeAt(850)).toBe(130);
    expect(ghost.timeAt(100)).toBe(30);
    expect(ghost.gap(850, 100)).toEqual({ meters: 250, seconds: 30 });
    expect(ghost.gap(100, 60)).toEqual({ meters: -300, seconds: -30 });
    for (let at = 0; at < 1500; at += 7) if (at % 400 !== 100) expect(ghost.distanceAt(ghost.timeAt(at))).toBeCloseTo(at, 6);
  });

  it('von A nach B wartet er am Ziel, der Rückstand wächst weiter', () => {
    const ghost = new Ghost([0, 400], [0, 50], false);
    expect(ghost.distanceAt(80)).toBe(400);
    expect(ghost.speedAt(80)).toBe(0);
    expect(ghost.gap(200, 80)).toEqual({ meters: -200, seconds: -55 });
    expect(ghost.gap(400, 45)).toEqual({ meters: 40, seconds: 5 });
  });

  it('Abstand in Worten', () => {
    expect(gapText({ meters: 85.4, seconds: 11.6 })).toEqual({ state: 'ahead', seconds: '12 s', meters: '85 m', place: 'vor dem Geist' });
    expect(gapText({ meters: -1234, seconds: -125 })).toEqual({ state: 'behind', seconds: '2:05', meters: '1,2 km', place: 'hinter dem Geist' });
    expect(gapText({ meters: 1, seconds: 0.2 }).place).toBe('gleichauf');
  });
});

describe('Bestzeit', () => {
  it('nimmt die schnellste vollständige Fahrt, Demo und echt getrennt', async () => {
    const finder = new GhostFinder(rides(
      ride(PASS, [6]),
      ride(PASS, [7], { startedAt: 1_780_000_500_000 }),
      ride(PASS, [9], {}, PASS.length - 50),
      ride(PASS, [12], { demo: true }),
      ride(PASS, [11], { state: 'active' }),
      ride(FJELL, [13]),
    ));
    const best = (await finder.best(PASS, false))!;
    expect(best).toMatchObject({ ref: { kind: 'bestzeit', ride: 'f7', lap: 0 }, startedAt: 1_780_000_500_000 });
    expect(best.ghost.duration).toBeCloseTo(PASS.length / 7, 3);
    expect((await finder.best(PASS, true))!.ref).toMatchObject({ ride: 'f12' });
    expect(await finder.best(BUILT_IN[1]!, false)).toBeNull();
    expect(await finder.choose(PASS, 'aus', false)).toBeNull();
    expect(await finder.choose(PASS, 'original', false)).toBeNull();
  });

  it('auf Rundkursen zählt die schnellste ganze Runde, auch aus Fahrten ohne Kennung', async () => {
    const { courseId: _, ...old } = ride(FJELL, [6, 8, 7, 20], {}, FJELL.length * 3.4);
    const finder = new GhostFinder(rides(old, ride(FJELL, [7.5], { id: 'eine' })));
    const best = (await finder.best(FJELL, false))!;
    expect(best.ref).toEqual({ kind: 'bestzeit', ride: old.id, lap: 1 });
    expect(best.ghost.duration).toBeCloseTo(FJELL.length / 8, 0);
    expect(best.ghost.distanceAt(FJELL.length / 4)).toBeCloseTo(FJELL.length * 2, -1);
  });

  it('Fahrten mit fehlendem Stück zählen nicht', () => {
    const broken = ride(PASS, [8]);
    broken.samples.splice(300, 100);
    expect(ghostOfLap(PASS, broken, 0)).toBeNull();
    expect(ghostOfLap(PASS, { samples: [] }, 0)).toBeNull();
  });
});

describe('Geist in der Fahrt', () => {
  const input = { cadence: 85, heartRate: null, connected: true };

  it('eigene Fahrt als Geist: gleiche Fahrt bleibt gleichauf, Pause hält ihn an, Neuladen ändert nichts', async () => {
    const store = new RideStore('geist-fahrten');
    const ridden = (previous: RideRecord | null, begin = 1_790_000_000_000) => {
      const session = new RideSession(PASS, DEFAULT_SETTINGS, previous?.snapshot);
      let now = 0;
      const recorder = new RideRecorder(session, store, { demo: false, clock: () => begin + now, previous });
      const run = (seconds: number): void => {
        for (let step = 0; step < seconds * 20 && !session.finished; step++) {
          now += 50;
          session.advance(now, fed(session, input));
          recorder.tick(now, fed(session, input));
        }
      };
      return { session, recorder, run };
    };
    const first = ridden(null);
    first.run(9000);
    expect(first.session.finished).toBe(true);
    first.recorder.finish();
    expect(await first.recorder.store()).toBe(true);
    const finder = new GhostFinder(store);
    const pick = (await finder.best(PASS, false))!;
    expect(pick.ghost.duration).toBeCloseTo(first.session.seconds, 1);

    const second = ridden(null, 1_791_000_000_000);
    second.recorder.ghost = pick.ref;
    second.run(300);
    const gap = () => pick.ghost.gap(second.session.position, second.session.elapsed);
    expect(Math.abs(gap().meters)).toBeLessThan(1);
    const before = pick.ghost.distanceAt(second.session.elapsed);
    second.session.pause();
    second.run(120);
    expect(pick.ghost.distanceAt(second.session.elapsed)).toBe(before);
    await second.recorder.flush();

    // Neu geladen: derselbe Geist an derselben Stelle, auch wenn es inzwischen eine andere Bestzeit gäbe.
    const open = (await store.list()).find(({ state }) => state === 'active')!;
    expect(open.ghost).toEqual(pick.ref);
    const record = (await store.load(open.id))!;
    const again = (await finder.find(PASS, record.ghost!))!;
    const third = ridden(record, 1_792_000_000_000);
    expect(Math.abs(again.ghost.distanceAt(third.session.elapsed) - before)).toBeLessThan(10);
    third.run(5);
    expect(third.recorder.ghost).toEqual(pick.ref);
    // Nach dem Neustart rollt das Rad aus dem Stand an: Der Geist liegt vorn.
    expect(again.ghost.gap(third.session.position, third.session.elapsed).meters).toBeLessThan(0);
    // Beendet steht er nicht mehr in der Fahrt.
    expect('ghost' in third.recorder.finish()).toBe(false);
    expect('ghost' in closeRide(record)).toBe(false);
    await store.remove(pick.ref.kind === 'bestzeit' ? pick.ref.ride : '');
    expect(await finder.find(PASS, pick.ref)).toBeNull();
  });

  it('die Wahl ist eine Einstellung und ohne Angabe aus', () => {
    expect(parseSettings('{}').ghost).toBe('aus');
    expect(parseSettings('{"ghost":"bestzeit"}').ghost).toBe('bestzeit');
    expect(parseSettings('{"ghost":"x"}').ghost).toBe('aus');
  });
});

describe('Geist in der 3D-Welt', () => {
  it('blendet nah an der Kamera und in der Ferne weich aus', () => {
    expect(ghostOpacity(0)).toBeGreaterThan(0.5);
    expect(ghostOpacity(100)).toBeGreaterThan(0.5);
    expect(ghostOpacity(-3)).toBe(0);
    expect(ghostOpacity(400)).toBe(0);
    for (let at = -5; at < 400; at += 0.1) expect(Math.abs(ghostOpacity(at + 0.1) - ghostOpacity(at))).toBeLessThan(0.06);
  });

  it('auf Runden zählt der kurze Weg', () => {
    expect(aheadOnRoad(FJELL, 100, FJELL.length - 50)).toBeCloseTo(-FJELL.length + 150 + FJELL.length, 5);
    expect(aheadOnRoad(FJELL, FJELL.length * 3 + 20, 60)).toBeCloseTo(-40);
    expect(aheadOnRoad(PASS, 9000, 100)).toBe(8900);
  });

  it('steht auf der Straße, unsichtbar kostet er nichts, ein zusätzlicher Fahrer bleibt klein', async () => {
    const ghost = new GhostRider(FJELL, 180, (await loadBody()).ghost, -0.45, () => ({ look: new MeshBasicMaterial({ transparent: true }), rim: new MeshBasicMaterial({ transparent: true }) }));
    const landscape = { at: (distance: number) => FJELL.at(distance) };
    ghost.update(0.016, landscape, 1000, null);
    expect(ghost.group.visible).toBe(false);
    ghost.update(0.016, landscape, 1000, { distance: 3000, speed: 8 });
    expect(ghost.group.visible).toBe(false);
    ghost.update(0.016, landscape, 1000, { distance: 1020, speed: 8 });
    expect(ghost.group.visible).toBe(true);
    const { x, z, height } = FJELL.at(1020);
    expect(Math.hypot(ghost.group.position.x - x, ghost.group.position.z - z)).toBeLessThan(1);
    expect(ghost.group.position.y).toBeCloseTo(height, 1);
    let masks = 0;
    let looks = 0;
    ghost.group.traverse((object) => {
      if (!(object instanceof Mesh)) return;
      expect(object.castShadow).toBe(false);
      const material = object.material as MeshBasicMaterial;
      expect(material.transparent).toBe(true);
      if (material.colorWrite) looks++;
      else masks++;
      if (object instanceof SkinnedMesh) expect(object.frustumCulled).toBe(false);
    });
    expect(masks).toBeGreaterThan(0);
    expect(masks + looks).toBeLessThan(35);
    ghost.dispose();
  });
});

import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { importGpx } from '../src/ride/gpx';
import { closeRide, type RideRecord, type RideSample } from '../src/ride/record';
import { Track, type Route } from '../src/ride/route';
import { BUILT_IN, FJELL } from '../src/ride/routes';
import { SectorRun, type SectorView } from '../src/ride/sectorRun';
import { SectorFinder, sectorsOf, sectorTimes, timeAt } from '../src/ride/sectors';
import { RideStore } from '../src/storage/rideStore';
import { track, tour } from './gpxFiles';

const PASS = BUILT_IN.find(({ id }) => id === 'wolkenpass')!;
const FLAT = BUILT_IN.find(({ id }) => id === 'auenrunde')!;

/** Gleichmäßig abgetastete Strecke mit diesem Höhenverlauf. */
function shaped(length: number, height: (at: number) => number, loop = false): Track {
  const count = Math.round(length / 20);
  const line = Array.from({ length: count + 1 }, (_, index) => index * 20);
  return new Track({ id: `form-${length}`, name: 'Form', theme: 'flach', loop, length, heights: line.map(height), xs: line, zs: line.map(() => 0), createdAt: 1 });
}

/** Fahrt mit einem Messpunkt je Sekunde; speed = Tempo an einer Stelle, m/s. */
function ride(route: Route, id: string, speed: (distance: number) => number, until: number, extra: Partial<RideRecord> = {}): RideRecord {
  const samples: RideSample[] = [];
  for (let [distance, seconds] = [0, 0]; distance < until; ) {
    distance = Math.min(until, distance + speed(distance));
    seconds++;
    samples.push({ t: 1_780_000_000 + seconds, seconds, distance, speed: 5, watts: 100, cadence: 80, grade: 0, height: 0, heartRate: null });
  }
  const summary = { seconds: samples.length, distance: until, ascent: 0, workKj: 1, averageWatts: 100, maxWatts: 100, averageSpeed: 1, maxSpeed: 1, averageCadence: 80, maxCadence: 80, averageHeartRate: null, maxHeartRate: null };
  return { id, state: 'done', demo: false, course: route.name, courseId: route.id, startedAt: 1_780_000_000_000, endedAt: 1_780_000_000_000 + samples.length * 1000, events: [], summary, snapshot: null, samples, ...extra };
}
const finderOf = (...records: RideRecord[]): SectorFinder => new SectorFinder({ list: async () => records, load: async (id) => records.find((record) => record.id === id) ?? null });

describe('Segmente einer Strecke', () => {
  it('liegen geordnet, ohne Überschneidung und mit Abstand zu Start und Ziel', () => {
    const long = shaped(120_000, (at) => 100 + 30 * Math.sin(at / 2500));
    for (const route of [...BUILT_IN, long, shaped(6000, () => 5)]) {
      const sectors = sectorsOf(route);
      expect(sectors.length).toBeGreaterThan(0);
      expect(sectors.length).toBeLessThan(45);
      let before = 99;
      for (const { from, to } of sectors) {
        expect(from).toBeGreaterThanOrEqual(before);
        expect(to - from).toBeGreaterThanOrEqual(300);
        before = to;
      }
      expect(before).toBeLessThan(route.length);
      expect(new Set(sectors.map(({ id }) => id)).size).toBe(sectors.length);
    }
  });

  it('finden den Anstieg der Fjellrunde und teilen den langen Pass', () => {
    const [climb] = sectorsOf(FJELL);
    expect(climb).toMatchObject({ name: 'Anstieg 1', kind: 'climb' });
    expect(climb!.from).toBeGreaterThan(700);
    expect(climb!.to).toBeLessThan(2400);
    expect(climb!.grade).toBeGreaterThan(0.035);
    expect(sectorsOf(PASS).map(({ kind }) => kind)).toEqual(['climb', 'climb', 'climb']);
    expect(sectorsOf(FLAT).map(({ kind }) => kind)).toEqual(['stretch', 'stretch', 'stretch']);
  });

  it('kleine Senken teilen einen Anstieg nicht, Abfahrten bekommen keinen Abschnitt', () => {
    const dip = shaped(3000, (at) => (at < 1000 ? at * 0.05 : at < 1100 ? 50 - (at - 1000) * 0.03 : 47 + (at - 1100) * 0.05));
    expect(sectorsOf(dip)).toHaveLength(1);
    expect(sectorsOf(shaped(9000, (at) => 500 - at * 0.05))).toEqual([]);
    expect(sectorsOf(shaped(300, () => 0))).toEqual([]);
    expect(sectorsOf(shaped(2000, () => 0))).toHaveLength(1);
  });

  it('auch importierte Touren haben welche, nach dem Neuladen dieselben', () => {
    const { data } = importGpx(new TextEncoder().encode(track(tour(12))), 'x.gpx', 'gpx-test', 1);
    const sectors = sectorsOf(new Track(data));
    expect(sectors.length).toBeGreaterThan(0);
    expect(sectorsOf(new Track(structuredClone(data)))).toEqual(sectors);
  });
});

describe('Zeiten aus gespeicherten Fahrten', () => {
  const [climb, flat] = sectorsOf(FJELL);

  it('stimmen auf Bruchteile, Halbes und Lückenhaftes fehlt', () => {
    const { samples } = ride(FJELL, 'a', () => 7, 3000);
    const times = sectorTimes(FJELL, samples);
    expect(times.get(climb!.id)!.seconds).toBeCloseTo((climb!.to - climb!.from) / 7, 6);
    expect(timeAt(times.get(climb!.id)!, 700)).toBeCloseTo(100, 6);
    expect(times.has(flat!.id)).toBe(false);
    const gap = samples.filter(({ distance }) => distance < 1500 || distance > 1650);
    expect(sectorTimes(FJELL, gap).has(climb!.id)).toBe(false);
    expect(sectorTimes(FJELL, []).size).toBe(0);
  });

  it('auf Runden zählt die schnellste', () => {
    const { samples } = ride(FJELL, 'a', (at) => (at < FJELL.length ? 6 : at < FJELL.length * 2 ? 9 : 5), FJELL.length * 3);
    expect(sectorTimes(FJELL, samples).get(climb!.id)).toMatchObject({ count: 3 });
    expect(sectorTimes(FJELL, samples).get(climb!.id)!.seconds).toBeCloseTo((climb!.to - climb!.from) / 9, 6);
  });

  it('die Bestzeit nimmt alte und abgebrochene Fahrten, nie Demo, offene, fremde und solche mit Windschatten', async () => {
    const { courseId: _, ...old } = ride(FJELL, 'alt', () => 6, 5200, { startedAt: 5 });
    const pacers = { watts: [200], draft: true, sheltered: 60 };
    const finder = finderOf(
      old,
      ride(FJELL, 'halb', () => 7, 2500, { startedAt: 7 }),
      ride(FJELL, 'demo', () => 12, 5200, { demo: true }),
      ride(FJELL, 'offen', () => 12, 5200, { state: 'active' }),
      ride(PASS, 'pass', () => 12, 5200),
      ride(FJELL, 'schatten', () => 11, 5200, { pacers }),
      ride(FJELL, 'frei', () => 5, 5200, { pacers: { ...pacers, draft: false } }),
    );
    const bests = await finder.bests(FJELL, false);
    expect(bests.get(climb!.id)!.startedAt).toBe(7);
    expect(bests.get(flat!.id)!.startedAt).toBe(5);
    expect((await finder.bests(FJELL, false, 'halb')).get(climb!.id)!.startedAt).toBe(5);
    expect((await finder.bests(FJELL, true)).get(climb!.id)!.seconds).toBeCloseTo((climb!.to - climb!.from) / 11, 5);
  });

  it('eine Trainingsfahrt über den Wendepunkt hinaus zählt nur auf dem Hinweg', () => {
    const { samples } = ride(PASS, 'pendel', (at) => (at < PASS.length ? 5 : 15), PASS.length * 2);
    for (const { count } of sectorTimes(PASS, samples).values()) expect(count).toBe(1);
  });

  it('Fahrten aus der Zeit vor Tempomachern und Segmenten: Datenbank und Fahrt bleiben, wie sie sind', async () => {
    // Genau so, wie die bisherige App sie angelegt hat: Fassung 1, zwei Fächer, keine neuen Felder.
    const { samples, courseId: _, ...meta } = ride(FJELL, 'vorher', () => 7, 5200);
    await new Promise<void>((done, fail) => {
      const open = indexedDB.open('altbestand', 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('fahrten', { keyPath: 'id' });
        open.result.createObjectStore('messpunkte', { keyPath: ['rideId', 'index'] });
      };
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const change = open.result.transaction(['fahrten', 'messpunkte'], 'readwrite');
        change.objectStore('fahrten').put(meta);
        for (let index = 0; index * 60 < samples.length; index++) change.objectStore('messpunkte').put({ rideId: meta.id, index, samples: samples.slice(index * 60, index * 60 + 60) });
        change.oncomplete = () => (open.result.close(), done());
      };
    });
    const store = new RideStore('altbestand');
    const finder = new SectorFinder(store);
    expect((await finder.bests(FJELL, false)).get(climb!.id)!.seconds).toBeCloseTo((climb!.to - climb!.from) / 7, 6);
    expect(await store.load('vorher')).toEqual({ ...meta, samples });
    // Neue Fahrten liegen daneben, Löschen nimmt ihre Bestzeit mit.
    await store.saveRecord(ride(FJELL, 'neu', () => 9, 5200, { pacers: { watts: [150], draft: false, sheltered: 0 } }));
    expect((await finder.bests(FJELL, false)).get(climb!.id)!.seconds).toBeCloseTo((climb!.to - climb!.from) / 9, 6);
    await store.remove('neu');
    expect((await finder.bests(FJELL, false)).get(climb!.id)!.seconds).toBeCloseTo((climb!.to - climb!.from) / 7, 6);
  });
});

describe('Segmente in der Fahrt', () => {
  const [climb] = sectorsOf(FJELL);
  /** Fährt mit 60 Bildern je Sekunde und sammelt, was angezeigt wird. */
  function drive(run: SectorRun, speed: number, from: number, to: number, seconds = 0): { views: SectorView[]; seconds: number } {
    const views: SectorView[] = [];
    for (let distance = from; distance <= to; distance += speed / 60, seconds += 1 / 60) {
      run.update(distance, seconds);
      const view = run.view(distance, seconds, speed);
      if (view) views.push(view);
    }
    return { views, seconds };
  }

  it('Ankündigung, laufende Zeit mit Vorsprung, Ergebnis', async () => {
    const run = new SectorRun(FJELL, true);
    run.learn(await finderOf(ride(FJELL, 'a', () => 7, 5200)).bests(FJELL, false));
    const { views } = drive(run, 8, 0, 2700);
    const [soon, running, done] = (['soon', 'run', 'done'] as const).map((phase) => views.filter((view) => view.phase === phase));
    expect(soon![0]).toMatchObject({ sector: climb, best: expect.closeTo(200, 0) });
    expect((soon![0] as { meters: number }).meters).toBeCloseTo(200, -1);
    const middle = running![running!.length >> 1] as Extract<SectorView, { phase: 'run' }>;
    expect(middle.share).toBeCloseTo(0.5, 1);
    expect(middle.gain).toBeCloseTo(100 - 87.5, 0);
    expect(done![0]).toMatchObject({ counts: true, best: expect.closeTo(200, 0), gain: expect.closeTo(25, 0), seconds: expect.closeTo(175, 0) });
    expect(done!.length / 60).toBeCloseTo(9, 0);
  });

  it('in der nächsten Runde gilt die neue Bestzeit, auch wenn alte erst später gefunden werden', () => {
    const run = new SectorRun(FJELL, true);
    const first = drive(run, 8, 0, FJELL.length);
    expect(first.views.find(({ phase }) => phase === 'done')).toMatchObject({ gain: null, best: null });
    run.learn(new Map([[climb!.id, { seconds: 999, places: [0, 1400], times: [0, 999], startedAt: 1 }]]));
    const { views } = drive(run, 7, FJELL.length, FJELL.length + 2400, first.seconds);
    expect(views.find(({ phase, sector }) => phase === 'done' && sector === climb)).toMatchObject({ gain: expect.closeTo(-25, 0) });
  });

  it('die Demo vergleicht, setzt aber keine Bestzeit', () => {
    const run = new SectorRun(FJELL, false);
    const { seconds } = drive(run, 8, 0, FJELL.length);
    const { views } = drive(run, 7, FJELL.length, FJELL.length + 2400, seconds);
    expect(views.find(({ phase, sector }) => phase === 'done' && sector === climb)).toMatchObject({ gain: null, counts: false });
  });

  it('eine fortgesetzte Fahrt behält ihre laufende Zeit, ein übersprungenes Stück macht sie ungültig', () => {
    const { samples } = ride(FJELL, 'a', () => 7, 1505);
    const run = new SectorRun(FJELL, true);
    for (const { distance, seconds } of samples) run.update(distance, seconds);
    const { distance, seconds } = samples.at(-1)!;
    const { views } = drive(run, 7, distance, 2400, seconds);
    expect(views.find(({ phase }) => phase === 'done')).toMatchObject({ seconds: expect.closeTo((climb!.to - climb!.from) / 7, 0) });
    const jumped = new SectorRun(FJELL, true);
    jumped.update(800, 100);
    jumped.update(900, 110);
    jumped.update(1500, 111);
    expect(jumped.view(1500, 111, 7)).toBeNull();
  });

  it('live und aus der Aufzeichnung kommt dieselbe Zeit heraus', () => {
    const speed = (at: number): number => 6 + 3 * Math.sin(at / 200);
    const run = new SectorRun(FJELL, true);
    const samples: RideSample[] = [];
    let live = 0;
    for (let [step, distance] = [1, 0]; distance < 2400; step++) {
      distance += speed(distance) / 50;
      run.update(distance, step / 50);
      if (step % 50 === 0) samples.push({ ...ride(FJELL, 'x', () => 5, 5).samples[0]!, seconds: step / 50, distance });
      const view = run.view(distance, step / 50, 7);
      if (view?.phase === 'done') live = view.seconds;
    }
    expect(Math.abs(sectorTimes(FJELL, samples).get(climb!.id)!.seconds - live)).toBeLessThan(0.05);
  });
});

it('eine beendete Fahrt behält ihre Angaben', () => {
  const record = ride(FJELL, 'a', () => 7, 100, { pacers: { watts: [100], draft: true, sheltered: 1 } });
  expect(closeRide(record)).toEqual(record);
});

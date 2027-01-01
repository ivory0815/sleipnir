import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestPersistence } from '../src/lib/persistence';
import { closeRide, segmentsOf, type RideMeta } from '../src/ride/record';
import { CHUNK_SIZE, type RideSink, type SampleChunk } from '../src/ride/rideRecorder';
import { RideStore } from '../src/storage/rideStore';
import { createRecordedRide, RIDING, rideWithPause, START } from './recordedRide';

let store: RideStore;
let databases = 0;
beforeEach(() => {
  store = new RideStore(`test-${databases++}`);
});

const memory: RideSink = { save: async () => {} };

describe('Aufzeichnung', () => {
  it('nimmt jede Sekunde genau einen Messpunkt mit allen Werten auf', () => {
    const { recorder, run, session } = createRecordedRide(memory);
    run(120);
    const { samples, events, summary, startedAt } = recorder.finish();
    expect(startedAt).toBe(START);
    expect(samples.map(({ t }) => t)).toEqual(Array.from({ length: 121 }, (_, index) => Math.floor(START / 1000) + index));
    expect(events).toEqual([{ t: START, type: 'start' }, { t: START + 120_000, type: 'stop' }]);
    expect(samples[60]).toMatchObject({ cadence: 80, heartRate: 130 });
    expect(samples[60]!.watts).toBeCloseTo(session.watts, 0);
    expect(samples.at(-1)!.distance).toBeCloseTo(summary.distance, 1);
    expect(samples.at(-1)!.height).toBeCloseTo(session.course.heightAt(summary.distance), 1);
  });

  it('mittelt die Leistung je Messpunkt, sodass die Arbeit stimmt', () => {
    const { recorder, run, session } = createRecordedRide(memory);
    session.mode = 'erg';
    for (let index = 0; index < 60; index++) {
      session.targetWatts = index % 2 === 0 ? 100 : 300;
      run(0.7);
    }
    const { samples, summary } = recorder.finish();
    const joules = samples.reduce((sum, { watts, seconds }, index) => sum + watts * (seconds - (samples[index - 1]?.seconds ?? 0)), 0);
    expect(joules / 1000).toBeCloseTo(summary.workKj, 0);
    expect(summary.maxWatts).toBe(300);
  });

  it('hält Pausen als Ereignisse fest und zeichnet darin nichts auf', () => {
    const record = rideWithPause().recorder.finish();
    expect(record.events.map(({ t, type }) => [Math.round((t - START) / 1000), type])).toEqual([
      [0, 'start'], [90, 'stop'], [150, 'start'], [210, 'stop'],
    ]);
    expect(record.samples.filter(({ t }) => t * 1000 > START + 91_000 && t * 1000 < START + 149_000)).toEqual([]);
    const segments = segmentsOf(record);
    expect(segments.map(({ samples }) => samples.length).reduce((a, b) => a + b)).toBe(record.samples.length);
    expect(record.summary.seconds).toBeCloseTo(150, 0);
    expect(record.samples.at(-1)!.heartRate).toBeNull();
  });

  it('behandelt eine verdeckte Seite wie eine Pause, sehr kurze Aussetzer nicht', () => {
    const { recorder, run, session, clock, pass, frame } = createRecordedRide(memory);
    run(10);
    session.suspend(clock.now);
    pass(300_000);
    frame();
    run(10);
    session.suspend(clock.now);
    pass(300);
    frame();
    run(10);
    const { events, summary } = recorder.finish();
    expect(events).toHaveLength(4);
    expect(events[2]!.t - events[1]!.t).toBeCloseTo(300_000, -3);
    expect(summary.seconds).toBeCloseTo(30, 0);
  });

  it('bleibt bei gestellter Uhr lückenlos und aufsteigend', () => {
    const { recorder, run, session, clock } = createRecordedRide(memory);
    run(20);
    clock.wall -= 3_600_000;
    run(20);
    session.pause();
    run(2);
    session.resume();
    run(20);
    const { samples, events } = recorder.finish();
    samples.slice(1).forEach(({ t }, index) => expect(t).toBeGreaterThan(samples[index]!.t));
    events.slice(1).forEach(({ t }, index) => expect(t).toBeGreaterThanOrEqual(events[index]!.t));
  });

  it('schreibt während der Fahrt nur den angefangenen Block', async () => {
    const saves: { meta: RideMeta; chunks: SampleChunk[] }[] = [];
    const ride = createRecordedRide({ save: async (meta, chunks) => void saves.push({ meta, chunks }) });
    for (let second = 0; second < 150; second++) {
      ride.run(1);
      await ride.recorder.flush();
    }
    const last = saves.at(-1)!;
    expect(last.chunks.map(({ index }) => index)).toEqual([2]);
    expect(last.meta).toMatchObject({ state: 'active' });
    expect(Math.max(...saves.map(({ chunks }) => chunks.length))).toBeLessThanOrEqual(2);
    expect(CHUNK_SIZE).toBe(60);
  });

  it('versucht nach einem Fehler weiter zu speichern und verliert nichts', async () => {
    let broken = false;
    const ride = createRecordedRide({
      save: (meta, chunks) => (broken ? Promise.reject(new Error('Speicher voll')) : store.save(meta, chunks)),
    });
    ride.run(70);
    await ride.recorder.flush();
    broken = true;
    for (let second = 0; second < 80; second++) {
      ride.run(1);
      await ride.recorder.flush();
    }
    expect(ride.recorder.problem).toContain('Speicher voll');
    expect(ride.problems).toHaveLength(1);
    const record = ride.recorder.finish();
    expect(await ride.recorder.store()).toBe(false);
    // Der Export braucht die Datenbank nicht.
    expect(record.samples).toHaveLength(151);
    broken = false;
    expect(await ride.recorder.store()).toBe(true);
    expect(await store.load(record.id)).toEqual(record);
  });

  it('legt für eine Fahrt ohne Bewegung nichts an', async () => {
    const save = vi.fn(async () => {});
    const { recorder, run } = createRecordedRide({ save });
    run(10, { cadence: null, heartRate: null, connected: true });
    recorder.finish();
    expect(recorder.empty).toBe(true);
    expect(await recorder.store()).toBe(true);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('Wiederherstellung', () => {
  /** Fährt, sichert und "stürzt ab": finish() wird nie aufgerufen. */
  async function crash() {
    const ride = createRecordedRide(store);
    ride.session.targetWatts = 190;
    for (let second = 0; second < 100; second++) {
      ride.run(1);
      await ride.recorder.flush();
    }
    const before = ride.session.summary();
    const [meta] = await store.list();
    return { before, meta: meta!, record: (await store.load(meta!.id))! };
  }

  it('hat nach einem Absturz alles bis auf höchstens gut eine Sekunde', async () => {
    const { before, meta, record } = await crash();
    expect(meta.state).toBe('active');
    expect(before.seconds - record.summary.seconds).toBeLessThan(1.1);
    expect(record.samples.length).toBeGreaterThanOrEqual(100);
    // Der Kopf darf dem letzten Messpunkt um weniger als eine Sekunde voraus sein.
    expect(record.summary.distance - record.samples.at(-1)!.distance).toBeLessThan(record.samples.at(-1)!.speed);
  });

  it('setzt die Fahrt mit allen Zählerständen fort', async () => {
    const { record } = await crash();
    const later = record.endedAt + 600_000;
    const ride = createRecordedRide(store, { previous: record, wall: later });
    expect(ride.session.targetWatts).toBe(190);
    expect(ride.session.speed).toBeLessThan(0.5);
    ride.run(50, { ...RIDING, cadence: 90 });
    const after = ride.recorder.finish();
    expect(await ride.recorder.store()).toBe(true);
    expect(after.id).toBe(record.id);
    expect(after.startedAt).toBe(record.startedAt);
    expect(after.summary.seconds).toBeCloseTo(record.summary.seconds + 50, 0);
    expect(after.summary.distance).toBeGreaterThan(record.summary.distance);
    expect(after.summary.maxCadence).toBe(90);
    expect(after.events.map(({ type }) => type)).toEqual(['start', 'stop', 'start', 'stop']);
    expect(after.events[2]!.t).toBe(later);
    expect(after.samples.slice(0, record.samples.length)).toEqual(record.samples);
    expect(await store.list()).toHaveLength(1);
    expect(await store.load(record.id)).toEqual(after);
  });

  it('kann eine offene Fahrt als beendet speichern', async () => {
    const { record } = await crash();
    const closed = closeRide(record);
    expect(closed).toMatchObject({ state: 'done', snapshot: null });
    expect(closed.events.at(-1)).toEqual({ t: record.endedAt, type: 'stop' });
    await store.saveRecord(closed);
    expect(await store.load(record.id)).toEqual(closed);
  });

  it('verwirft eine Fahrt vollständig, andere bleiben', async () => {
    const { record } = await crash();
    const other = rideWithPause(store).recorder.finish();
    await store.saveRecord(other);
    await store.remove(record.id);
    expect(await store.load(record.id)).toBeNull();
    expect((await store.list()).map(({ id }) => id)).toEqual([other.id]);
    expect(await store.load(other.id)).toEqual(other);
  });
});

describe('Datenbank', () => {
  it('verbindet sich nach einer verlorenen Verbindung neu', async () => {
    const record = rideWithPause().recorder.finish();
    await store.saveRecord(record);
    const { connection } = (store as unknown as { database: { connection: Promise<IDBDatabase> } }).database;
    (await connection).close();
    expect(await store.load(record.id)).toEqual(record);
  });

  it('meldet einen Speicher, der nicht antwortet, statt ewig zu warten', async () => {
    const open = vi.spyOn(indexedDB, 'open').mockImplementation(() => ({}) as IDBOpenDBRequest);
    try {
      await expect(new RideStore('stumm', 20).list()).rejects.toThrow('antwortet nicht');
      expect(open).toHaveBeenCalledTimes(2);
    } finally {
      open.mockRestore();
    }
  });
});

describe('Dauerhaftes Speichern', () => {
  it('meldet genau, was der Browser sagt', async () => {
    const ask = async (storage: Parameters<typeof requestPersistence>[0]) => (await requestPersistence(storage)).state;
    expect(await ask({})).toBe('unsupported');
    expect(await ask({ persist: async () => true })).toBe('granted');
    expect(await ask({ persist: async () => false, persisted: async () => false })).toBe('denied');
    expect(await ask({ persist: async () => Promise.reject(new Error('nein')) })).toBe('error');
    const persist = vi.fn(async () => false);
    expect(await ask({ persist, persisted: async () => true })).toBe('granted');
    expect(persist).not.toHaveBeenCalled();
  });
});

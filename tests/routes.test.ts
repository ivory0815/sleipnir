import { fed } from './feed';
import 'fake-indexeddb/auto';
import { beforeAll, describe, expect, it } from 'vitest';
import { rideScene } from '../src/audio/mix';
import { createBackup, parseBackup } from '../src/export/backup';
import { createFit } from '../src/export/fit';
import { createTcx } from '../src/export/tcx';
import { importGpx } from '../src/ride/gpx';
import { Track, type Route } from '../src/ride/route';
import { RouteLibrary } from '../src/ride/routeLibrary';
import { BUILT_IN } from '../src/ride/routes';
import { RideRecorder } from '../src/ride/rideRecorder';
import { RideSession } from '../src/ride/session';
import { BRIDGE_AT } from '../src/erfunden/fjell';
import { beside } from '../src/erfunden/gelaende';
import { ErfundeneWelt } from '../src/erfunden/welt';
import { RealRoad } from '../src/real/road';
import { BLOCK, BLOCK_TILES, HORIZON, SIDE } from '../src/real/types';
import type { ComicBlock } from '../src/scene/comic/bauer';
import { DEFAULT_SETTINGS, parseSettings } from '../src/settings';
import { RideStore } from '../src/storage/rideStore';
import { RouteStore } from '../src/storage/routeStore';
import { Abschnitt, NOTHING_WRONG } from './erfundeneWelt';
import { tour, track } from './gpxFiles';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
const load = (text: string): Track => new Track(importGpx(encode(text), 'x.gpx', 'gpx-test', 1).data);
const tracks = BUILT_IN.filter((route) => route instanceof Track);
const imported = load(track(tour(6, { climb: 120, jitter: 3 }), 'Import'));

describe('Eingebaute Strecken', () => {
  it('bieten flach, hügelig und Berg neben der Fjellrunde', () => {
    const facts = Object.fromEntries(BUILT_IN.map((route) => [route.id, route]));
    expect(Object.keys(facts)).toEqual(['fjellrunde', 'auenrunde', 'huegelland', 'wolkenpass']);
    const steepest = (route: Route): number => Math.max(...Array.from({ length: Math.floor(route.length / 10) }, (_, index) => Math.abs(route.gradeAt(index * 10))));
    expect(steepest(facts['auenrunde']!)).toBeLessThan(0.015);
    expect(steepest(facts['huegelland']!)).toBeGreaterThan(0.04);
    expect(facts['wolkenpass']!.ascent).toBeGreaterThan(500);
    expect(facts['wolkenpass']!.loop).toBe(false);
    for (const route of BUILT_IN) expect(steepest(route)).toBeLessThan(0.1);
    const looks = tracks.map((route) => new Set((route as Track).sections.map(({ kind }) => kind)));
    for (const [index, look] of looks.entries()) for (const other of looks.slice(index + 1)) expect([...look].filter((kind) => other.has(kind))).toEqual([]);
  });
});

describe.each([...BUILT_IN.map((route) => [route.name, route] as const), ['GPX', imported] as const])('Fahrt auf %s', (_name, route) => {
  const riding = { cadence: 80, heartRate: 130, connected: true };

  it('bis zum Ende, FIT und TCX', () => {
    const session = new RideSession(route, DEFAULT_SETTINGS);
    session.targetWatts = 180;
    let wall = Date.UTC(2026, 5, 1, 10);
    const recorder = new RideRecorder(session, { save: async () => {} }, { demo: false, clock: () => wall });
    for (let now = 0; now < 5_400_000 && !session.finished && session.position < route.length * 1.3; now += 100, wall += 100) {
      session.advance(now, fed(session, riding));
      recorder.tick(now, fed(session, riding));
    }
    if (!route.loop) {
      expect(session.finished).toBe(true);
      expect(session.position).toBe(route.length);
      expect(Math.abs(session.summary().ascent - route.ascent)).toBeLessThan(route.ascent * 0.03 + 2);
    }
    const record = recorder.finish();
    expect(record.courseId).toBe(route.id);
    expect(record.summary.distance).toBeCloseTo(record.samples.at(-1)!.distance, 0);
    expect(createFit(record).length).toBeGreaterThan(5000);
    expect(createTcx(record)).toContain('<AltitudeMeters>');
    expect(rideScene(8, 80, 100, { birds: 0.5, brook: 0 }).levels.brook).toBe(0);
  });
});

describe('Ziel einer Strecke von A nach B', () => {
  it('hält genau dort, endgültig und auch nach dem Wiederherstellen', () => {
    const session = new RideSession(imported, DEFAULT_SETTINGS);
    const input = { cadence: 90, heartRate: null, connected: true };
    let now = 0;
    for (; !session.finished && now < 4e6; now += 100) session.advance(now, fed(session, input));
    const { seconds } = session.summary();
    session.pause();
    session.resume();
    for (let step = 0; step < 100; step++) session.advance((now += 100), fed(session, input));
    expect(session.running).toBe(false);
    expect(session.watts).toBe(0);
    expect(session.summary()).toMatchObject({ seconds, distance: imported.length });
    expect(new RideSession(imported, DEFAULT_SETTINGS, session.snapshot()).finished).toBe(true);
  });
});

describe('Importierte Strecken', () => {
  it('bleiben gespeichert, lassen sich löschen und finden', async () => {
    const store = new RouteStore('strecken-test');
    const library = new RouteLibrary(store);
    await library.load();
    const bytes = encode(track(tour(5), 'Hausrunde'));
    const { route } = await library.importFile(bytes, 'a.gpx', 10);
    expect(await library.importFile(bytes, 'b.gpx', 11)).toMatchObject({ route: { id: route.id }, notes: ['Diese Datei war schon importiert.'] });
    const again = new RouteLibrary(store);
    expect(again.chosen(route.id).id).toBe('fjellrunde');
    await again.load();
    expect(again.chosen(route.id).name).toBe('Hausrunde');
    expect((again.find(route.id) as Track).data).toEqual(route.data);
    expect(again.find(undefined)!.id).toBe('fjellrunde');
    await again.remove(again.find(route.id)!);
    expect(again.find(route.id)).toBeNull();
    expect(await store.list()).toEqual([]);
  });

  it('lassen sich auch fahren, wenn das Speichern scheitert', async () => {
    const fail = async (): Promise<never> => {
      throw new Error('voll');
    };
    const library = new RouteLibrary({ save: fail, list: fail, remove: fail });
    await library.load();
    expect(library.problem).toContain('voll');
    const { route, notes } = await library.importFile(encode(track(tour(5))), 'a.gpx', 1);
    expect(notes.join()).toContain('voll');
    expect(library.chosen(route.id)).toBe(route);
  });

  it('stehen im Backup, ältere Backups und kaputte Einträge stören nicht', () => {
    const text = createBackup([], DEFAULT_SETTINGS, 5, [imported.data]);
    expect(parseBackup(text)).toMatchObject({ routes: [imported.data], damagedRoutes: 0 });
    const data = JSON.parse(text) as { routes?: unknown[] };
    data.routes!.push({ id: 'gpx-x' }, null);
    expect(parseBackup(JSON.stringify(data))).toMatchObject({ routes: [imported.data], damagedRoutes: 2 });
    delete data.routes;
    expect(parseBackup(JSON.stringify(data)).routes).toEqual([]);
  });

  it('Kennung der Strecke übersteht Speicher, Backup und Einstellungen', async () => {
    const session = new RideSession(imported, DEFAULT_SETTINGS);
    const store = new RideStore('fahrt-mit-strecke');
    const recorder = new RideRecorder(session, store, { demo: false });
    for (let now = 0; now < 5000; now += 100) {
      session.advance(now, fed(session, { cadence: 80, heartRate: null, connected: true }));
      recorder.tick(now, fed(session, { cadence: 80, heartRate: null, connected: true }));
    }
    await recorder.flush();
    const [ride] = await store.list();
    expect(ride).toMatchObject({ state: 'active', courseId: 'gpx-test' });
    const record = (await store.load(ride!.id))!;
    expect(parseBackup(createBackup([record], DEFAULT_SETTINGS, Date.now())).rides[0]!.courseId).toBe('gpx-test');
    expect(parseSettings(JSON.stringify({ course: 'gpx-test' })).course).toBe('gpx-test');
    expect(parseSettings('{}').course).toBe('fjellrunde');
  });
});

describe.each([...BUILT_IN.map((route) => [route.name, route] as const), ['GPX', imported] as const])('3D-Welt aus Blöcken: %s', (_name, route) => {
  const world = new Abschnitt(route);
  let drawn: ComicBlock[];
  beforeAll(async () => void (drawn = await world.drawn('mittel')), 120_000);

  it('Fahrbahn und Boden daneben sind eben, Wasser bleibt in seinem Bett', () => {
    expect(world.audit()).toMatchObject(NOTHING_WRONG);
  });

  it('Boden liegt überall auf Höhe der Fahrbahn, auch an den Nähten', () => {
    const { path } = world.piece;
    for (let along = 2; along < route.length - 2; along += 7) {
      if (path.bridge[Math.round(along / path.step)] || (route.id === 'fjellrunde' && Math.abs(along - BRIDGE_AT) < 16)) continue;
      const point = route.at(along);
      for (const side of [-3.1, 0, 3.1]) {
        const { x, z } = beside(point, side);
        expect(Math.abs(world.ground.at(x, z) - point.height), `${along} m, ${side} m`).toBeLessThan(0.12);
      }
    }
  });

  it('Dinge stehen auf dem sichtbaren Boden, nichts steht auf der Straße', () => {
    const wrong: string[] = [];
    for (const { art, x, y, z } of world.blocks.flatMap(({ bauten = [] }) => bauten)) {
      if (art === 'ballon' || art === 'zaun' || art === 'steg' || art === 'tor') continue;
      if (Math.abs(y - world.ground.at(x, z)) > 0.15) wrong.push(`${art} schwebt bei ${x}/${z}`);
    }
    for (const { foot, floor, ring } of world.blocks.flatMap(({ houses }) => houses)) {
      const under = ring.map(([x, z]) => world.ground.at(x, z)).filter((height) => !Number.isNaN(height));
      if (Math.min(...under) < foot - 0.1) wrong.push(`Haus schwebt bei ${ring[0]}`);
      if (Math.max(...under) > floor! + 0.4) wrong.push(`Haus steckt im Hang bei ${ring[0]}`);
    }
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(world.obstacles(drawn)).toEqual([]);
  }, 60_000);

  it('Gras und Blumen wachsen nicht auf der Fahrbahn', async () => {
    const wrong: string[] = [];
    let count = 0;
    // Ein eigenes Netz hat das Gras nur auf Hoch.
    for (const { bx, bz, netze } of await new Abschnitt(route, 0, 1500).drawn('hoch')) for (const { art, netz } of netze) {
      if (art !== 'gras') continue;
      const list = netz.attributes[0]!.array;
      for (let i = 0; i < list.length; i += 3 * 37) {
        count++;
        const [x, z] = [list[i]! + bx * BLOCK, list[i + 2]! + bz * BLOCK];
        if (world.land(x, z).road < 2.9) wrong.push(`${x.toFixed(1)}/${z.toFixed(1)}`);
      }
    }
    expect(count).toBeGreaterThan(300);
    expect(wrong.slice(0, 10)).toEqual([]);
  }, 60_000);

  it('ist bis hinter den Horizont da: jeder Block und jede Kachel in Sichtweite', () => {
    const known = new Set(world.welt.head.blocks.map(String));
    for (let along = 0; along < Math.min(route.length, 3000); along += 200) {
      const point = route.at(along);
      for (let angle = 0; angle < 6.28; angle += 0.3) {
        const [x, z] = [point.x + Math.cos(angle) * HORIZON, point.z + Math.sin(angle) * HORIZON];
        const [bx, bz] = [Math.floor(x / BLOCK), Math.floor(z / BLOCK)];
        expect(known.has(String([bx, bz]))).toBe(true);
        expect(world.block(bx, bz).tiles).toContain(Math.floor((z - bz * BLOCK) / SIDE) * BLOCK_TILES + Math.floor((x - bx * BLOCK) / SIDE));
      }
    }
  });
});

describe('Lange Touren', () => {
  const long = load(track(tour(100, { every: 25, climb: 500 })));

  it('100 km: Jeder Block kostet gleich viel und zählt ab seiner Ecke, egal wie weit draußen', async () => {
    const size = async (from: number): Promise<number> => {
      const own = new Abschnitt(long, from, from + 500);
      const drawn = await own.drawn('mittel');
      for (const { netze } of drawn) for (const { netz } of netze) for (const at of netz.center) expect(Math.abs(at)).toBeLessThan(BLOCK * 3);
      return drawn.reduce((sum, { netze }) => sum + netze.reduce((own, { netz }) => own + netz.index.length, 0), 0) / drawn.length;
    };
    const first = await size(1000);
    for (const from of [30_000, 60_000, 95_000]) expect(await size(from)).toBeLessThan(first * 2.5);
  }, 60_000);

  it('Runden laufen in der erfundenen Landschaft weiter, ohne Sprung am Start', () => {
    const round = BUILT_IN.find(({ id }) => id === 'auenrunde')!;
    const { head } = new ErfundeneWelt(round);
    const road = new RealRoad(head.path, head.length, head.loop, round);
    for (const lap of [1, 2, 7]) {
      const [before, after] = [road.at(round.length * lap - 0.5), road.at(round.length * lap + 0.5)];
      expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeCloseTo(1, 1);
      expect(Math.abs(after.height - before.height)).toBeLessThan(0.05);
    }
    // Hinter der letzten gerechneten Runde geht es vorn weiter, statt stehen zu bleiben.
    expect(road.at(head.length + 700).x).toBeCloseTo(road.at(700).x, 3);
  });
});

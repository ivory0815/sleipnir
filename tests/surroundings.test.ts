import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createBackup, parseBackup } from '../src/export/backup';
import { classify, insert, Path, Projection } from '../src/osm/classify';
import { Overpass, queryFor, type OverpassEnv } from '../src/osm/overpass';
import { checkTrack, importGpx } from '../src/ride/gpx';
import { Track, type TrackData } from '../src/ride/route';
import { RouteLibrary } from '../src/ride/routeLibrary';
import { cellCount, checkSurroundings, emptySurroundings, isComplete, isCurrent, planSide, thereAndBack, type Plan, type Surroundings } from '../src/ride/surroundings';
import { DEFAULT_SETTINGS } from '../src/settings';
import { RouteStore } from '../src/storage/routeStore';
import { courseForWorkout } from '../src/workout/course';
import { tour, track, type Place } from './gpxFiles';

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
/** Gerade nach Osten: links ist Norden, rechts ist Süden. Alle Orte sind erfunden. */
const straight = (length: number): Place[] => Array.from({ length: length / 20 + 1 }, (_, index) => ({ x: index * 20, y: 0, height: 500 + Math.sin(index / 9) * 6 }));
const load = (places: Place[]): TrackData => importGpx(encode(track(places)), 'x.gpx', 'gpx-test', 1).data;

/** Baut Antworten wie Overpass: x nach Osten, y nach Norden, m ab dem Start. */
let ids = 1000;
const answers = (data: TrackData) => {
  const projection = new Projection(data.origin!);
  const point = ([x, y]: readonly [number, number]) => projection.toEarth({ x, z: -y });
  const box = (x0: number, y0: number, x1: number, y1: number) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1], [x0, y0]] as const;
  return {
    area: (tags: object, ...size: [number, number, number, number]) => ({ type: 'way', id: 1, tags, geometry: box(...size).map(point) }),
    ring: (tags: object, outer: [number, number, number, number], inner: [number, number, number, number]) => ({
      type: 'relation', id: 2, tags: { type: 'multipolygon', ...tags },
      // Der äußere Rand kommt wie in echt in zwei Teilen.
      members: [{ role: 'outer', geometry: box(...outer).slice(0, 3).map(point) }, { role: 'outer', geometry: box(...outer).slice(2).map(point) }, { role: 'inner', geometry: box(...inner).map(point) }],
    }),
    line: (tags: object, ...points: [number, number][]) => ({ type: 'way', id: 3, tags, geometry: points.map(point) }),
    house: (x: number, y: number) => ({ type: 'way', id: 4, center: point([x, y]) }),
    /** Gebäude mit Umriss: Mitte, lange und kurze Seite in m, Richtung der langen Seite in Grad gegen den Uhrzeigersinn ab Osten. */
    building: (x: number, y: number, long: number, wide: number, degrees = 0, tags: object = {}) => {
      const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
      const corner = (u: number, v: number): [number, number] => [x + u * cos - v * sin, y + u * sin + v * cos];
      const [a, b] = [long / 2, wide / 2];
      return { type: 'way', id: ids++, tags: { building: 'yes', ...tags }, geometry: [corner(-a, -b), corner(a, -b), corner(a, b), corner(-a, b), corner(-a, -b)].map(point) };
    },
    road: (highway: string, points: [number, number][], tags: object = {}) => ({ type: 'way', id: ids++, tags: { highway, ...tags }, geometry: points.map(point) }),
    church: (x: number, y: number) => ({ type: 'way', id: 5, tags: { amenity: 'place_of_worship' }, center: point([x, y]) }),
  };
};
const read = (data: TrackData, elements: unknown[]): Surroundings => {
  const path = new Path(data);
  return insert(emptySurroundings(data.length), classify(elements, path, new Projection(data.origin!), 0, path.cells), data.length, 7);
};

describe('Karte lesen', () => {
  const data = load(straight(4000));
  const make = answers(data);

  it('ordnet Flächen nach Streckenmeter und Seite zu', () => {
    const { left, right } = read(data, [
      make.area({ landuse: 'forest', leaf_type: 'needleleaved' }, -100, 0, 1000, 600),
      make.area({ landuse: 'farmland' }, -100, -600, 2000, 0),
      make.area({ natural: 'water' }, 1000, 30, 2000, 400),
      make.area({ landuse: 'residential' }, 2000, -300, 3000, 300),
    ]);
    expect(left).toHaveLength(80);
    expect(left).toMatch(/^n{19,21}s{19,21}b{19,21}\.{19,21}$/);
    expect(right).toMatch(/^f{39,41}b{19,21}\.{19,21}$/);
  });

  it('kennt Löcher und nimmt bei Überlagerung die kleinere Fläche', () => {
    const { left } = read(data, [make.ring({ landuse: 'forest' }, [-100, -900, 5000, 900], [1000, -300, 2000, 300]), make.area({ landuse: 'meadow' }, 3000, -200, 3500, 200)]);
    expect(left).toMatch(/^w{19,21}\.{19,21}w{19,21}g{9,11}w{9,11}$/);
  });

  it('erkennt Orte auch ohne Fläche an den Häusern, einzelne Höfe bleiben einzeln', () => {
    const row = Array.from({ length: 40 }, (_, index) => make.house(1000 + index * 20, 25));
    const { left, right, spots } = read(data, [make.area({ landuse: 'farmland' }, -100, -900, 5000, 900), ...row, make.house(500, -30), make.house(520, 300)]);
    expect(left).toMatch(/^f{19,21}b{15,17}f+$/);
    expect(right).toMatch(/^f+$/);
    expect(spots.filter(({ kind, along }) => kind === 'haus' && along < 900)).toEqual([{ kind: 'haus', along: expect.closeTo(500, -2) as number, side: expect.closeTo(30, -0.5) as number }]);
  });

  it('findet Kirchen, Brücken nur über Wasser und Flüsse neben der Straße', () => {
    const { right, spots } = read(data, [
      make.church(1500, -60),
      make.line({ waterway: 'stream' }, [800, -200], [800, 200]),
      make.line({ highway: 'secondary', bridge: 'yes' }, [785, 0], [815, 0]),
      make.line({ waterway: 'stream' }, [2000, -200], [2000, 200]),
      make.line({ highway: 'secondary', bridge: 'yes' }, [2500, 0], [2540, 0]),
      make.line({ waterway: 'river' }, [3000, -50], [4000, -50]),
    ]);
    expect(spots).toEqual([
      { kind: 'bruecke', along: expect.closeTo(800, -1) as number, side: 0 },
      { kind: 'kirche', along: expect.closeTo(1500, -1.5) as number, side: 60 },
    ]);
    expect(right.slice(62)).toMatch(/^s+$/);
    expect(right.slice(0, 55)).not.toContain('s');
  });

  it('auf dem Rückweg derselben Straße sind die Seiten vertauscht', () => {
    const out = straight(3000);
    const both = load([...out, ...out.slice(0, -1).reverse()]);
    const { left, right } = read(both, [answers(both).area({ landuse: 'forest' }, -100, 0, 3100, 500)]);
    const half = left.length / 2;
    expect(left.slice(0, half - 2)).toMatch(/^w+$/);
    expect(left.slice(half + 2)).toMatch(/^\.+$/);
    expect(right.slice(half + 2)).toMatch(/^w+$/);
  });

  const plan = (elements: unknown[], from = data): Plan => read(from, elements).plan!;
  /** Höchstens so weit daneben. */
  const off = (rows: readonly (readonly number[])[], wanted: readonly (readonly number[])[]): number => {
    expect(rows).toHaveLength(wanted.length);
    return Math.max(...rows.flatMap((row, index) => row.map((value, column) => Math.abs(value - wanted[index]![column]!))));
  };

  it('stellt Häuser mit Abstand, Größe, Richtung und Art an ihren Streckenmeter', () => {
    const { buildings } = plan([
      make.building(500, 20, 12, 8, 2),
      make.building(800, -30, 14, 9, 30),
      make.building(1200, -25, 10, 8, 90, { building: 'barn' }),
      make.building(1500, 40, 25, 12, 90, { building: 'church' }),
      make.building(1800, 60, 60, 25, -2, { building: 'industrial' }),
      make.building(2100, 15, 6, 4, -2),
      // Zu weit weg, zu klein, nur ein Dach, auf der Straße
      make.building(2300, 130, 12, 8), make.building(2400, 20, 3, 3), make.building(2500, 20, 12, 8, 0, { building: 'roof' }), make.building(2600, 1, 12, 8),
    ]);
    // Links ist negativ, der Winkel zählt im Uhrzeigersinn.
    expect(off(buildings, [[500, -20, 178, 12, 8, 0], [800, 30, 150, 14, 9, 0], [1200, 25, 90, 10, 8, 2], [1500, -40, 90, 25, 12, 3], [1800, -60, 2, 60, 25, 4], [2100, -15, 2, 6, 4, 1]])).toBeLessThan(3);
    expect(buildings.map(([, , , , , kind]) => kind)).toEqual([0, 0, 2, 3, 4, 1]);
  });

  it('nimmt im dichten Ort die Häuser an der Straße zuerst und deckelt ihre Zahl', () => {
    const town = Array.from({ length: 6 }, (_, row) => Array.from({ length: 100 }, (_, index) => make.building(1000 + index * 10, 14 + row * 14, 9, 9))).flat();
    const own = plan(town);
    expect(own.buildings.length).toBeLessThan(110);
    expect(own.buildings.filter(([, side]) => side > -16).length).toBeGreaterThan(60);
    expect(own.buildings.filter(([, side]) => side < -50).length).toBeGreaterThan(10);
    expect(JSON.stringify(own).length).toBeLessThan(4000);
  });

  it('findet Einmündungen und Kreuzungen mit Seite und Winkel', () => {
    const { branches } = plan([
      // Die befahrene Straße, in der Karte 4 m neben der Aufzeichnung
      make.road('secondary', [[0, 4], [1000, 4], [2000, 4], [4000, 4]]),
      make.road('residential', [[600, 4], [600, 60], [620, 300]]),
      make.road('tertiary', [[900, -200], [1000, 4], [1100, 208]]),
      // Zerstückelt: Das erste Stück ist kürzer als der Abstand
      make.road('unclassified', [[1500, 4], [1500, -8]]), make.road('unclassified', [[1500, -8], [1500, -150]]),
      make.road('footway', [[1700, 4], [1700, 90]]), make.road('service', [[1750, 4], [1750, 90]]), make.road('track', [[1800, 4], [1800, 90]]),
    ]);
    expect(off(branches, [[600, -90, 55, 90], [1000, -64, 60, 90], [1000, 116, 60, 90], [1500, 90, 50, 90]])).toBeLessThan(6);
  });

  it('hält Überführungen, Parallelstraßen und die Tour selbst nicht für Abzweige', () => {
    expect(plan([
      make.road('primary', [[0, 0], [4000, 0]]),
      make.road('secondary', [[500, -200], [500, 200]], { bridge: 'yes' }),
      make.road('residential', [[1000, -200], [1000, 200]]), make.line({ highway: 'cycleway', bridge: 'yes' }, [980, 0], [1020, 0]),
      make.road('unclassified', [[1500, 20], [1700, 9], [2200, 9], [2500, 20], [3000, 14]]),
    ]).branches).toEqual([]);
  });

  it('biegt die Tour ab, geht die alte Straße geradeaus weiter, und auf dem Rückweg ist alles andersherum', () => {
    const turning = load([...straight(1000), ...Array.from({ length: 50 }, (_, index) => ({ x: 1000, y: (index + 1) * 20, height: 500 }))]);
    const { branches } = plan([answers(turning).road('secondary', [[0, 0], [1000, 0], [1500, 0]]), answers(turning).road('secondary', [[1000, 0], [1000, 1000]])], turning);
    expect(branches).toHaveLength(1);
    expect(Math.abs(branches[0]![0] - 990)).toBeLessThan(20);
    expect(branches[0]![1]).toBeGreaterThan(20);
    expect(branches[0]![1]).toBeLessThan(80);

    // Ebenso in flacheren Ecken, auch wenn die alte Straße bald endet.
    for (const degrees of [35, 60, 84, 110]) {
      const [cos, sin] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
      const bent = load([...straight(600), ...Array.from({ length: 20 }, (_, index) => ({ x: 600 + (index + 1) * 20 * cos, y: -(index + 1) * 20 * sin, height: 500 }))]);
      const own = plan([answers(bent).road('residential', [[0, 0], [600, 0]]), answers(bent).road('residential', [[600, 0], [653, 0]]), answers(bent).road('residential', [[600, 0], [600 + 400 * cos, -400 * sin]])], bent).branches;
      expect(own.length, `${degrees} Grad`).toBe(1);
      expect(Math.abs(own[0]![0] - 595), `${degrees} Grad`).toBeLessThan(25);
      expect(own[0]![1], `${degrees} Grad`).toBeLessThan(-15);
    }

    const out = straight(3000);
    const both = load([...out, ...out.slice(0, -1).reverse()]);
    const there = plan([answers(both).building(800, 25, 12, 8, 90), answers(both).road('tertiary', [[1200, 0], [1200, 200]])], both);
    expect(off(there.buildings, [[800, -25, 90, 12, 8, 0], [both.length - 800, 25, 90, 12, 8, 0]])).toBeLessThan(12);
    expect(off(there.branches, [[1200, -90, 60, 90], [both.length - 1200, 90, 60, 90]])).toBeLessThan(12);
  });

  it('übergeht Kaputtes', () => {
    expect(read(data, [null, 5, {}, { type: 'way', geometry: [null, { lat: 'x' }] }, { type: 'relation', tags: { landuse: 'forest' } }, { type: 'way', tags: { landuse: 'constructor' }, geometry: [{ lat: 1, lon: 1 }, { lat: 2, lon: 2 }] }]).left).toMatch(/^\.+$/);
  });
});

describe('Overpass abfragen', () => {
  const json = (body: unknown, status = 200, headers = {}): Response => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  /** Dienst, der der Reihe nach antwortet; die letzte Antwort gilt weiter. Zählt gleichzeitige Anfragen und Wartezeiten. */
  const service = (...replies: (() => Response)[]) => {
    const seen = { queries: [] as string[], waits: [] as number[], open: 0, most: 0 };
    const env: OverpassEnv = {
      url: 'http://app/overpass/api/interpreter',
      now: () => 99,
      wait: async (ms) => void seen.waits.push(ms),
      fetch: async (_url, init) => {
        seen.most = Math.max(seen.most, ++seen.open);
        await Promise.resolve();
        seen.queries.push(String(init!.body));
        expect(init).toMatchObject({ method: 'POST', credentials: 'omit', redirect: 'error' });
        seen.open--;
        return (replies[seen.queries.length - 1] ?? replies.at(-1)!)();
      },
    };
    return { seen, overpass: new Overpass(env) };
  };
  const long = load(tour(100, { every: 25, climb: 300 }));
  const short = load(straight(4000));
  const idle = (): AbortSignal => new AbortController().signal;
  const empty = (): Response => json({ elements: [] });

  it('100 km in Stücken, nacheinander und mit Pausen', async () => {
    const { seen, overpass } = service(empty);
    const shares: number[] = [];
    const { surroundings, complete, problem } = await overpass.load(long, idle(), (share) => shares.push(share));
    expect({ complete, problem }).toEqual({ complete: true, problem: null });
    expect(seen.queries.length).toBeGreaterThanOrEqual(12);
    expect(seen.queries.length).toBeLessThanOrEqual(14);
    expect(seen.most).toBe(1);
    expect(seen.waits).toEqual(Array(seen.queries.length - 1).fill(2000));
    for (const query of seen.queries) expect(query.length).toBeLessThan(40_000);
    expect(shares).toEqual([...shares].sort((a, b) => a - b));
    expect(checkSurroundings(surroundings, long.length)).toEqual(surroundings);
  });

  it('wartet bei 429 und 504 so lange wie verlangt und gibt dann auf, ohne Fertiges zu verlieren', async () => {
    const busy = service(() => json('voll', 429, { 'Retry-After': '30' }), () => json('<html>', 504), empty);
    expect((await busy.overpass.load(short, idle())).complete).toBe(true);
    expect(busy.seen.waits).toEqual([30_000, 40_000]);

    const full = service(empty, () => json('voll', 429));
    const { surroundings, complete, problem } = await full.overpass.load(long, idle());
    expect(full.seen.queries).toHaveLength(4);
    expect(complete).toBe(false);
    expect(problem).toMatchObject({ kind: 'busy' });
    expect(surroundings!.left).toMatch(/^\.+\?+$/);

    // Nachholen fragt nur den Rest ab.
    const later = service(empty);
    const rest = await later.overpass.load({ ...long, surroundings: surroundings! }, idle());
    expect(rest.complete).toBe(true);
    expect(later.seen.queries.length).toBeLessThan(13);
  });

  it('lädt zu einer Umgebung von früher Häuser und Abzweige nach und behält bei Störung die alte', async () => {
    const count = cellCount(short.length);
    const old: Surroundings = { left: 'w'.repeat(count), right: 'f'.repeat(count), spots: [{ kind: 'kirche', along: 900, side: 40 }], loadedAt: 1 };
    expect([isComplete(old), isCurrent(old)]).toEqual([true, false]);
    const down = service(() => json('x', 502));
    expect(await down.overpass.load({ ...short, surroundings: old }, idle())).toMatchObject({ surroundings: null, complete: false });
    const make = answers(short);
    const fresh = service(() => json({ elements: [make.building(500, 20, 12, 8), make.area({ landuse: 'forest' }, -100, -500, 5000, 500)] }));
    const { surroundings, complete } = await fresh.overpass.load({ ...short, surroundings: old }, idle());
    expect(complete).toBe(true);
    expect(surroundings).toMatchObject({ left: 'w'.repeat(count), right: 'w'.repeat(count), plan: { cells: '1'.repeat(count), branches: [] } });
    expect(surroundings!.plan!.buildings).toHaveLength(1);
    expect(surroundings!.spots.filter(({ kind }) => kind === 'kirche')).toEqual([]);
    expect(isCurrent(surroundings!)).toBe(true);
  });

  it('teilt zu große Stücke und lässt Unlösbares offen', async () => {
    const heavy = (): Response => json({ elements: [], remark: 'runtime error: Query timed out in "query" at line 3 after 50 seconds.' });
    const once = service(heavy, empty);
    expect((await once.overpass.load(short, idle())).complete).toBe(true);
    expect(once.seen.queries).toHaveLength(3);
    const never = service(heavy);
    expect(await never.overpass.load(short, idle())).toMatchObject({ surroundings: null, complete: false, problem: { kind: 'heavy' } });
    expect(never.seen.queries.length).toBeLessThan(8);
  });

  it('meldet fehlendes Netz, falsche Adresse und Abbruch auf Deutsch', async () => {
    const kinds: [() => Response, string, RegExp][] = [
      [() => { throw new TypeError('network'); }, 'offline', /nicht erreichbar/],
      [() => json('x', 502), 'offline', /nicht erreichbar/],
      [() => json('x', 404), 'missing', /kein Kartendienst/],
      [() => json('<!doctype html>'), 'missing', /kein Kartendienst/],
      [() => json('null'), 'missing', /kein Kartendienst/],
      [() => json('x', 400), 'server', /HTTP 400/],
    ];
    for (const [reply, kind, text] of kinds) {
      const result = await service(reply).overpass.load(short, idle());
      expect(result).toMatchObject({ surroundings: null, complete: false, problem: { kind } });
      expect(result.problem!.message).toMatch(text);
    }
    const controller = new AbortController();
    const { overpass, seen } = service(() => (controller.abort(), empty()));
    expect(await overpass.load(long, controller.signal)).toMatchObject({ complete: false, problem: { kind: 'aborted' } });
    expect(seen.queries).toHaveLength(1);
  });

  it('die Anfrage nennt nur Koordinaten und Kartenmerkmale', () => {
    const query = queryFor('47.10000,11.20000,47.10100,11.20100');
    expect(query).toContain('is_in(47.10000,11.20000)');
    expect(query).toContain('[out:json][timeout:50]');
    expect(query).not.toContain('gpx');
  });
});

describe('Umgebung speichern', () => {
  const data = load(tour(6, { climb: 60 }));
  const count = cellCount(data.length);
  const surroundings: Surroundings = { left: 'w'.repeat(count), right: 'f'.repeat(count), spots: [{ kind: 'kirche', along: 900, side: -40 }], loadedAt: 5 };
  const full: TrackData = { ...data, surroundings };

  it('übersteht Prüfung und Backup, Kaputtes kostet nur die Umgebung', () => {
    expect(data.origin).toEqual({ lat: 47.5, lon: 11, middle: expect.closeTo(47.5, 1) as number });
    expect(parseBackup(createBackup([], DEFAULT_SETTINGS, 5, [full])).routes).toEqual([full]);
    for (const change of [null, {}, { ...surroundings, left: 'w' }, { ...surroundings, right: 'x'.repeat(count) }, { ...surroundings, spots: [{ kind: 'kirche', along: -1, side: 0 }] }, { ...surroundings, spots: null }]) {
      expect(checkTrack({ ...full, surroundings: change })).toEqual(data);
    }
    const { origin: _, ...old } = data;
    expect(checkTrack({ ...old, origin: { lat: 200, lon: 1, middle: 2 } })).toEqual(old);
    expect(checkTrack(old)).toEqual(old);
  });

  it('prüft Häuser und Abzweige; sind sie kaputt, bleibt die übrige Umgebung', () => {
    const plan: Plan = { cells: '1'.repeat(count - 1) + '?', buildings: [[100, -20, 45, 12, 8, 0], [300, 30, 179, 14, 9, 3]], branches: [[500, -90, 55, 90]] };
    const own = { ...full, surroundings: { ...surroundings, plan } };
    expect(parseBackup(createBackup([], DEFAULT_SETTINGS, 5, [own])).routes).toEqual([own]);
    const broken: unknown[] = [
      null, {}, { ...plan, cells: '1' }, { ...plan, cells: 'x'.repeat(count) }, { ...plan, buildings: null }, { ...plan, buildings: [[100, -20, 45, 12, 8]] },
      { ...plan, buildings: [[300, 0, 0, 9, 9, 0], [100, 0, 0, 9, 9, 0]] }, { ...plan, buildings: [[100, -20, 45, 12, 8, 7]] }, { ...plan, buildings: [[100, NaN, 45, 12, 8, 0]] },
      { ...plan, branches: [[1e9, 0, 55, 90]] }, { ...plan, branches: [[500, 0, 9999, 90]] },
    ];
    for (const change of broken) expect(checkTrack({ ...full, surroundings: { ...surroundings, plan: change } })).toEqual(full);
  });

  it('eine Strecke ohne Umgebung sieht aus wie bisher', () => {
    const { origin: _, ...old } = data;
    const [before, now] = [new Track(old), new Track(data)];
    expect(now.sections).toEqual(before.sections);
    expect(now.leftSections).toBe(now.sections);
  });

  it('erneuter Import trägt den Ort nach, die Umgebung kommt dazu und bleibt', async () => {
    const store = new RouteStore('umgebung-nachtrag');
    const bytes = encode(track(tour(5), 'Alt'));
    const { route } = await new RouteLibrary(store).importFile(bytes, 'a.gpx', 10);
    const { origin, ...old } = route.data;
    await store.save(old);
    const library = new RouteLibrary(store);
    await library.load();
    const again = await library.importFile(bytes, 'a.gpx', 99);
    expect(again.route.data).toEqual({ ...old, origin });
    const own = { ...emptySurroundings(old.length), loadedAt: 3 };
    expect(await library.addSurroundings(route.id, own)).toMatchObject({ problem: null });
    expect((await store.list())[0]).toEqual({ ...old, origin, surroundings: own });
    expect((await library.importFile(bytes, 'a.gpx', 100)).route.data.surroundings).toEqual(own);
    await library.remove(route);
    expect(await library.addSurroundings(route.id, own)).toBeNull();
    expect(await store.list()).toEqual([]);
  });

  it('hin und zurück im Training spiegelt die Seiten', () => {
    const both = thereAndBack({ left: 'wwf', right: 'bss', spots: [{ kind: 'haus', along: 10, side: 20 }], loadedAt: 1 }, 150);
    expect(both).toMatchObject({ left: 'wwfssb', right: 'bssfww', spots: [{ along: 10, side: 20 }, { along: 290, side: -20 }] });
    const plan: Plan = { cells: '11?', buildings: [[10, 20, 30, 12, 8, 0]], branches: [[40, -60, 55, 90]] };
    expect(thereAndBack({ left: 'wwf', right: 'bss', spots: [], loadedAt: 1, plan }, 150).plan).toEqual({ cells: '11??11', buildings: [[10, 20, 30, 12, 8, 0], [290, -20, 30, 12, 8, 0]], branches: [[40, -60, 55, 90], [260, 120, 55, 90]] });
    const shuttle = courseForWorkout(new Track(full), [{ kind: 'work', seconds: 7200, watts: 150 } as never]) as Track;
    expect(shuttle.loop).toBe(true);
    expect(shuttle.sections.at(-1)!.kind).not.toBe('felder');
  });
});

describe('Landschaft aus der Karte', () => {
  it('fasst kurze Stücke zusammen und füllt Lücken mit Erfundenem', () => {
    const kinds = (row: string, theme: 'flach' | 'berg' = 'flach') => planSide(row, theme, row.length * 50, () => 'pass');
    expect(kinds('ffffffsfffff')).toEqual([{ kind: 'felder', from: 0 }]);
    expect(kinds('ffffssssbbbb')).toEqual([{ kind: 'felder', from: 0 }, { kind: 'ufer', from: 200 }, { kind: 'dorf', from: 400 }]);
    expect(kinds('????bbbb')).toEqual([{ kind: 'pass', from: 0 }, { kind: 'dorf', from: 200 }]);
    expect(kinds('....', 'berg')[0]!.kind).toBe('pass');
    expect(kinds('....')[0]!.kind).toBe('felder');
    const spans = kinds('wsbfgvhrnlwsbfgvhrnl'.repeat(20));
    for (const [index, { from }] of spans.entries()) if (index > 0) expect(from - spans[index - 1]!.from).toBeGreaterThanOrEqual(150);
    expect(isComplete({ left: 'w', right: 'w', spots: [], loadedAt: 0 })).toBe(true);
  });
});

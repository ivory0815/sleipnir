import { describe, expect, it } from 'vitest';
import { checkTrack, decodeText, GpxError, importGpx, MAX_GRADE, parseGpx, smoothHeights } from '../src/ride/gpx';
import { MAX_HEADING, MIN_RADIUS, Track } from '../src/ride/route';
import { gauss, limitSlope, median, settle } from '../src/ride/smoothing';
import { createNoise, gpx, points, tour, track, type Place } from './gpxFiles';

const load = (text: string, name = 'datei.gpx') => importGpx(new TextEncoder().encode(text), name, 'gpx-test', 5);
const ride = (text: string): Track => new Track(load(text).data);
const ways = (route: Track, step = 5): number[] => Array.from({ length: Math.floor(route.length / step) }, (_, index) => index * step);

describe('GPX lesen', () => {
  it('nimmt Punkte, Höhe und Namen', () => {
    const read = parseGpx(track([{ x: 0, y: 0, height: 512.3 }, { x: 100, y: 0, height: 515 }], 'Rund &amp; um &#x41;'));
    expect(read.name).toBe('Rund & um A');
    expect(read.points).toHaveLength(2);
    expect(read.points[0]).toEqual({ lat: 47.5, lon: 11, height: 512.3, time: Date.UTC(2026, 5, 1, 10) / 1000 });
  });

  it('kommt mit Namensräumen, einfachen Anführungszeichen, vertauschten Attributen und leeren Punkten zurecht', () => {
    const text = `<g:gpx xmlns:g="x"><!-- <trkpt lat="1" lon="1"/> --><g:trk><g:name><![CDATA[A < B]]></g:name><g:trkseg>
      <g:trkpt lon='11.0' lat='47.5'/><g:trkpt lon='11.1' lat='47.5'><g:ele>
      600 </g:ele><extensions><x:speed>3</x:speed></extensions></g:trkpt></g:trkseg></g:trk></g:gpx>`;
    const read = parseGpx(text);
    expect(read.name).toBe('A < B');
    expect(read.points.map(({ lon, height }) => [lon, height])).toEqual([[11, null], [11.1, 600]]);
  });

  it('liest geplante Routen und UTF-16', () => {
    const text = gpx(`<rte><name>Plan</name>${points(tour(2), 'rtept')}</rte>`);
    expect(parseGpx(text).points).toHaveLength(101);
    const bytes = new Uint8Array([0xff, 0xfe, ...new Uint8Array(Uint16Array.from([...text].map((letter) => letter.charCodeAt(0))).buffer)]);
    expect(decodeText(bytes)).toBe(text);
  });

  it('verbindet kurze Lücken und nimmt sonst den längsten Teil', () => {
    const line = (from: number, to: number): Place[] => Array.from({ length: (to - from) / 50 + 1 }, (_, index) => ({ x: from + index * 50, y: 0, height: 1 }));
    const parts = (...lists: Place[][]): string => gpx(`<trk>${lists.map((list) => `<trkseg>${points(list)}</trkseg>`).join('')}</trk>`);
    expect(parseGpx(parts(line(0, 1000), line(1300, 2000)))).toMatchObject({ points: { length: 36 }, notes: [] });
    const split = parseGpx(parts(line(0, 1000), line(9000, 12000)));
    expect(split.points).toHaveLength(61);
    expect(split.notes[0]).toContain('2 getrennte Teile');
  });

  it('meldet unbrauchbare Dateien verständlich', () => {
    const fail = (text: string): string => {
      try {
        load(text);
      } catch (error) {
        expect(error).toBeInstanceOf(GpxError);
        return (error as Error).message;
      }
      throw new Error('Keine Meldung');
    };
    expect(fail('')).toContain('leer');
    expect(fail('hallo')).toContain('keine GPX-Datei');
    expect(fail('<?xml version="1.0"?><TrainingCenterDatabase xmlns="x"></TrainingCenterDatabase>')).toContain('TCX');
    expect(fail('<kml ></kml>')).toContain('KML');
    expect(fail(track(tour(3)).slice(0, 5000))).toContain('unvollständig');
    expect(fail(gpx(''))).toContain('keine Strecke');
    expect(fail(gpx('<wpt lat="47" lon="11"></wpt>'))).toContain('Wegpunkte');
    expect(fail(gpx('<trk><trkseg><trkpt lat="abc" lon="11"/><trkpt lat="99" lon="11"/></trkseg></trk>'))).toContain('Koordinaten');
    expect(fail(track([{ x: 0, y: 0 }, { x: 80, y: 0 }]))).toContain('nur 80 m');
    expect(fail(track([{ x: 0, y: 0 }, { x: 900_000, y: 0 }]))).toContain('höchstens 400 km');
  });

  it('lässt einzelne kaputte Punkte und Ausreißer weg', () => {
    const places = tour(5);
    places[100] = { x: 90_000, y: 4000, height: 500 };
    const text = track(places).replace(/lat="[^"]*"/, 'lat="NaN"');
    const { data, notes } = load(text);
    expect(notes.join()).toContain('1 unlesbarer Punkt');
    expect(data.length).toBeGreaterThan(4800);
    expect(data.length).toBeLessThan(5050);
  });
});

describe('Filter', () => {
  it('begrenzen die Änderung, ohne den Verlauf zu verschieben', () => {
    const steps = limitSlope([0, 0, 0, 10, 10, 10], 2);
    for (let index = 1; index < 6; index++) expect(Math.abs(steps[index]! - steps[index - 1]!)).toBeLessThanOrEqual(2 + 1e-9);
    expect(steps[0]! + steps[5]!).toBeCloseTo(10);
    expect([...limitSlope([0, 1, 2, 1], 2)]).toEqual([0, 1, 2, 1]);
  });

  it('entfernen Ausreißer und Zittern', () => {
    expect([...median([1, 1, 90, 1, 1], 1)]).toEqual([1, 1, 1, 1, 1]);
    expect([...settle([0, 0.8, -0.7, 0.5, 5, 9], 1)]).toEqual([0, 0, 0, 0, 4, 8]);
    expect(gauss([3, 3, 3, 3], 2)[1]).toBeCloseTo(3);
  });
});

describe('Höhenprofil', () => {
  it('Rauschen auf ebener Strecke wird nicht zu Höhenmetern', () => {
    const noise = createNoise(3);
    const flat = smoothHeights(Array.from({ length: 1001 }, () => 200 + noise() * 3), 10, false);
    const ascent = flat.reduce((sum, value, index) => sum + Math.max(0, value - (flat[index - 1] ?? value)), 0);
    expect(ascent).toBeLessThan(20);
  });

  it('echte Anstiege bleiben erhalten', () => {
    const route = ride(track(tour(12, { climb: 300, rough: 2, jitter: 3 })));
    expect(route.maxHeight - route.minHeight).toBeGreaterThan(280);
    expect(route.maxHeight - route.minHeight).toBeLessThan(310);
  });

  it('Klippen und Ausreißer ergeben höchstens 15 %', () => {
    const places = tour(6, { climb: 100 });
    for (const [index, place] of places.entries()) if (index > 150) place.height! += 250;
    places[60]!.height = 3000;
    const route = ride(track(places));
    for (const at of ways(route)) expect(Math.abs(route.gradeAt(at))).toBeLessThanOrEqual(MAX_GRADE * 1.02);
    expect(route.maxHeight).toBeLessThan(900);
  });

  it('ohne Höhen ist die Strecke flach und fahrbar', () => {
    const { data, notes } = load(track(tour(4).map(({ x, y }) => ({ x, y }))));
    expect(notes.join()).toContain('keine Höhen');
    expect(new Set(data.heights)).toEqual(new Set([0]));
    expect(new Track(data).gradeAt(1234)).toBe(0);
    const partly = load(track(tour(4, { climb: 80 }).map((place, index) => ({ ...place, height: index % 3 === 0 ? place.height! : null }))));
    expect(partly.notes.join()).toContain('Ein Teil der Punkte');
    expect(Math.max(...partly.data.heights)).toBeGreaterThan(560);
  });
});

describe('Verlauf importierter Strecken', () => {
  const circle = (radius: number, gap = 0): Place[] =>
    Array.from({ length: 201 }, (_, index) => ({ x: Math.cos((index / 200) * (Math.PI * 2 - gap / radius)) * radius, y: Math.sin((index / 200) * (Math.PI * 2 - gap / radius)) * radius, height: 100 + 20 * Math.sin((index / 200) * Math.PI * 2) }));
  const outAndBack = (): Place[] => {
    const out = tour(5, { climb: 60 });
    return [...out, ...[...out].reverse()];
  };
  const eight = (): Place[] => Array.from({ length: 401 }, (_, index) => ({ x: Math.sin((index / 400) * Math.PI * 2) * 900, y: Math.sin((index / 400) * Math.PI * 4) * 600, height: 50 }));
  const hairpins = (): Place[] => {
    const places: Place[] = [];
    for (let row = 0; row < 12; row++) for (let step = 0; step <= 20; step++) places.push({ x: (row % 2 === 0 ? step : 20 - step) * 15, y: row * 25, height: 600 + row * 22 + step });
    return places;
  };

  it('erkennt Runden, auch mit kleiner Lücke, und Strecken von A nach B', () => {
    expect(ride(track(circle(800))).loop).toBe(true);
    const open = ride(track(circle(800, 90)));
    expect(open.loop).toBe(true);
    expect(open.length).toBeGreaterThan(4950);
    expect(ride(track(tour(8))).loop).toBe(false);
  });

  it('Länge stimmt trotz zitternder Position und langer Pause', () => {
    const calm = ride(track(tour(20)));
    const noise = createNoise(5);
    const shaky = tour(20, { every: 8, jitter: 1.5 });
    shaky.splice(900, 0, ...Array.from({ length: 300 }, () => ({ x: shaky[900]!.x + noise() * 2, y: shaky[900]!.y + noise() * 2, height: 500 })));
    const length = ride(track(shaky)).length;
    expect(Math.abs(calm.length - 20_000)).toBeLessThan(150);
    expect(Math.abs(length - 20_000)).toBeLessThan(700);
  });

  it.each([['Kreis', circle(400)], ['hin und zurück', outAndBack()], ['Acht', eight()], ['Kehren', hairpins()], ['zittrig', tour(10, { every: 5, jitter: 4 })]])(
    '%s: Die Straße in der Welt ist glatt und schneidet sich nie',
    (_name, places) => {
      const route = ride(track(places));
      const end = route.loop ? route.length * 2 : route.length + 400;
      let before = route.at(-300);
      for (let at = -298; at < end; at += 2) {
        const point = route.at(at);
        // Läuft immer nach vorn: Damit ist jede Begegnung mit sich selbst ausgeschlossen.
        expect(point.x - before.x).toBeGreaterThan(2 * Math.cos(MAX_HEADING) * 0.95);
        expect(Math.hypot(point.x - before.x, point.z - before.z)).toBeCloseTo(2, 1);
        const turn = Math.abs(Math.asin(before.dirX * point.dirZ - before.dirZ * point.dirX));
        expect(turn).toBeLessThan((2 / MIN_RADIUS) * 1.05);
        expect(Math.abs(point.height - before.height)).toBeLessThan(2 * MAX_GRADE * 1.05);
        before = point;
      }
    },
  );

  it('Runden schließen sich ohne Knick', () => {
    const route = ride(track(circle(800)));
    const [end, start] = [route.at(route.length - 0.001), route.at(route.length + 0.001)];
    for (const key of ['x', 'z', 'height', 'dirX', 'dirZ'] as const) expect(start[key]).toBeCloseTo(end[key], 2);
    expect(route.gradeAt(route.length - 0.01)).toBeCloseTo(route.gradeAt(0), 3);
    expect(route.plan(0).x).toBeCloseTo(route.plan(route.length - 0.01).x, 0);
  });

  it('hinter Start und Ziel läuft die Straße ohne Knick aus', () => {
    const route = ride(track(tour(8, { climb: 200 }).slice(0, 380)));
    for (const place of [0, route.length]) {
      expect(route.heightAt(place - 0.01)).toBeCloseTo(route.heightAt(place + 0.01), 2);
      expect(route.gradeAt(place - 0.01)).toBeCloseTo(route.gradeAt(place + 0.01), 3);
    }
    expect(Math.abs(route.gradeAt(route.length + 400))).toBeLessThan(0.001);
    expect(route.wrap(route.length + 50)).toBe(route.length);
  });

  it('100 km mit Sekundenpunkten bleiben klein und schnell', () => {
    const text = track(tour(100, { every: 6, jitter: 2, climb: 400, rough: 2 }));
    const begun = performance.now();
    const { data } = load(text);
    const route = new Track(data);
    route.at(50_000);
    expect(performance.now() - begun).toBeLessThan(4000);
    expect(data.heights.length).toBeLessThan(10_500);
    expect(JSON.stringify(data).length).toBeLessThan(400_000);
    expect(route.length).toBeGreaterThan(97_000);
  });

  it('gespeicherte Strecken werden geprüft', () => {
    const { data } = load(track(tour(3)));
    expect(checkTrack(JSON.parse(JSON.stringify(data)))).toEqual(data);
    for (const change of [{ heights: [1] }, { xs: data.xs.map(() => null) }, { theme: 'x' }, { length: -1 }, { id: 'fjellrunde' }]) expect(checkTrack({ ...data, ...change })).toBeNull();
    expect(checkTrack(null)).toBeNull();
  });
});

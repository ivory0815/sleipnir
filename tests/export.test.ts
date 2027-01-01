import { CrcCalculator, Decoder, Stream } from '@garmin/fitsdk';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { describe, expect, it } from 'vitest';
import { createBackup, parseBackup } from '../src/export/backup';
import { fitFile, tcxFile } from '../src/export/files';
import { createFit, fitCrc } from '../src/export/fit';
import { createTcx } from '../src/export/tcx';
import { closeRide, type RideRecord } from '../src/ride/record';
import { DEFAULT_SETTINGS } from '../src/settings';
import { bucketMeans } from '../src/ui/chartView';
import { createRecordedRide, rideWithPause, START } from './recordedRide';

const record = rideWithPause().recorder.finish();
const seconds = (date: unknown): number => (date as Date).getTime() / 1000;
const startSecond = Math.floor(START / 1000);

/** Garmins eigener Decoder als unabhängige Gegenprobe. */
function decode(bytes: Uint8Array) {
  const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
  expect(decoder.isFIT()).toBe(true);
  expect(decoder.checkIntegrity()).toBe(true);
  const order: number[] = [];
  const { messages, errors } = decoder.read({ mesgListener: (number: number) => order.push(number) });
  expect(errors).toEqual([]);
  return { messages: messages as unknown as Record<string, Record<string, unknown>[]>, order };
}

describe('FIT', () => {
  const bytes = createFit(record);
  const { messages, order } = decode(bytes);

  it('hat gültige Prüfsummen in Kopf und Datei', () => {
    const view = new DataView(bytes.buffer);
    const garmin = (end: number): number => CrcCalculator.calculateCRC(bytes, 0, end);
    expect(view.getUint16(12, true)).toBe(garmin(12));
    expect(view.getUint16(bytes.length - 2, true)).toBe(garmin(bytes.length - 2));
    expect(view.getUint32(4, true)).toBe(bytes.length - 16);
    // Prüfwert von CRC-16/ARC für "123456789"
    expect(fitCrc(new TextEncoder().encode('123456789'))).toBe(0xbb3d);
    // Und die Prüfung schlägt bei einem falschen Byte wirklich an.
    const broken = bytes.slice();
    broken[200]! ^= 1;
    expect(new Decoder(Stream.fromByteArray(Array.from(broken))).checkIntegrity()).toBe(false);
  });

  it('enthält alle Pflichtnachrichten in der richtigen Reihenfolge', () => {
    expect(order[0]).toBe(0);
    expect(order[1]).toBe(21);
    expect(order.slice(-4)).toEqual([21, 19, 18, 34]);
    expect(Object.fromEntries(Object.entries(messages).map(([key, list]) => [key, list.length]))).toEqual({
      fileIdMesgs: 1, eventMesgs: 4, recordMesgs: record.samples.length, lapMesgs: 1, sessionMesgs: 1, activityMesgs: 1,
    });
    expect(messages['fileIdMesgs']![0]).toMatchObject({ type: 'activity', manufacturer: 'development', productName: 'Sleipnir' });
    expect(seconds(messages['fileIdMesgs']![0]!['timeCreated'])).toBe(startSecond);
  });

  it('ist eine virtuelle Radfahrt mit den Werten der Zusammenfassung', () => {
    const { summary } = record;
    for (const message of [messages['sessionMesgs']![0]!, messages['lapMesgs']![0]!]) {
      expect(message).toMatchObject({
        sport: 'cycling',
        subSport: 'virtualActivity',
        avgPower: Math.round(summary.averageWatts),
        maxPower: Math.round(summary.maxWatts),
        avgHeartRate: Math.round(summary.averageHeartRate!),
        maxHeartRate: 151,
        avgCadence: Math.round(summary.averageCadence!),
        maxCadence: 95,
        totalAscent: Math.round(summary.ascent),
      });
      expect(message['totalTimerTime']).toBeCloseTo(summary.seconds, 2);
      expect(message['totalElapsedTime']).toBeCloseTo(210, 0);
      expect(message['totalDistance']).toBeCloseTo(summary.distance, 1);
      expect(message['totalWork']).toBeCloseTo(summary.workKj * 1000, -1);
      expect(message['avgSpeed'] ?? message['enhancedAvgSpeed']).toBeCloseTo(summary.averageSpeed, 2);
      expect(message['maxSpeed'] ?? message['enhancedMaxSpeed']).toBeCloseTo(summary.maxSpeed, 2);
      expect(seconds(message['startTime'])).toBe(startSecond);
    }
    expect(messages['sessionMesgs']![0]).toMatchObject({ numLaps: 1, firstLapIndex: 0, trigger: 'activityEnd', event: 'session' });
    expect(messages['lapMesgs']![0]).toMatchObject({ lapTrigger: 'sessionEnd', event: 'lap' });
    expect(messages['activityMesgs']![0]).toMatchObject({ numSessions: 1, type: 'manual', event: 'activity', eventType: 'stop' });
    expect(messages['activityMesgs']![0]!['totalTimerTime']).toBeCloseTo(summary.seconds, 2);
  });

  it('gibt jeden Messpunkt genau wieder, fehlender Puls bleibt leer', () => {
    messages['recordMesgs']!.forEach((message, index) => {
      const sample = record.samples[index]!;
      expect(seconds(message['timestamp'])).toBe(sample.t);
      expect(message['power']).toBe(Math.round(sample.watts));
      expect(message['cadence']).toBe(Math.round(sample.cadence!));
      expect(message['heartRate']).toBe(sample.heartRate ?? undefined);
      expect(message['distance']).toBeCloseTo(sample.distance, 1);
      expect(message['speed'] ?? message['enhancedSpeed']).toBeCloseTo(sample.speed, 2);
      expect(Math.abs(((message['altitude'] ?? message['enhancedAltitude']) as number) - sample.height)).toBeLessThanOrEqual(0.11);
      expect(message['grade']).toBeCloseTo(sample.grade * 100, 1);
      // Erfundene Koordinaten gehören nicht in die Datei.
      expect(message['positionLat']).toBeUndefined();
    });
    expect(record.samples.some(({ heartRate }) => heartRate === null)).toBe(true);
  });

  it('bildet Pausen als Timer-Ereignisse ab, Zeiten steigen über alle Nachrichten', () => {
    expect(messages['eventMesgs']!.map(({ event, eventType, timestamp }) => [event, eventType, seconds(timestamp) - startSecond])).toEqual([
      ['timer', 'start', 0], ['timer', 'stopAll', 90], ['timer', 'start', 150], ['timer', 'stopAll', 210],
    ]);
    const times: number[] = [];
    new Decoder(Stream.fromByteArray(Array.from(bytes))).read({
      mesgListener: (_: number, message: object) => {
        if ('timestamp' in message) times.push(seconds(message.timestamp));
      },
    });
    expect(times.length).toBeGreaterThan(150);
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  it('bleibt mit einer einzigen Sekunde, ohne Sensorwerte und nach einem Absturz gültig', () => {
    const short = createRecordedRide({ save: async () => {} });
    short.run(1);
    const single = short.recorder.finish();
    single.samples.splice(1);
    const bare: RideRecord = {
      ...single,
      samples: single.samples.map((sample) => ({ ...sample, cadence: null, heartRate: null })),
      summary: { ...single.summary, averageCadence: null, maxCadence: null, averageHeartRate: null, maxHeartRate: null },
    };
    const { messages: few } = decode(createFit(bare));
    expect(few['recordMesgs']).toHaveLength(1);
    expect(few['sessionMesgs']![0]!['avgHeartRate']).toBeUndefined();
    const open: RideRecord = { ...record, state: 'active', events: record.events.slice(0, -1) };
    expect(decode(createFit(open)).messages['eventMesgs']!.at(-1)!['eventType']).toBe('stopAll');
  });

  it('bekommt einen eindeutigen Dateinamen mit passender Endung', () => {
    expect(fitFile(record).name).toMatch(/^sleipnir-2026-12-\d\d-\d{4}\.fit$/);
    expect(fitFile({ ...record, demo: true }).name).toContain('-demo-');
    expect(tcxFile(record).name).toMatch(/\.tcx$/);
  });
});

describe('TCX', () => {
  const xml = createTcx({ ...record, course: 'Berg & <Tal>' });

  it('ist wohlgeformt und trennt Pausen in eigene Tracks', () => {
    expect(XMLValidator.validate(xml)).toBe(true);
    const { TrainingCenterDatabase: root } = new XMLParser({ ignoreAttributes: false }).parse(xml);
    const activity = root.Activities.Activity;
    expect(activity['@_Sport']).toBe('Biking');
    expect(activity.Id).toBe('2026-12-29T14:05:00Z');
    expect(activity.Notes).toContain('Berg & <Tal>');
    const { Lap: lap } = activity;
    expect(lap.TotalTimeSeconds).toBeCloseTo(record.summary.seconds, 1);
    expect(lap.DistanceMeters).toBeCloseTo(record.summary.distance, 1);
    expect(lap.MaximumHeartRateBpm.Value).toBe(151);
    expect(lap.Extensions.LX.AvgWatts).toBe(Math.round(record.summary.averageWatts));
    expect(lap.Track).toHaveLength(2);
    const points = lap.Track.flatMap(({ Trackpoint }: { Trackpoint: unknown[] }) => Trackpoint);
    expect(points).toHaveLength(record.samples.length);
    points.forEach((point: Record<string, any>, index: number) => {
      const sample = record.samples[index]!;
      expect(Date.parse(point['Time']) / 1000).toBe(sample.t);
      expect(point['Extensions'].TPX.Watts).toBe(Math.round(sample.watts));
      expect(point['DistanceMeters']).toBe(sample.distance);
      expect(point['HeartRateBpm']?.Value ?? null).toBe(sample.heartRate);
    });
  });

  it('hält die im Schema vorgeschriebene Reihenfolge ein', () => {
    const position = (tag: string): number => xml.indexOf(`<${tag}>`);
    const lap = ['TotalTimeSeconds', 'DistanceMeters', 'MaximumSpeed', 'Calories', 'AverageHeartRateBpm', 'MaximumHeartRateBpm', 'Intensity', 'Cadence', 'TriggerMethod', 'Track'];
    const positions = lap.map(position);
    expect(positions).not.toContain(-1);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(xml).toMatch(/<Trackpoint><Time>.*<\/Time><AltitudeMeters>.*<DistanceMeters>.*<HeartRateBpm>.*<Cadence>.*<Extensions>/);
  });
});

describe('Backup', () => {
  const settings = { ...DEFAULT_SETTINGS, riderKg: 88.5, quality: 'hoch' as const };

  it('kommt unverändert zurück', () => {
    const second: RideRecord = { ...record, id: 'zweite', demo: true };
    const backup = parseBackup(createBackup([record, second], settings, START));
    expect(backup).toEqual({ createdAt: START, settings, rides: [record, second], routes: [], workouts: [], damaged: 0, damagedRoutes: 0, damagedWorkouts: 0 });
    expect(createFit(backup.rides[0]!)).toEqual(createFit(record));
  });

  it('nimmt eine offene Fahrt als beendete auf', () => {
    const ride = createRecordedRide({ save: async () => {} });
    ride.run(5);
    const done = ride.recorder.finish();
    const open: RideRecord = { ...done, state: 'active', snapshot: ride.session.snapshot(), events: done.events.slice(0, 1) };
    expect(parseBackup(createBackup([open], settings, START)).rides).toEqual([closeRide(open)]);
  });

  it('lehnt fremde Dateien verständlich ab', () => {
    expect(() => parseBackup('kaputt')).toThrow('kein lesbares JSON');
    for (const text of ['null', '[]', '{}', '{"format":"anders","rides":[]}']) expect(() => parseBackup(text)).toThrow('kein Sleipnir-Backup');
    const future = JSON.stringify({ ...JSON.parse(createBackup([], settings, START)), version: 2 });
    expect(() => parseBackup(future)).toThrow('Version 2');
  });

  it('überspringt beschädigte Fahrten und behält die übrigen', () => {
    const data = JSON.parse(createBackup([record], settings, START));
    const [good] = data.rides;
    const damage = (change: object): object => ({ ...good, id: 'x', ...change });
    data.rides.push(
      null,
      damage({ id: 5 }),
      damage({ summary: {} }),
      damage({ startedAt: 'gestern' }),
      damage({ samples: [[1, 2]] }),
      damage({ samples: [good.samples[1], good.samples[0]] }),
      damage({ events: [{ t: START, type: 'stop' }] }),
    );
    const backup = parseBackup(JSON.stringify(data));
    expect(backup.rides).toEqual([record]);
    expect(backup.damaged).toBe(7);
  });
});

describe('Kurve', () => {
  it('mittelt über die Fahrzeit und lässt Lücken leer', () => {
    const sample = (seconds: number, watts: number, heartRate: number | null) => ({ ...record.samples[0]!, seconds, watts, heartRate });
    const samples = [sample(1, 100, 120), sample(2, 200, 130), sample(3, 300, null), sample(4, 300, null)];
    expect(bucketMeans(samples, 'watts', 2)).toEqual([100, (200 + 300 + 300) / 3]);
    expect(bucketMeans(samples, 'heartRate', 2)).toEqual([120, 130]);
    expect(bucketMeans([], 'watts', 2)).toEqual([null, null]);
  });
});

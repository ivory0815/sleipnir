import { segmentsOf, type RideRecord } from '../ride/record';
import type { BlockKind } from '../workout/workout';
import { lapsOf } from './laps';

/**
 * Aktivitätsdatei im FIT-Format (Garmin Flexible and Interoperable Data Transfer).
 * Feldnummern und Skalierungen stammen aus dem öffentlichen FIT-Profil; tests/export.test.ts
 * liest das Ergebnis mit Garmins eigenem Decoder gegen.
 */

/** FIT zählt Sekunden ab dem 31.12.1989, 00:00 UTC. */
const FIT_EPOCH_S = 631_065_600;
/** 21.xx; ältere Leser ignorieren Unbekanntes. */
const PROFILE_VERSION = 21_158;
const PROTOCOL_VERSION = 0x20;

const CRC_TABLE = [
  0x0000, 0xcc01, 0xd801, 0x1400, 0xf001, 0x3c00, 0x2800, 0xe401, 0xa001, 0x6c00, 0x7800, 0xb401, 0x5000, 0x9c01, 0x8801, 0x4400,
] as const;

export function fitCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    for (const nibble of [byte & 0xf, byte >> 4]) crc = (crc >> 4) ^ CRC_TABLE[crc & 0xf]! ^ CRC_TABLE[nibble]!;
  }
  return crc;
}

type NumberType = 'enum' | 'uint8' | 'sint16' | 'uint16' | 'uint32' | 'uint32z';

/** Kennung, Größe, kleinster und größter gültiger Wert, Ersatz für "kein Wert". */
const TYPES: Record<NumberType, { code: number; size: 1 | 2 | 4; min: number; max: number; invalid: number }> = {
  enum: { code: 0x00, size: 1, min: 0, max: 0xfe, invalid: 0xff },
  uint8: { code: 0x02, size: 1, min: 0, max: 0xfe, invalid: 0xff },
  sint16: { code: 0x83, size: 2, min: -0x7fff, max: 0x7ffe, invalid: 0x7fff },
  uint16: { code: 0x84, size: 2, min: 0, max: 0xfffe, invalid: 0xffff },
  uint32: { code: 0x86, size: 4, min: 0, max: 0xfffffffe, invalid: 0xffffffff },
  uint32z: { code: 0x8c, size: 4, min: 1, max: 0xffffffff, invalid: 0 },
};
const STRING_CODE = 0x07;

type Field = [number: number, type: NumberType, value: number | null] | [number: number, type: 'string', value: string];

class FitWriter {
  private readonly bytes: number[] = [];
  /** Je Nachrichtenart ein fester Platz; die Felder einer Art bleiben immer gleich. */
  private readonly local = new Map<number, number>();

  message(global: number, fields: Field[]): void {
    let local = this.local.get(global);
    if (local === undefined) {
      local = this.local.size;
      this.local.set(global, local);
      this.bytes.push(0x40 | local, 0, 0);
      this.integer(global, 2);
      this.bytes.push(fields.length);
      for (const [number, type, value] of fields) {
        if (type === 'string') this.bytes.push(number, encodeText(value).length, STRING_CODE);
        else this.bytes.push(number, TYPES[type].size, TYPES[type].code);
      }
    }
    this.bytes.push(local);
    for (const [, type, value] of fields) {
      if (type === 'string') this.bytes.push(...encodeText(value));
      else {
        const { size, min, max, invalid } = TYPES[type];
        this.integer(value === null || !Number.isFinite(value) ? invalid : Math.min(max, Math.max(min, Math.round(value))), size);
      }
    }
  }

  finish(): Uint8Array<ArrayBuffer> {
    const file = new Uint8Array(14 + this.bytes.length + 2);
    const view = new DataView(file.buffer);
    file.set([14, PROTOCOL_VERSION]);
    view.setUint16(2, PROFILE_VERSION, true);
    view.setUint32(4, this.bytes.length, true);
    file.set([0x2e, 0x46, 0x49, 0x54], 8); // ".FIT"
    view.setUint16(12, fitCrc(file.subarray(0, 12)), true);
    file.set(this.bytes, 14);
    view.setUint16(file.length - 2, fitCrc(file.subarray(0, -2)), true);
    return file;
  }

  private integer(value: number, size: number): void {
    for (let index = 0; index < size; index++) this.bytes.push((value >> (8 * index)) & 0xff);
  }
}

function encodeText(text: string): Uint8Array {
  return new TextEncoder().encode(`${text}\0`);
}

const MESSAGE = { fileId: 0, session: 18, lap: 19, record: 20, event: 21, activity: 34 } as const;
const EVENT = { timer: 0, session: 8, lap: 9, activity: 26 } as const;
const EVENT_TYPE = { start: 0, stop: 1, stopAll: 4 } as const;
const SPORT_CYCLING = 2;
const SUB_SPORT_VIRTUAL = 58;
const FILE_ACTIVITY = 4;
/** Vom Profil für Entwicklungen ohne eigene Herstellernummer vorgesehen. */
const MANUFACTURER_DEVELOPMENT = 255;

/** Art der Runde im FIT-Profil (intensity). */
const INTENSITY: Readonly<Record<BlockKind, number>> = { warmup: 2, cooldown: 3, rest: 4, work: 5, test: 0 };

const scaled = (value: number | null, factor: number, offset = 0): number | null => (value === null ? null : (value + offset) * factor);

export function createFit(record: RideRecord): Uint8Array<ArrayBuffer> {
  const segments = segmentsOf(record);
  const time = (ms: number): number => Math.floor(ms / 1000) - FIT_EPOCH_S;
  const { summary } = record;
  const start = segments[0]!.start;
  // Ein Messpunkt darf nie nach dem Ende liegen.
  const end = Math.max(segments.at(-1)!.stop, (record.samples.at(-1)?.t ?? 0) * 1000);
  const finish = time(end);
  const writer = new FitWriter();

  writer.message(MESSAGE.fileId, [
    [0, 'enum', FILE_ACTIVITY],
    [1, 'uint16', MANUFACTURER_DEVELOPMENT],
    [2, 'uint16', 0],
    [3, 'uint32z', time(record.startedAt)],
    [4, 'uint32', time(record.startedAt)],
    [8, 'string', 'Sleipnir'],
  ]);

  const timer = (at: number, type: number): void =>
    writer.message(MESSAGE.event, [
      [253, 'uint32', at],
      [0, 'enum', EVENT.timer],
      [1, 'enum', type],
      [4, 'uint8', 0],
    ]);
  // Jede Blockrunde steht direkt hinter ihrem letzten Messpunkt, damit die Zeiten in der Datei nur steigen.
  const laps = lapsOf(record);
  const elapsed = end - start;
  const timerMs = summary.seconds * 1000;
  const writeLap = (index: number): void => {
    const lap = laps[index]!;
    const last = index === laps.length - 1;
    const lapStart = index === 0 ? start : laps[index - 1]!.until * 1000;
    const lapEnd = last ? end : lap.until * 1000;
    writer.message(MESSAGE.lap, [
      [253, 'uint32', time(lapEnd)],
      [254, 'uint16', index],
      [0, 'enum', EVENT.lap],
      [1, 'enum', EVENT_TYPE.stop],
      [2, 'uint32', time(lapStart)],
      // Messpunkte tragen ganze Sekunden: Die Uhrzeit darf dadurch nicht kürzer ausfallen als die Fahrzeit.
      [7, 'uint32', laps.length === 1 ? elapsed : Math.max(lapEnd - lapStart, lap.seconds * 1000)],
      [8, 'uint32', lap.seconds * 1000],
      [9, 'uint32', scaled(lap.distance, 100)],
      [10, 'uint32', lap.revolutions], // total_cycles, bei Endurain die Spalte „Umdrehungen“
      [13, 'uint16', scaled(lap.averageSpeed, 1000)],
      [14, 'uint16', scaled(lap.maxSpeed, 1000)],
      [15, 'uint8', lap.averageHeartRate],
      [16, 'uint8', lap.maxHeartRate],
      [17, 'uint8', lap.averageCadence],
      [18, 'uint8', lap.maxCadence],
      [19, 'uint16', lap.averageWatts],
      [20, 'uint16', lap.maxWatts],
      [21, 'uint16', lap.ascent],
      [24, 'enum', last ? 7 : lap.complete ? 1 : 0], // Ende der Aktivität, Zeit abgelaufen, von Hand
      [25, 'enum', SPORT_CYCLING],
      [39, 'enum', SUB_SPORT_VIRTUAL],
      [41, 'uint32', scaled(lap.workKj, 1000)],
      // Nur in Trainings, sonst blieben Dateien freier Fahrten nicht bytegleich zu früheren Exporten.
      ...(record.workout ? [[23, 'enum', lap.kind ? INTENSITY[lap.kind] : 0] satisfies Field] : []),
    ]);
  };
  let written = 0;
  segments.forEach((segment, index) => {
    timer(time(segment.start), EVENT_TYPE.start);
    for (const sample of segment.samples) {
      writer.message(MESSAGE.record, [
        [253, 'uint32', time(sample.t * 1000)],
        [5, 'uint32', scaled(sample.distance, 100)],
        [2, 'uint16', scaled(sample.height, 5, 500)],
        [6, 'uint16', scaled(sample.speed, 1000)],
        [7, 'uint16', sample.watts],
        [9, 'sint16', scaled(sample.grade, 10_000)], // Prozent × 100
        [4, 'uint8', sample.cadence],
        [3, 'uint8', sample.heartRate],
      ]);
      while (written < laps.length - 1 && sample.t >= laps[written]!.until) writeLap(written++);
    }
    timer(index === segments.length - 1 ? finish : time(segment.stop), EVENT_TYPE.stopAll);
  });

  writeLap(laps.length - 1);
  writer.message(MESSAGE.session, [
    [253, 'uint32', finish],
    [254, 'uint16', 0],
    [0, 'enum', EVENT.session],
    [1, 'enum', EVENT_TYPE.stop],
    [2, 'uint32', time(start)],
    [5, 'enum', SPORT_CYCLING],
    [6, 'enum', SUB_SPORT_VIRTUAL],
    [7, 'uint32', elapsed],
    [8, 'uint32', timerMs],
    [9, 'uint32', scaled(summary.distance, 100)],
    [10, 'uint32', laps.some((lap) => lap.revolutions !== null) ? laps.reduce((sum, lap) => sum + (lap.revolutions ?? 0), 0) : null],
    [14, 'uint16', scaled(summary.averageSpeed, 1000)],
    [15, 'uint16', scaled(summary.maxSpeed, 1000)],
    [16, 'uint8', summary.averageHeartRate],
    [17, 'uint8', summary.maxHeartRate],
    [18, 'uint8', summary.averageCadence],
    [19, 'uint8', summary.maxCadence],
    [20, 'uint16', summary.averageWatts],
    [21, 'uint16', summary.maxWatts],
    [22, 'uint16', summary.ascent],
    [25, 'uint16', 0],
    [26, 'uint16', laps.length],
    [28, 'enum', 0], // Ende der Aktivität
    [48, 'uint32', scaled(summary.workKj, 1000)],
  ]);
  writer.message(MESSAGE.activity, [
    [253, 'uint32', finish],
    [0, 'uint32', timerMs],
    [1, 'uint16', 1],
    [2, 'enum', 0], // von Hand beendet, eine Sportart
    [3, 'enum', EVENT.activity],
    [4, 'enum', EVENT_TYPE.stop],
    [5, 'uint32', finish - new Date(end).getTimezoneOffset() * 60],
  ]);
  return writer.finish();
}

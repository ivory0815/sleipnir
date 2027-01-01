/**
 * Fitness Machine Service (0x1826) nach der Bluetooth-Spezifikation FTMS 1.0: Indoor Bike Data
 * (0x2AD2) lesen, Feature (0x2ACC) und Leistungsbereich (0x2AD8) auswerten, Befehle für den
 * Control Point (0x2AD9) bauen. Alle Werte Little Endian. Kennt weder Bluetooth noch DOM.
 */
import type { DecodedPacket, Measurement, Metric, PacketDecoder, SensorProfile } from './types';
import { CHARACTERISTIC, SERVICE } from './uuids';

export interface IndoorBikeData {
  /** km/h */
  speed?: number;
  /** U/min */
  cadence?: number;
  /** m */
  distance?: number;
  resistance?: number;
  /** W */
  power?: number;
  averagePower?: number;
  /** kcal */
  energy?: number;
  /** S/min */
  heartRate?: number;
  /** s */
  elapsed?: number;
}

/** Flags-Bits von Indoor Bike Data. Bit 0 ist verkehrt herum: 0 = das Tempo ist dabei. */
export const BIKE_FLAG = {
  moreData: 1 << 0,
  averageSpeed: 1 << 1,
  cadence: 1 << 2,
  averageCadence: 1 << 3,
  distance: 1 << 4,
  resistance: 1 << 5,
  power: 1 << 6,
  averagePower: 1 << 7,
  energy: 1 << 8,
  heartRate: 1 << 9,
  metabolicEquivalent: 1 << 10,
  elapsed: 1 << 11,
  remaining: 1 << 12,
} as const;

/** Wirft bei zu kurzen Paketen. Nur vorhandene Felder stehen im Ergebnis. */
export function parseIndoorBikeData(data: DataView): IndoorBikeData {
  let at = 0;
  const take = (bytes: number, read: (offset: number) => number): number => {
    if (at + bytes > data.byteLength) throw new Error(`Indoor Bike Data zu kurz (${data.byteLength} Byte)`);
    const value = read(at);
    at += bytes;
    return value;
  };
  const u8 = (): number => take(1, (o) => data.getUint8(o));
  const u16 = (): number => take(2, (o) => data.getUint16(o, true));
  const s16 = (): number => take(2, (o) => data.getInt16(o, true));
  const u24 = (): number => take(3, (o) => data.getUint16(o, true) + data.getUint8(o + 2) * 65_536);

  const flags = u16();
  const has = (bit: number): boolean => (flags & bit) !== 0;
  const result: IndoorBikeData = {};
  if (!has(BIKE_FLAG.moreData)) result.speed = u16() / 100;
  if (has(BIKE_FLAG.averageSpeed)) u16();
  if (has(BIKE_FLAG.cadence)) result.cadence = u16() / 2;
  if (has(BIKE_FLAG.averageCadence)) u16();
  if (has(BIKE_FLAG.distance)) result.distance = u24();
  if (has(BIKE_FLAG.resistance)) result.resistance = s16();
  if (has(BIKE_FLAG.power)) result.power = s16();
  if (has(BIKE_FLAG.averagePower)) result.averagePower = s16();
  if (has(BIKE_FLAG.energy)) {
    const total = u16();
    if (total !== 0xffff) result.energy = total;
    u16();
    u8();
  }
  if (has(BIKE_FLAG.heartRate)) result.heartRate = u8();
  if (has(BIKE_FLAG.metabolicEquivalent)) u8();
  if (has(BIKE_FLAG.elapsed)) result.elapsed = u16();
  if (has(BIKE_FLAG.remaining)) u16();
  return result;
}

/** Gegenstück für die Demo und die Tests: Tempo, Trittfrequenz, Leistung, Puls. */
export function encodeIndoorBikeData({ speed, cadence, power, heartRate }: IndoorBikeData): Uint8Array {
  const bytes: number[] = [];
  const word = (value: number): void => void bytes.push(value & 0xff, (value >> 8) & 0xff);
  let flags = speed === undefined ? BIKE_FLAG.moreData : 0;
  if (cadence !== undefined) flags |= BIKE_FLAG.cadence;
  if (power !== undefined) flags |= BIKE_FLAG.power;
  if (heartRate !== undefined) flags |= BIKE_FLAG.heartRate;
  word(flags);
  if (speed !== undefined) word(Math.round(speed * 100));
  if (cadence !== undefined) word(Math.round(cadence * 2));
  if (power !== undefined) word(Math.round(power));
  if (heartRate !== undefined) bytes.push(Math.round(heartRate));
  return Uint8Array.from(bytes);
}

/** Ohne neues Paket gilt ein Wert nach dieser Zeit als unbekannt, ms. */
export const STALE_MS = 3500;

class BikeDataDecoder implements PacketDecoder {
  private readonly seen = new Map<Metric, number>();

  decode(data: DataView, now: number): DecodedPacket {
    const { speed, cadence, power, heartRate } = parseIndoorBikeData(data);
    const measurements: Measurement[] = [];
    const add = (metric: Metric, value: number | undefined | null): void => {
      // Fehlt das Feld, kommt es womöglich im nächsten Paket (More Data): nichts ändern.
      if (value === undefined) return;
      this.seen.set(metric, now);
      measurements.push({ metric, value });
    };
    add('power', power);
    add('cadence', cadence);
    add('speed', speed);
    add('heartRate', heartRate === 0 ? null : heartRate);
    const parts = [
      power !== undefined && `${power} W`,
      cadence !== undefined && `${cadence} U/min`,
      speed !== undefined && `${speed.toFixed(1)} km/h`,
      heartRate !== undefined && `Puls ${heartRate}`,
    ].filter(Boolean);
    return { text: parts.join(', ') || 'ohne bekannte Werte', measurements };
  }

  tick(now: number): Measurement[] {
    const gone: Measurement[] = [];
    for (const [metric, at] of this.seen) {
      if (now - at < STALE_MS) continue;
      this.seen.delete(metric);
      gone.push({ metric, value: null });
    }
    return gone;
  }

  reset(): void {
    this.seen.clear();
  }
}

export const indoorBikeProfile: SensorProfile = {
  service: SERVICE.fitnessMachine,
  characteristic: CHARACTERISTIC.indoorBikeData,
  required: true,
  createDecoder: () => new BikeDataDecoder(),
};

export interface TrainerFeatures {
  /** Set Indoor Bike Simulation Parameters (Steigung). */
  sim: boolean;
  /** Set Target Power (ERG). */
  erg: boolean;
}

/** Feature: zwei uint32; im zweiten (Target Setting) Bit 3 = Zielleistung, Bit 13 = Simulation. */
export function parseFeature(data: DataView): TrainerFeatures | null {
  if (data.byteLength < 8) return null;
  const targets = data.getUint32(4, true);
  return { erg: (targets & (1 << 3)) !== 0, sim: (targets & (1 << 13)) !== 0 };
}

export interface PowerRange {
  min: number;
  max: number;
  step: number;
}

export function parsePowerRange(data: DataView): PowerRange | null {
  if (data.byteLength < 6) return null;
  const range = { min: data.getInt16(0, true), max: data.getInt16(2, true), step: data.getUint16(4, true) };
  return range.max > range.min ? range : null;
}

export const OPCODE = {
  requestControl: 0x00,
  reset: 0x01,
  setTargetPower: 0x05,
  start: 0x07,
  stop: 0x08,
  simulation: 0x11,
  response: 0x80,
} as const;

export const RESULT_TEXT: Readonly<Record<number, string>> = {
  1: 'ok',
  2: 'Befehl nicht unterstützt',
  3: 'ungültiger Wert',
  4: 'fehlgeschlagen',
  5: 'keine Erlaubnis',
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

export interface Simulation {
  /** Steigung als Anteil (0.05 = 5 %), schon mit der Steigungsstärke verrechnet. */
  grade: number;
  crr: number;
  /** Luftwiderstandsbeiwert der Spezifikation in kg/m: ½ · Luftdichte · CdA. */
  cw: number;
}

/**
 * 0x11: Wind sint16 (0,001 m/s), Steigung sint16 (0,01 %), Crr uint8 (0,0001), Cw uint8 (0,01 kg/m).
 * Die Steigung wird auf 0,1 % gerundet, damit nicht jede Winzigkeit ein neuer Befehl wird.
 */
export function simulationCommand({ grade, crr, cw }: Simulation): Uint8Array {
  const data = new DataView(new ArrayBuffer(7));
  data.setUint8(0, OPCODE.simulation);
  data.setInt16(1, 0, true);
  data.setInt16(3, clamp(Math.round(grade * 1000), -400, 400) * 10, true);
  data.setUint8(5, clamp(Math.round(crr * 10_000), 0, 255));
  data.setUint8(6, clamp(Math.round(cw * 100), 0, 255));
  return new Uint8Array(data.buffer);
}

/** 0x05: Zielleistung sint16 in W, auf den Bereich des Geräts begrenzt. */
export function targetPowerCommand(watts: number, range: PowerRange | null = null): Uint8Array {
  let value = Math.round(watts);
  if (range) value = clamp(value, range.min, range.max);
  const data = new DataView(new ArrayBuffer(3));
  data.setUint8(0, OPCODE.setTargetPower);
  data.setInt16(1, clamp(value, -32_768, 32_767), true);
  return new Uint8Array(data.buffer);
}

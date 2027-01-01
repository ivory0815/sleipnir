import type { DecodedPacket, Measurement, PacketDecoder, SensorProfile } from './types';
import { CHARACTERISTIC, SERVICE } from './uuids';

/** CSC Measurement (0x2A5B). */

export interface WheelData {
  revolutions: number; // uint32
  eventTime: number; // uint16, 1/1024 s
}

export interface CrankData {
  revolutions: number; // uint16
  eventTime: number; // uint16, 1/1024 s
}

export interface CscMeasurement {
  flags: number;
  wheel: WheelData | null;
  crank: CrankData | null;
}

export class PacketError extends Error {}

const FLAG_WHEEL = 0x01;
const FLAG_CRANK = 0x02;

export function parseCsc(data: DataView): CscMeasurement {
  if (data.byteLength < 1) throw new PacketError('Leeres Paket');
  const flags = data.getUint8(0);
  const hasWheel = (flags & FLAG_WHEEL) !== 0;
  const hasCrank = (flags & FLAG_CRANK) !== 0;
  const expected = 1 + (hasWheel ? 6 : 0) + (hasCrank ? 4 : 0);
  if (data.byteLength < expected) {
    throw new PacketError(`Paket zu kurz: ${data.byteLength} statt ${expected} Byte`);
  }

  let offset = 1;
  let wheel: WheelData | null = null;
  let crank: CrankData | null = null;
  if (hasWheel) {
    wheel = {
      revolutions: data.getUint32(offset, true),
      eventTime: data.getUint16(offset + 4, true),
    };
    offset += 6;
  }
  if (hasCrank) {
    crank = {
      revolutions: data.getUint16(offset, true),
      eventTime: data.getUint16(offset + 2, true),
    };
  }
  return { flags, wheel, crank };
}

/** Gegenstück zu parseCsc, für Demo-Quelle und Tests. */
export function encodeCsc(input: { wheel?: WheelData | null; crank?: CrankData | null }): Uint8Array {
  const { wheel, crank } = input;
  const bytes = new Uint8Array(1 + (wheel ? 6 : 0) + (crank ? 4 : 0));
  const view = new DataView(bytes.buffer);
  view.setUint8(0, (wheel ? FLAG_WHEEL : 0) | (crank ? FLAG_CRANK : 0));
  let offset = 1;
  if (wheel) {
    view.setUint32(offset, wheel.revolutions, true);
    view.setUint16(offset + 4, wheel.eventTime, true);
    offset += 6;
  }
  if (crank) {
    view.setUint16(offset, crank.revolutions, true);
    view.setUint16(offset + 2, crank.eventTime, true);
  }
  return bytes;
}

export type CadenceVerdict =
  | 'baseline' // erstes Paket, noch kein Vergleich möglich
  | 'accepted'
  | 'duplicate' // Zähler und Event-Zeit unverändert
  | 'no-revolution' // Event-Zeit neu, aber keine Umdrehung
  | 'resumed' // erste Umdrehung nach einer Pause
  | 'rejected'; // unplausibel, z. B. Sensor-Reset

export interface CadenceUpdate {
  verdict: CadenceVerdict;
  rpm: number | null;
}

const TICKS_PER_MS = 1.024;
const MAX_RPM = 220;
/** Ohne neue Umdrehung gilt die Kurbel nach dieser Zeit als stehend. */
const STALL_MS = 3000;
/**
 * Bei 20 bis 30 U/min liegen 2 bis 3 s zwischen zwei Umdrehungen, und Pakete kommen
 * nur etwa im Sekundentakt. Dort wird die Frist deshalb verlängert, höchstens hierauf.
 */
const MAX_STALL_MS = 4500;
const NOTIFY_SLACK_MS = 1250;
/** uint16 bei 1/1024 s läuft nach 64 s über; danach ist die Zeitdifferenz mehrdeutig. */
const MAX_GAP_MS = 60_000;
/** So viel darf die Sensorzeit der Empfangszeit vorauseilen (gestaute Pakete). */
const CLOCK_SLACK_MS = 5000;

export class CadenceCalculator {
  private rpm: number | null = null;
  /** Letzte echte Umdrehung und deren Empfangszeit; Bezug für die nächste. */
  private reference: { crank: CrankData; at: number } | null = null;
  private lastRevolutionAt: number | null = null;

  reset(): void {
    this.rpm = null;
    this.reference = null;
    this.lastRevolutionAt = null;
  }

  get value(): number | null {
    return this.rpm;
  }

  /** Setzt den Wert nach ausbleibenden Umdrehungen auf 0. */
  tick(now: number): number | null {
    if (this.lastRevolutionAt !== null && now - this.lastRevolutionAt > this.stallTimeout()) {
      this.rpm = 0;
    }
    return this.rpm;
  }

  update(crank: CrankData, now: number): CadenceUpdate {
    this.tick(now);
    const reference = this.reference;
    if (!reference) {
      this.reference = { crank, at: now };
      this.lastRevolutionAt = now;
      return this.result('baseline');
    }

    const revolutions = (crank.revolutions - reference.crank.revolutions) & 0xffff;
    const ticks = (crank.eventTime - reference.crank.eventTime) & 0xffff;
    const elapsed = now - reference.at;

    // Bezug nicht verschieben: gemessen wird immer von Umdrehung zu Umdrehung.
    if (revolutions === 0) return this.result(ticks === 0 ? 'duplicate' : 'no-revolution');

    this.reference = { crank, at: now };

    if (elapsed > MAX_GAP_MS) return this.resume(now);

    const durationMs = ticks / TICKS_PER_MS;
    const rpm = (revolutions * 60_000) / durationMs; // ticks = 0 ergibt Infinity
    if (rpm > MAX_RPM || durationMs > elapsed + CLOCK_SLACK_MS) {
      // Alter Wert bleibt bis zum Ablauf der Frist stehen, neuer Bezug ist gesetzt.
      return this.result('rejected');
    }
    // Der Mittelwert über eine Pause wäre irreführend niedrig.
    if (durationMs / revolutions > MAX_STALL_MS) return this.resume(now);

    this.rpm = rpm;
    this.lastRevolutionAt = now;
    return this.result('accepted');
  }

  private resume(now: number): CadenceUpdate {
    this.rpm = 0;
    this.lastRevolutionAt = now;
    return this.result('resumed');
  }

  private stallTimeout(): number {
    if (!this.rpm) return STALL_MS;
    return Math.min(MAX_STALL_MS, Math.max(STALL_MS, 60_000 / this.rpm + NOTIFY_SLACK_MS));
  }

  private result(verdict: CadenceVerdict): CadenceUpdate {
    return { verdict, rpm: this.rpm };
  }
}

const VERDICT_TEXT: Readonly<Record<CadenceVerdict, string>> = {
  baseline: 'Startwert',
  accepted: 'gültig',
  duplicate: 'Wiederholung',
  'no-revolution': 'keine neue Umdrehung',
  resumed: 'Neustart nach Pause',
  rejected: 'Sprung verworfen',
};

export class CscDecoder implements PacketDecoder {
  private readonly cadence = new CadenceCalculator();

  decode(data: DataView, now: number): DecodedPacket {
    const { wheel, crank } = parseCsc(data);
    const parts: string[] = [];
    if (wheel) parts.push(`Rad ${wheel.revolutions} @ ${wheel.eventTime}`);
    if (!crank) {
      parts.push('keine Kurbeldaten im Paket');
      return { text: parts.join(' · '), measurements: this.tick(now) };
    }
    const { verdict, rpm } = this.cadence.update(crank, now);
    parts.push(
      `Kurbel ${crank.revolutions} @ ${crank.eventTime}`,
      VERDICT_TEXT[verdict],
      rpm === null ? '– U/min' : `${rpm.toFixed(1).replace('.', ',')} U/min`,
    );
    return { text: parts.join(' · '), measurements: this.measurements() };
  }

  tick(now: number): Measurement[] {
    this.cadence.tick(now);
    return this.measurements();
  }

  reset(): void {
    this.cadence.reset();
  }

  private measurements(): Measurement[] {
    return [{ metric: 'cadence', value: this.cadence.value }];
  }
}

export const cscProfile: SensorProfile = {
  service: SERVICE.cyclingSpeedCadence,
  characteristic: CHARACTERISTIC.cscMeasurement,
  required: true,
  createDecoder: () => new CscDecoder(),
};

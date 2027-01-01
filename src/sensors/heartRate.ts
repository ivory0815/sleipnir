import { PacketError } from './csc';
import type { DecodedPacket, Measurement, PacketDecoder, SensorProfile } from './types';
import { CHARACTERISTIC, SERVICE } from './uuids';

/** Heart Rate Measurement (0x2A37). */
export interface HeartRateMeasurement {
  bpm: number;
  /** null = Sensor meldet keinen Hautkontakt-Status. */
  contact: boolean | null;
  energyKj: number | null;
  rrIntervalsMs: number[];
}

export function parseHeartRate(data: DataView): HeartRateMeasurement {
  if (data.byteLength < 1) throw new PacketError('Leeres Paket');
  const flags = data.getUint8(0);
  const wide = (flags & 0x01) !== 0;
  const hasEnergy = (flags & 0x08) !== 0;
  const expected = 1 + (wide ? 2 : 1) + (hasEnergy ? 2 : 0);
  if (data.byteLength < expected) {
    throw new PacketError(`Paket zu kurz: ${data.byteLength} statt ${expected} Byte`);
  }

  const bpm = wide ? data.getUint16(1, true) : data.getUint8(1);
  let offset = wide ? 3 : 2;
  let energyKj: number | null = null;
  if (hasEnergy) {
    energyKj = data.getUint16(offset, true);
    offset += 2;
  }
  const rrIntervalsMs: number[] = [];
  if ((flags & 0x10) !== 0) {
    for (; offset + 2 <= data.byteLength; offset += 2) {
      rrIntervalsMs.push((data.getUint16(offset, true) / 1024) * 1000);
    }
  }
  return {
    bpm,
    contact: (flags & 0x04) !== 0 ? (flags & 0x02) !== 0 : null,
    energyKj,
    rrIntervalsMs,
  };
}

const STALE_MS = 5000;

export class HeartRateDecoder implements PacketDecoder {
  private bpm: number | null = null;
  private lastAt = 0;

  decode(data: DataView, now: number): DecodedPacket {
    const { bpm, contact, energyKj, rrIntervalsMs } = parseHeartRate(data);
    // 0 bzw. fehlender Hautkontakt heißt "kein Messwert", nicht "Puls 0".
    this.bpm = bpm > 0 && contact !== false ? bpm : null;
    this.lastAt = now;
    const parts = [`Puls ${bpm}`];
    if (contact !== null) parts.push(contact ? 'Hautkontakt' : 'kein Hautkontakt');
    if (energyKj !== null) parts.push(`${energyKj} kJ`);
    if (rrIntervalsMs.length > 0) {
      parts.push(`RR ${rrIntervalsMs.map((ms) => Math.round(ms)).join('/')} ms`);
    }
    return { text: parts.join(' · '), measurements: this.measurements() };
  }

  tick(now: number): Measurement[] {
    if (now - this.lastAt > STALE_MS) this.bpm = null;
    return this.measurements();
  }

  reset(): void {
    this.bpm = null;
  }

  private measurements(): Measurement[] {
    return [{ metric: 'heartRate', value: this.bpm }];
  }
}

export const heartRateProfile: SensorProfile = {
  service: SERVICE.heartRate,
  characteristic: CHARACTERISTIC.heartRateMeasurement,
  required: true,
  createDecoder: () => new HeartRateDecoder(),
};

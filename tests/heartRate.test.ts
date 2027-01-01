import { describe, expect, it } from 'vitest';
import { PacketError } from '../src/sensors/csc';
import { HeartRateDecoder, parseHeartRate } from '../src/sensors/heartRate';

const view = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

describe('parseHeartRate', () => {
  it('liest 8-Bit-Werte', () => {
    expect(parseHeartRate(view(0x00, 142))).toEqual({
      bpm: 142,
      contact: null,
      energyKj: null,
      rrIntervalsMs: [],
    });
  });

  it('liest 16-Bit-Werte', () => {
    expect(parseHeartRate(view(0x01, 0x2c, 0x01)).bpm).toBe(300);
  });

  it('liest Hautkontakt, Energie und RR-Abstände', () => {
    expect(parseHeartRate(view(0x1e, 120, 0x10, 0x00, 0x00, 0x02, 0x00, 0x04))).toEqual({
      bpm: 120,
      contact: true,
      energyKj: 16,
      rrIntervalsMs: [500, 1000],
    });
    expect(parseHeartRate(view(0x04, 0)).contact).toBe(false);
  });

  it('meldet zu kurze Pakete', () => {
    expect(() => parseHeartRate(view())).toThrow(PacketError);
    expect(() => parseHeartRate(view(0x01, 80))).toThrow(PacketError);
    expect(() => parseHeartRate(view(0x08, 80, 1))).toThrow(PacketError);
  });
});

describe('HeartRateDecoder', () => {
  it('meldet Puls 0 und fehlenden Kontakt als unbekannt', () => {
    const decoder = new HeartRateDecoder();
    expect(decoder.decode(view(0x00, 0), 0).measurements[0]?.value).toBeNull();
    expect(decoder.decode(view(0x04, 80), 0).measurements[0]?.value).toBeNull();
    expect(decoder.decode(view(0x06, 80), 0).measurements[0]?.value).toBe(80);
  });

  it('lässt alte Werte ablaufen', () => {
    const decoder = new HeartRateDecoder();
    decoder.decode(view(0x00, 80), 1000);
    expect(decoder.tick(5000)[0]?.value).toBe(80);
    expect(decoder.tick(6100)[0]?.value).toBeNull();
  });
});

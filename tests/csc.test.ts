import { describe, expect, it } from 'vitest';
import { CadenceCalculator, CscDecoder, encodeCsc, PacketError, parseCsc } from '../src/sensors/csc';

const view = (...bytes: number[]) => new DataView(new Uint8Array(bytes).buffer);

describe('parseCsc', () => {
  it('liest reine Kurbeldaten', () => {
    expect(parseCsc(view(0x02, 0x34, 0x12, 0x00, 0x04))).toEqual({
      flags: 2,
      wheel: null,
      crank: { revolutions: 0x1234, eventTime: 1024 },
    });
  });

  it('überspringt Rad-Daten vor den Kurbeldaten', () => {
    const result = parseCsc(view(0x03, 0x78, 0x56, 0x34, 0x12, 0x01, 0x02, 0x0a, 0x00, 0x00, 0x08));
    expect(result.wheel).toEqual({ revolutions: 0x12345678, eventTime: 0x0201 });
    expect(result.crank).toEqual({ revolutions: 10, eventTime: 2048 });
  });

  it('kommt mit reinen Rad-Daten und leeren Flags zurecht', () => {
    expect(parseCsc(view(0x01, 1, 0, 0, 0, 2, 0)).crank).toBeNull();
    expect(parseCsc(view(0x00))).toEqual({ flags: 0, wheel: null, crank: null });
  });

  it('beachtet den Offset des DataView', () => {
    const buffer = new Uint8Array([0xff, 0xff, 0x02, 5, 0, 6, 0]).buffer;
    expect(parseCsc(new DataView(buffer, 2)).crank).toEqual({ revolutions: 5, eventTime: 6 });
  });

  it('meldet leere und zu kurze Pakete', () => {
    expect(() => parseCsc(view())).toThrow(PacketError);
    expect(() => parseCsc(view(0x02, 1, 0, 0))).toThrow(PacketError);
    expect(() => parseCsc(view(0x03, 1, 0, 0, 0, 1, 0))).toThrow(PacketError);
  });

  it('ist die Umkehrung von encodeCsc', () => {
    const input = {
      wheel: { revolutions: 4_000_000_000, eventTime: 65_535 },
      crank: { revolutions: 65_535, eventTime: 1 },
    };
    const parsed = parseCsc(new DataView(encodeCsc(input).buffer as ArrayBuffer));
    expect(parsed).toEqual({ flags: 3, ...input });
  });
});

describe('CadenceCalculator', () => {
  const crank = (revolutions: number, eventTime: number) => ({
    revolutions: revolutions & 0xffff,
    eventTime: Math.round(eventTime) & 0xffff,
  });

  it('kennt nach dem ersten Paket noch keinen Wert', () => {
    const calc = new CadenceCalculator();
    expect(calc.update(crank(100, 500), 0)).toEqual({ verdict: 'baseline', rpm: null });
  });

  it('rechnet 60 und 90 U/min', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    expect(calc.update(crank(1, 1024), 1000).rpm).toBeCloseTo(60);
    expect(calc.update(crank(4, 3072), 3000).rpm).toBeCloseTo(90);
  });

  it('übersteht den Überlauf der Umdrehungen', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(65_535, 0), 0);
    expect(calc.update(crank(65_537, 1024), 1000)).toEqual({ verdict: 'accepted', rpm: 120 });
  });

  it('übersteht den Überlauf der Event-Zeit', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(10, 65_000), 0);
    expect(calc.update(crank(11, 65_000 + 1024), 1000)).toEqual({ verdict: 'accepted', rpm: 60 });
  });

  it('übersteht den gleichzeitigen Überlauf beider Zähler', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(65_535, 65_535), 0);
    expect(calc.update(crank(65_536, 65_535 + 1024), 1000).rpm).toBe(60);
  });

  it('hält den Wert bei doppelten Paketen und fällt erst nach etwa 3 s auf 0', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    calc.update(crank(1, 683), 667);
    const rpm = calc.value;
    expect(rpm).toBeCloseTo(90, 0);
    expect(calc.update(crank(1, 683), 1667)).toEqual({ verdict: 'duplicate', rpm });
    expect(calc.update(crank(1, 683), 2667)).toEqual({ verdict: 'duplicate', rpm });
    expect(calc.tick(3600)).toBe(rpm);
    expect(calc.tick(3700)).toBe(0);
    expect(calc.update(crank(1, 683), 3800)).toEqual({ verdict: 'duplicate', rpm: 0 });
  });

  it('fällt auch ganz ohne weitere Pakete auf 0', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    expect(calc.tick(2900)).toBeNull();
    expect(calc.tick(3100)).toBe(0);
  });

  it('misst von Umdrehung zu Umdrehung, wenn nur die Event-Zeit weiterläuft', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    expect(calc.update(crank(0, 1024), 1000).verdict).toBe('no-revolution');
    expect(calc.update(crank(1, 2048), 2000).rpm).toBe(30);
  });

  it.each([20, 22, 25, 30])('flackert bei %i U/min im Sekundentakt nicht auf 0', (rpm) => {
    const calc = new CadenceCalculator();
    const interval = 60_000 / rpm;
    const seen: (number | null)[] = [];
    for (let now = 0; now <= 60_000; now += 250) {
      if (now % 1000 === 0) {
        const revolutions = Math.floor(now / interval);
        calc.update(crank(revolutions, revolutions * interval * 1.024), now);
      }
      if (now > 7000) seen.push(calc.tick(now));
    }
    for (const value of seen) expect(value).toBeCloseTo(rpm, 0);
  });

  it('zeigt nach einer Pause keinen gemittelten Zwischenwert', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    calc.update(crank(1, 1024), 1000);
    expect(calc.update(crank(2, 1024 + 10_240), 11_000)).toEqual({ verdict: 'resumed', rpm: 0 });
    expect(calc.update(crank(3, 1024 + 11_264), 12_000)).toEqual({ verdict: 'accepted', rpm: 60 });
  });

  it('traut der Event-Zeit nach mehr als 60 s Pause nicht', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    calc.update(crank(1, 1024), 1000);
    // 65 s später: modulo 64 s sähe das nach 1 s und 60 U/min aus.
    expect(calc.update(crank(2, 1024 + 66_560), 66_000)).toEqual({ verdict: 'resumed', rpm: 0 });
  });

  it('verwirft einen Sensor-Reset und misst danach weiter', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(500, 30_000), 0);
    calc.update(crank(501, 31_024), 1000);
    expect(calc.update(crank(0, 0), 2000)).toEqual({ verdict: 'rejected', rpm: 60 });
    expect(calc.update(crank(1, 768), 2750)).toEqual({ verdict: 'accepted', rpm: 80 });
  });

  it('verwirft Umdrehungen ohne Zeitfortschritt', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    calc.update(crank(1, 1024), 1000);
    expect(calc.update(crank(2, 1024), 2000)).toEqual({ verdict: 'rejected', rpm: 60 });
  });

  it('verwirft eine Sensorzeit, die weit vor der Empfangszeit liegt', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    expect(calc.update(crank(30, 30_720), 1000).verdict).toBe('rejected');
  });

  it('akzeptiert gestaute Pakete, die kurz hintereinander ankommen', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 2000);
    expect(calc.update(crank(1, 1024), 2010).rpm).toBe(60);
    expect(calc.update(crank(2, 2048), 2020).rpm).toBe(60);
  });

  it('beginnt nach reset() mit einem neuen Startwert', () => {
    const calc = new CadenceCalculator();
    calc.update(crank(0, 0), 0);
    calc.update(crank(1, 1024), 1000);
    calc.reset();
    expect(calc.value).toBeNull();
    expect(calc.update(crank(900, 5), 2000)).toEqual({ verdict: 'baseline', rpm: null });
  });
});

describe('CscDecoder', () => {
  const packet = (input: Parameters<typeof encodeCsc>[0]) =>
    new DataView(encodeCsc(input).buffer as ArrayBuffer);

  it('wertet Pakete mit Rad- und Kurbeldaten aus', () => {
    const decoder = new CscDecoder();
    const wheel = { revolutions: 7, eventTime: 9 };
    decoder.decode(packet({ wheel, crank: { revolutions: 1, eventTime: 0 } }), 0);
    const result = decoder.decode(packet({ wheel, crank: { revolutions: 2, eventTime: 1024 } }), 1000);
    expect(result.measurements).toEqual([{ metric: 'cadence', value: 60 }]);
    expect(result.text).toContain('Rad 7 @ 9');
    expect(result.text).toContain('60,0 U/min');
  });

  it('benennt fehlende Kurbeldaten', () => {
    const result = new CscDecoder().decode(packet({ wheel: { revolutions: 1, eventTime: 1 } }), 0);
    expect(result.text).toContain('keine Kurbeldaten');
    expect(result.measurements).toEqual([{ metric: 'cadence', value: null }]);
  });
});

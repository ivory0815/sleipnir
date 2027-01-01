import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTrainerSource } from '../src/sensors/bleSource';
import { createRideDemo } from '../src/sensors/demoSource';
import {
  encodeIndoorBikeData,
  parseFeature,
  parseIndoorBikeData,
  parsePowerRange,
  simulationCommand,
  STALE_MS,
  targetPowerCommand,
} from '../src/sensors/ftms';
import { RESPONSE_TIMEOUT_MS, WRITE_EVERY_MS } from '../src/sensors/trainerControl';
import type { SensorEvent } from '../src/sensors/types';
import { CHARACTERISTIC, SERVICE } from '../src/sensors/uuids';
import { FakeBluetooth, FakeCharacteristic, FakeDevice, FakeService } from './fakeGatt';

const view = (...bytes: number[]): DataView => new DataView(Uint8Array.from(bytes).buffer);

describe('Indoor Bike Data (0x2AD2)', () => {
  it('Tempo, Trittfrequenz und Leistung', () => {
    // Flags 0x0044: Bit 0 = 0 (Tempo dabei), Bit 2 Trittfrequenz, Bit 6 Leistung.
    expect(parseIndoorBikeData(view(0x44, 0x00, 0xc4, 0x09, 0xb4, 0x00, 0xfa, 0x00))).toEqual({ speed: 25, cadence: 90, power: 250 });
  });

  it('alle Felder in der Reihenfolge der Spezifikation', () => {
    const data = view(
      0xfe, 0x1f, // Flags: Bits 1 bis 12, Bit 0 = 0
      0xe8, 0x03, // 10,00 km/h
      0x01, 0x00, // Ø Tempo
      0xa0, 0x00, // 80 U/min
      0x02, 0x00, // Ø Trittfrequenz
      0x01, 0x00, 0x01, // 65537 m
      0x05, 0x00, // Widerstand 5
      0x38, 0xff, // -200 W
      0x03, 0x00, // Ø Leistung
      0x0a, 0x00, 0x0b, 0x00, 0x0c, // Energie
      0x8c, // Puls 140
      0x50, // MET
      0x3c, 0x00, // 60 s
      0x78, 0x00, // Restzeit
    );
    expect(parseIndoorBikeData(data)).toEqual({ speed: 10, cadence: 80, distance: 65_537, resistance: 5, power: -200, averagePower: 3, energy: 10, heartRate: 140, elapsed: 60 });
  });

  it('More Data: ohne Tempo, nur die genannten Felder', () => {
    expect(parseIndoorBikeData(view(0x41, 0x00, 0x2c, 0x01))).toEqual({ power: 300 });
    expect(parseIndoorBikeData(view(0x01, 0x02, 0x78))).toEqual({ heartRate: 120 });
  });

  it('lehnt zu kurze Pakete ab', () => {
    expect(() => parseIndoorBikeData(view(0x44, 0x00, 0xc4))).toThrow(/zu kurz/);
  });

  it('Gegenrichtung für die Demo', () => {
    const packet = encodeIndoorBikeData({ speed: 31.5, cadence: 87.5, power: 210, heartRate: 133 });
    expect(parseIndoorBikeData(new DataView(packet.buffer as ArrayBuffer))).toEqual({ speed: 31.5, cadence: 87.5, power: 210, heartRate: 133 });
  });
});

describe('Feature, Bereich und Befehle', () => {
  it('liest Steuerbarkeit aus dem zweiten Feld (Bit 3 Leistung, Bit 13 Simulation)', () => {
    expect(parseFeature(view(0, 0, 0, 0, 0x08, 0x20, 0, 0))).toEqual({ erg: true, sim: true });
    expect(parseFeature(view(0, 0, 0, 0, 0x04, 0, 0, 0))).toEqual({ erg: false, sim: false });
    expect(parseFeature(view(0, 0))).toBeNull();
    expect(parsePowerRange(view(25, 0, 0x20, 0x03, 5, 0))).toEqual({ min: 25, max: 800, step: 5 });
  });

  it('Simulationsparameter: 0x11, Wind, Steigung 0,01 %, Crr 0,0001, Cw 0,01', () => {
    // 5 % = 500 = 0x01F4, Crr 0,005 = 50, Cw 0,21 = 21
    expect([...simulationCommand({ grade: 0.05, crr: 0.005, cw: 0.21 })]).toEqual([0x11, 0, 0, 0xf4, 0x01, 50, 21]);
    // -3 % = -300 = 0xFED4
    expect([...simulationCommand({ grade: -0.03, crr: 0.005, cw: 0.21 })].slice(3, 5)).toEqual([0xd4, 0xfe]);
    expect([...simulationCommand({ grade: 9, crr: 1, cw: 9 })].slice(3)).toEqual([0xa0, 0x0f, 255, 255]);
  });

  it('Zielleistung: 0x05, sint16, im Bereich des Geräts', () => {
    expect([...targetPowerCommand(250)]).toEqual([0x05, 0xfa, 0x00]);
    expect([...targetPowerCommand(2000, { min: 25, max: 800, step: 5 })]).toEqual([0x05, 0x20, 0x03]);
    expect([...targetPowerCommand(0, { min: 25, max: 800, step: 5 })]).toEqual([0x05, 25, 0]);
  });
});

interface Options {
  /** Target Setting Features, erstes Byte und zweites. */
  targets?: [number, number];
  controlPoint?: boolean;
}

function createTrainer({ targets = [0x08, 0x20], controlPoint = true }: Options = {}) {
  const device = new FakeDevice('Rolle-Test');
  const server = device.gatt;
  const feature = new FakeCharacteristic(CHARACTERISTIC.fitnessMachineFeature, ['read'], server, [0, 0, 0, 0, targets[0], targets[1], 0, 0]);
  const bike = new FakeCharacteristic(CHARACTERISTIC.indoorBikeData, ['notify'], server);
  const point = new FakeCharacteristic(CHARACTERISTIC.fitnessMachineControlPoint, ['write', 'indicate'], server);
  const status = new FakeCharacteristic(CHARACTERISTIC.fitnessMachineStatus, ['notify'], server);
  const writes: number[][] = [];
  /** Ergebnis je Befehlscode; null = keine Antwort. */
  const answers = new Map<number, number | null>();
  let open = 0;
  let overlapped = false;
  point.writeValueWithResponse = async (data: BufferSource) => {
    server.assertConnected();
    if (!point.notifying) throw new Error('Antworten nicht abonniert');
    if (open++ > 0) overlapped = true;
    const bytes = [...new Uint8Array(data as Uint8Array<ArrayBuffer>)];
    writes.push(bytes);
    await Promise.resolve();
    open--;
    const result = answers.has(bytes[0]!) ? answers.get(bytes[0]!)! : 1;
    if (result !== null) setTimeout(() => point.notify([0x80, bytes[0]!, result]), 5);
  };
  server.services = [new FakeService(SERVICE.fitnessMachine, controlPoint ? [feature, bike, point, status] : [feature, bike])];
  const bluetooth = new FakeBluetooth(device);
  const { source, control } = createTrainerSource(() => bluetooth);
  const events: SensorEvent[] = [];
  source.subscribe((event) => events.push(event));
  const last = (metric: string) => events.flatMap((event) => (event.type === 'measurement' && event.measurement.metric === metric ? [event.measurement.value] : [])).at(-1);
  return { device, bike, point, status, writes, answers, source, control, events, last, bluetooth, overlapped: () => overlapped };
}

const run = (ms = 100) => vi.advanceTimersByTimeAsync(ms);
const sim = (grade: number) => ({ kind: 'sim', grade, crr: 0.005, cw: 0.21 }) as const;
const opcodes = (writes: number[][]) => writes.map(([code]) => code);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Rolle über nachgebautes GATT', () => {
  it('fragt nach dem Fitnessgerät, liefert Leistung und verwirft alte Werte', async () => {
    const trainer = createTrainer();
    await trainer.source.connect();
    await run();
    expect(trainer.bluetooth.requests[0]).toMatchObject({ filters: [{ services: [SERVICE.fitnessMachine] }] });
    expect(trainer.source.status.state).toBe('connected');
    expect(trainer.control.state).toBe('ready');
    // Ohne Fahrt bleibt die Rolle in Ruhe.
    expect(trainer.writes).toEqual([]);
    trainer.bike.notify(encodeIndoorBikeData({ speed: 30, cadence: 90, power: 200 }));
    expect([trainer.last('power'), trainer.last('cadence'), trainer.last('speed')]).toEqual([200, 90, 30]);
    await run(STALE_MS + 300);
    expect([trainer.last('power'), trainer.last('cadence')]).toEqual([null, null]);
  });

  it('fordert Kontrolle an, startet, schreibt nacheinander und höchstens einmal je Sekunde', async () => {
    const trainer = createTrainer();
    await trainer.source.connect();
    await run();
    trainer.control.drive(sim(0.02));
    await run();
    expect(opcodes(trainer.writes)).toEqual([0x00, 0x07, 0x11]);
    expect(trainer.control.state).toBe('active');
    for (let step = 0; step < 20; step++) {
      trainer.control.drive(sim(0.03 + step / 1000));
      await run(20);
    }
    expect(trainer.writes).toHaveLength(3);
    await run(WRITE_EVERY_MS);
    // Nur der neueste Stand: 4,9 % = 490
    expect(trainer.writes.slice(3)).toEqual([[0x11, 0, 0, 0xea, 0x01, 50, 21]]);
    trainer.control.drive(sim(0.049));
    await run(3000);
    expect(trainer.writes).toHaveLength(4);
    expect(trainer.overlapped()).toBe(false);
    // Befehle und Antworten stehen im Rohprotokoll.
    expect(trainer.events.some((event) => event.type === 'raw' && event.text === 'Antwort auf 0x11: ok')).toBe(true);
  });

  it('ERG, Pause und Ende: leicht stellen, anhalten, Kontrolle zurückgeben', async () => {
    const trainer = createTrainer();
    await trainer.source.connect();
    await run();
    trainer.control.drive({ kind: 'erg', watts: 220 });
    await run();
    expect(trainer.writes.at(-1)).toEqual([0x05, 220, 0]);
    trainer.control.drive({ kind: 'idle' });
    await run(WRITE_EVERY_MS);
    expect(trainer.writes.at(-1)).toEqual([0x11, 0, 0, 0, 0, 50, 21]);
    trainer.writes.length = 0;
    trainer.control.release();
    await run();
    expect(trainer.writes.map((bytes) => bytes.slice(0, 2))).toEqual([[0x11, 0], [0x08, 0x01], [0x01]]);
    expect(trainer.control.state).toBe('ready');
    await run(5000);
    expect(trainer.writes).toHaveLength(3);
  });

  it('fordert nach einem Abbruch die Kontrolle neu an und schickt den Stand wieder', async () => {
    const trainer = createTrainer();
    await trainer.source.connect();
    await run();
    trainer.control.drive({ kind: 'erg', watts: 180 });
    await run();
    trainer.writes.length = 0;
    trainer.device.drop();
    expect(trainer.control.state).toBe('offline');
    await run(5000);
    expect(trainer.source.status.state).toBe('connected');
    expect(trainer.writes).toEqual([[0x00], [0x07], [0x05, 180, 0]]);
  });

  it('merkt sich nichts, was ohne Verbindung verlangt wurde', async () => {
    const trainer = createTrainer();
    trainer.control.drive({ kind: 'erg', watts: 300 });
    await trainer.source.connect();
    await run(2000);
    expect(trainer.writes).toEqual([]);
  });

  it('Status „Kontrolle verloren“ und Antwort „keine Erlaubnis“ führen zu neuer Anforderung', async () => {
    const trainer = createTrainer();
    await trainer.source.connect();
    await run();
    trainer.control.drive({ kind: 'erg', watts: 180 });
    await run(2000);
    trainer.writes.length = 0;
    trainer.status.notify([0xff]);
    await run();
    expect(opcodes(trainer.writes)).toEqual([0x00, 0x07, 0x05]);
    trainer.writes.length = 0;
    trainer.answers.set(0x05, 5);
    trainer.control.drive({ kind: 'erg', watts: 200 });
    await run(1500);
    trainer.answers.delete(0x05);
    await run(2500);
    expect(opcodes(trainer.writes)).toContain(0x00);
    expect(trainer.writes.at(-1)).toEqual([0x05, 200, 0]);
  });

  it('verweigerte Kontrolle: sichtbar, mit Abstand erneut, nicht im Sekundenfeuer', async () => {
    const trainer = createTrainer();
    trainer.answers.set(0x00, 4);
    await trainer.source.connect();
    await run();
    for (let step = 0; step < 100; step++) {
      trainer.control.drive(sim(0.01));
      await run(100);
    }
    expect(trainer.control.state).toBe('refused');
    expect(trainer.writes.length).toBeLessThanOrEqual(3);
    trainer.answers.delete(0x00);
    await run(6000);
    expect(trainer.control.state).toBe('active');
  });

  it('ohne Antwort geht es nach der Frist weiter', async () => {
    const trainer = createTrainer();
    trainer.answers.set(0x11, null);
    await trainer.source.connect();
    await run();
    trainer.control.drive(sim(0.02));
    await run(RESPONSE_TIMEOUT_MS + 500);
    trainer.answers.delete(0x11);
    await run(3000);
    expect(opcodes(trainer.writes).filter((code) => code === 0x11)).toHaveLength(2);
  });

  it('nur ERG: statt Steigung wird leicht gestellt', async () => {
    const trainer = createTrainer({ targets: [0x08, 0x00] });
    await trainer.source.connect();
    await run();
    expect(trainer.control.features).toEqual({ erg: true, sim: false });
    trainer.control.drive(sim(0.08));
    await run();
    expect(trainer.writes.at(-1)).toEqual([0x05, 50, 0]);
  });

  it.each([{ targets: [0x00, 0x00] as [number, number] }, { controlPoint: false }])('ohne Steuerung (%o): misst weiter, schreibt nie', async (options) => {
    const trainer = createTrainer(options);
    await trainer.source.connect();
    await run();
    trainer.control.drive(sim(0.05));
    trainer.bike.notify(encodeIndoorBikeData({ power: 150 }));
    await run(3000);
    trainer.control.release();
    expect(trainer.writes).toEqual([]);
    expect(trainer.last('power')).toBe(150);
    expect(['unsupported', 'offline']).toContain(trainer.control.state);
  });
});

describe('Simulierte Rolle', () => {
  it('hält im ERG die Zielleistung und reagiert auf die Steigung', async () => {
    const { trainer, control } = createRideDemo();
    const values: Record<string, number | null> = {};
    trainer.subscribe((event) => {
      if (event.type === 'measurement') values[event.measurement.metric] = event.measurement.value;
    });
    await trainer.connect();
    control.drive({ kind: 'erg', watts: 230 });
    await run(15_000);
    expect(control.state).toBe('active');
    expect(values['power']).toBeGreaterThan(225);
    expect(values['power']).toBeLessThan(235);
    control.drive(sim(0.06));
    await run(8000);
    expect(values['power']).toBeGreaterThan(245);
    trainer.disconnect();
    expect(values['power']).toBeNull();
    expect(control.state).toBe('offline');
  });
});

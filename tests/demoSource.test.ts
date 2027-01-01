import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CadenceCalculator, parseCsc } from '../src/sensors/csc';
import { CrankSimulator, createRideDemo, DemoSource } from '../src/sensors/demoSource';

describe('CrankSimulator', () => {
  it.each([25, 60, 90, 110])('ergibt über den echten Parser %i U/min', (rpm) => {
    const simulator = new CrankSimulator();
    const calc = new CadenceCalculator();
    const values: number[] = [];
    // 3 Minuten: beide Zähler laufen dabei über.
    for (let now = 0; now <= 180_000; now += 1000) {
      const { crank } = parseCsc(new DataView(simulator.packet().buffer as ArrayBuffer));
      const update = calc.update(crank!, now);
      expect(update.verdict).not.toBe('rejected');
      if (now > 10_000) values.push(update.rpm!);
      simulator.advance(1000, rpm);
    }
    for (const value of values) expect(Math.abs(value - rpm)).toBeLessThan(0.5);
  });
});

describe('DemoSource', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('liefert Rohpakete und Trittfrequenz, auch nach doppeltem Start nur einfach', async () => {
    const demo = new DemoSource();
    let packets = 0;
    let cadence: number | null = null;
    demo.subscribe((event) => {
      if (event.type === 'raw') packets++;
      if (event.type === 'measurement') cadence = event.measurement.value;
    });
    await demo.connect();
    await demo.connect();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(packets).toBe(10);
    expect(cadence).toBeGreaterThan(65);
    demo.disconnect();
    expect(cadence).toBeNull();
    await vi.advanceTimersByTimeAsync(5000);
    expect(packets).toBe(10);
  });

  it('Demo-Fahrt liefert Trittfrequenz und plausiblen Puls', async () => {
    const { trainer, heartRate } = createRideDemo();
    const values: Record<string, number | null> = {};
    for (const source of [trainer, heartRate]) {
      source.subscribe((event) => {
        if (event.type === 'measurement') values[event.measurement.metric] = event.measurement.value;
      });
      await source.connect();
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect(values['cadence']).toBeGreaterThan(80);
    expect(values['heartRate']).toBeGreaterThan(110);
    expect(values['heartRate']).toBeLessThan(160);
    trainer.disconnect();
    heartRate.disconnect();
    expect(values).toMatchObject({ cadence: null, power: null, heartRate: null });
  });
});

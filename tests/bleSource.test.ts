import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { batteryProfile } from '../src/sensors/battery';
import { BleSensorSource } from '../src/sensors/bleSource';
import { ATTEMPT_TIMEOUT_MS, STABLE_MS } from '../src/sensors/connection';
import { cscProfile, encodeCsc } from '../src/sensors/csc';
import type { SensorEvent } from '../src/sensors/types';
import { ALL_SERVICES, CHARACTERISTIC, SERVICE } from '../src/sensors/uuids';
import { FakeBluetooth, FakeCharacteristic, FakeDevice, FakeService } from './fakeGatt';

function createSensor() {
  const device = new FakeDevice('CSC-Test');
  const csc = new FakeCharacteristic(CHARACTERISTIC.cscMeasurement, ['notify'], device.gatt);
  const battery = new FakeCharacteristic(CHARACTERISTIC.batteryLevel, ['read', 'notify'], device.gatt, [87]);
  device.gatt.services = [
    new FakeService(SERVICE.cyclingSpeedCadence, [csc]),
    new FakeService(SERVICE.battery, [battery]),
  ];
  return { device, csc, battery };
}

function createSource(device: FakeDevice) {
  const bluetooth = new FakeBluetooth(device);
  const source = new BleSensorSource(
    {
      id: 'cadence',
      label: 'Trittfrequenz',
      filters: [{ services: [SERVICE.cyclingSpeedCadence] }],
      profiles: [cscProfile, batteryProfile],
    },
    () => bluetooth,
  );
  const events: SensorEvent[] = [];
  source.subscribe((event) => events.push(event));
  const raw = () =>
    events.filter((event) => event.type === 'raw' && event.characteristic === CHARACTERISTIC.cscMeasurement);
  const lastValue = (metric: string) =>
    events
      .flatMap((event) => (event.type === 'measurement' && event.measurement.metric === metric ? [event.measurement.value] : []))
      .at(-1);
  return { source, bluetooth, events, raw, lastValue };
}

const crank = (revolutions: number, eventTime: number) => encodeCsc({ crank: { revolutions, eventTime } });
/** Lässt anstehende Promises durchlaufen, ohne die Uhr nennenswert zu bewegen. */
const settle = () => vi.advanceTimersByTimeAsync(1);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('BleSensorSource', () => {
  it('verbindet, listet Dienste und liefert Trittfrequenz und Batterie', async () => {
    const { device, csc } = createSensor();
    const { source, events, lastValue } = createSource(device);
    await source.connect();
    await settle();

    expect(source.status).toMatchObject({ state: 'connected', deviceName: 'CSC-Test', drops: 0 });
    expect(events.find((event) => event.type === 'services')).toMatchObject({
      services: [
        { uuid: SERVICE.cyclingSpeedCadence, characteristics: [{ properties: ['notify'] }] },
        { uuid: SERVICE.battery, characteristics: [{ properties: ['read', 'notify'] }] },
      ],
    });
    expect(lastValue('battery')).toBe(87);

    csc.notify(crank(1, 0));
    await vi.advanceTimersByTimeAsync(1000);
    csc.notify(crank(2, 1024));
    expect(lastValue('cadence')).toBe(60);
    await vi.advanceTimersByTimeAsync(3500);
    expect(lastValue('cadence')).toBe(0);
    source.disconnect();
  });

  it('fragt alle Dienste an, mit Filter und mit "alle Geräte"', async () => {
    const { device } = createSensor();
    const { source, bluetooth } = createSource(device);
    await source.connect();
    await source.connect({ showAllDevices: true });
    expect(bluetooth.requests[0]).toEqual({
      filters: [{ services: [SERVICE.cyclingSpeedCadence] }],
      optionalServices: [...ALL_SERVICES],
    });
    expect(bluetooth.requests[1]).toEqual({ acceptAllDevices: true, optionalServices: [...ALL_SERVICES] });
    source.disconnect();
  });

  it('verbindet nach Abbruch neu und liefert jedes Paket genau einmal', async () => {
    const { device, csc } = createSensor();
    const { source, raw, lastValue } = createSource(device);
    await source.connect();
    await settle();

    for (let round = 1; round <= 3; round++) {
      csc.notify(crank(round, 0));
      device.drop();
      expect(source.status).toMatchObject({ state: 'reconnecting', drops: round, connectedSince: null });
      expect(lastValue('cadence') ?? null).toBeNull();
      expect(csc.listenerCount).toBe(0);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(source.status.state).toBe('connected');
      expect(csc.listenerCount).toBe(1);
    }

    const before = raw().length;
    csc.notify(crank(50, 100));
    expect(raw().length).toBe(before + 1);
    source.disconnect();
  });

  it('berechnet über einen Reconnect hinweg keinen Sprung', async () => {
    const { device, csc } = createSensor();
    const { source, raw, lastValue } = createSource(device);
    await source.connect();
    await settle();
    csc.notify(crank(100, 0));
    device.drop();
    await vi.advanceTimersByTimeAsync(1100);
    csc.notify(crank(102, 1024));
    expect(raw().at(-1)).toMatchObject({ text: expect.stringContaining('Startwert') });
    expect(lastValue('cadence') ?? null).toBeNull();
    source.disconnect();
  });

  it('wartet zwischen Fehlversuchen immer länger', async () => {
    const { device } = createSensor();
    const { source } = createSource(device);
    await source.connect();
    await vi.advanceTimersByTimeAsync(STABLE_MS);
    device.gatt.plan = ['fail', 'fail', 'fail'];
    device.drop();
    expect(device.gatt.connectCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(999);
    expect(device.gatt.connectCalls).toBe(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(device.gatt.connectCalls).toBe(2);
    await vi.advanceTimersByTimeAsync(2000);
    expect(device.gatt.connectCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(3900);
    expect(device.gatt.connectCalls).toBe(3);
    await vi.advanceTimersByTimeAsync(200);
    expect(device.gatt.connectCalls).toBe(4);
    await vi.advanceTimersByTimeAsync(8100);
    expect(source.status).toMatchObject({ state: 'connected', drops: 1, failedAttempts: 3 });
    source.disconnect();
  });

  it('gibt einen hängenden Verbindungsversuch auf', async () => {
    const { device } = createSensor();
    device.gatt.plan = ['hang'];
    const { source } = createSource(device);
    await source.connect();
    await vi.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS + 10);
    expect(source.status).toMatchObject({ state: 'reconnecting', failedAttempts: 1 });
    await vi.advanceTimersByTimeAsync(1100);
    expect(source.status.state).toBe('connected');
    source.disconnect();
  });

  it('versucht es weiter, wenn die Verbindung beim Abonnieren abreißt', async () => {
    const { device, csc } = createSensor();
    const original = csc.startNotifications.bind(csc);
    csc.startNotifications = () => {
      csc.startNotifications = original;
      device.drop();
      return new Promise(() => {});
    };
    const { source } = createSource(device);
    await source.connect();
    await settle();
    expect(source.status).toMatchObject({ state: 'reconnecting', drops: 0, failedAttempts: 1 });
    expect(csc.listenerCount).toBe(0);
    await vi.advanceTimersByTimeAsync(1100);
    expect(source.status.state).toBe('connected');
    expect(csc.listenerCount).toBe(1);
    source.disconnect();
  });

  it('manuelles Neuverbinden zählt nicht als Abbruch', async () => {
    const { device, csc } = createSensor();
    const { source } = createSource(device);
    await source.connect();
    await settle();
    source.reconnect();
    source.reconnect();
    await vi.advanceTimersByTimeAsync(500);
    expect(source.status).toMatchObject({ state: 'connected', drops: 0, failedAttempts: 0 });
    expect(device.gatt.connectCalls).toBe(2);
    expect(csc.listenerCount).toBe(1);
    source.disconnect();
  });

  it('bleibt nach manuellem Trennen getrennt und lässt sich ohne Auswahl neu verbinden', async () => {
    const { device, csc } = createSensor();
    const { source, bluetooth, raw } = createSource(device);
    await source.connect();
    await settle();
    source.disconnect();
    expect(source.status).toMatchObject({ state: 'disconnected', drops: 0 });
    csc.notify(crank(1, 1));
    expect(raw()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(device.gatt.connectCalls).toBe(1);

    source.reconnect();
    await settle();
    expect(source.status.state).toBe('connected');
    expect(bluetooth.requests).toHaveLength(1);
    source.disconnect();
  });

  it('bricht auch einen wartenden Neuversuch beim Trennen ab', async () => {
    const { device } = createSensor();
    const { source } = createSource(device);
    await source.connect();
    await settle();
    device.drop();
    source.disconnect();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(device.gatt.connectCalls).toBe(1);
    expect(source.status.state).toBe('disconnected');
  });

  it('bemerkt einen Abbruch auch ohne Ereignis', async () => {
    const { device } = createSensor();
    const { source } = createSource(device);
    await source.connect();
    await settle();
    device.gatt.connected = false;
    await vi.advanceTimersByTimeAsync(300);
    expect(source.status).toMatchObject({ state: 'reconnecting', drops: 1 });
    source.disconnect();
  });

  it('zieht den nächsten Versuch vor, wenn die Seite sichtbar wird', async () => {
    const { device } = createSensor();
    const { source } = createSource(device);
    await source.connect();
    await settle();
    device.drop();
    source.wake();
    await settle();
    expect(source.status.state).toBe('connected');
    source.disconnect();
  });

  it('kommt ohne Auflisten der Dienste aus', async () => {
    const { device, csc } = createSensor();
    device.gatt.listingBroken = true;
    const { source } = createSource(device);
    await source.connect();
    await settle();
    expect(source.status.state).toBe('connected');
    expect(csc.notifying).toBe(true);
    source.disconnect();
  });

  it('meldet ein Gerät ohne CSC-Dienst, statt endlos neu zu verbinden', async () => {
    const { device } = createSensor();
    device.gatt.services = device.gatt.services.slice(1);
    const { source } = createSource(device);
    await source.connect();
    await settle();
    expect(source.status.state).toBe('connected');
    expect(source.status.message).toContain('0x2A5B');
    source.disconnect();
  });

  it('funktioniert ohne Batteriedienst', async () => {
    const { device } = createSensor();
    device.gatt.services = device.gatt.services.slice(0, 1);
    const { source, lastValue } = createSource(device);
    await source.connect();
    await settle();
    expect(source.status).toMatchObject({ state: 'connected', message: null });
    expect(lastValue('battery')).toBeUndefined();
    source.disconnect();
  });

  it('behält die Verbindung, wenn die Geräteauswahl abgebrochen wird', async () => {
    const { device } = createSensor();
    const { source, bluetooth } = createSource(device);
    await source.connect();
    await settle();
    bluetooth.next = new DOMException('abgebrochen', 'NotFoundError');
    await source.connect();
    expect(source.status.state).toBe('connected');
    source.disconnect();
  });

  it('meldet fehlendes Web Bluetooth verständlich', async () => {
    const source = new BleSensorSource({ id: 'x', label: 'x', filters: [], profiles: [] }, () => undefined);
    await source.connect();
    expect(source.status.state).toBe('error');
    expect(source.status.message).toContain('Bluefy');
  });

  it('erklärt nackte Browser-Meldungen wie "2" und lässt sie im Protokoll', async () => {
    const { device } = createSensor();
    device.gatt.connect = () => Promise.reject('2');
    const { source, bluetooth, events } = createSource(device);
    await source.connect();
    await settle();
    expect(source.status.state).toBe('reconnecting');
    expect(source.status.message).toMatch(/^Sensor nicht erreichbar\. .*erneut tippen\. \(Browser meldet: 2\)$/);
    expect(events).toContainEqual(expect.objectContaining({ type: 'info', text: 'Verbindungsversuch fehlgeschlagen: 2' }));
    source.disconnect();

    bluetooth.next = new Error('2');
    await source.connect();
    expect(source.status.state).toBe('disconnected');
    expect(source.status.message).toContain('Sensor nicht erreichbar');
  });

  it('protokolliert kaputte Pakete, ohne abzustürzen', async () => {
    const { device, csc } = createSensor();
    const { source, raw } = createSource(device);
    await source.connect();
    await settle();
    csc.notify([0x02, 0x01]);
    expect(raw().at(-1)).toMatchObject({ text: expect.stringContaining('zu kurz') });
    expect(source.status.state).toBe('connected');
    source.disconnect();
  });
});

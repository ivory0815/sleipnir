import { BaseSource } from './baseSource';
import { batteryProfile } from './battery';
import { BleConnection, type GattSession } from './connection';
import { cscProfile } from './csc';
import { discover, type DiscoveredCharacteristic } from './discovery';
import { indoorBikeProfile, parseFeature, parsePowerRange } from './ftms';
import {
  browserBluetooth,
  type BluetoothApi,
  type DeviceFilter,
  type GattDevice,
  type GattServer,
  type RequestOptions,
} from './gatt';
import { heartRateProfile } from './heartRate';
import { TrainerControl } from './trainerControl';
import type { ConnectOptions, PacketDecoder, SensorProfile } from './types';
import { ALL_SERVICES, CHARACTERISTIC, nameOf, SERVICE, shortUuid } from './uuids';

export interface BleSourceConfig {
  id: string;
  label: string;
  filters: DeviceFilter[];
  profiles: SensorProfile[];
  /** Was der Nutzer tun kann, wenn der Sensor nicht antwortet. */
  wakeHint?: string;
  /** Nach den Profilen, für alles, was mehr als Zuhören braucht (Steuerung der Rolle). */
  attach?(link: AttachContext): Promise<void>;
  /** Die Verbindung steht nicht mehr. */
  detach?(): void;
}

export interface AttachContext {
  characteristics: readonly DiscoveredCharacteristic[];
  session: GattSession;
  /** Ins Rohprotokoll. */
  raw(characteristic: string, data: Uint8Array, text: string): void;
  info(text: string): void;
}

const TEXT_CHARACTERISTICS: readonly string[] = [
  CHARACTERISTIC.manufacturerName,
  CHARACTERISTIC.modelNumber,
  CHARACTERISTIC.firmwareRevision,
];

const TICK_MS = 250;

export class BleSensorSource extends BaseSource {
  readonly kind = 'ble';
  readonly id: string;
  readonly label: string;

  private device: GattDevice | null = null;
  private connection: BleConnection | null = null;
  private ticker: ReturnType<typeof setInterval> | null = null;
  private readonly decoders: { profile: SensorProfile; decoder: PacketDecoder }[];

  constructor(
    private readonly config: BleSourceConfig,
    private readonly bluetooth: () => BluetoothApi | undefined = browserBluetooth,
  ) {
    super();
    this.id = config.id;
    this.label = config.label;
    this.decoders = config.profiles.map((profile) => ({
      profile,
      decoder: profile.createDecoder(),
    }));
  }

  async connect(options: ConnectOptions = {}): Promise<void> {
    const api = this.bluetooth();
    if (!api) {
      this.updateStatus({
        state: 'error',
        message: 'Dieser Browser bietet kein Web Bluetooth. Auf dem iPad bitte Bluefy verwenden.',
      });
      return;
    }

    const before = this.status;
    // Eine bestehende Verbindung läuft weiter, solange nichts Neues ausgewählt ist.
    if (!this.connection) this.updateStatus({ state: 'choosing', message: null });
    let device: GattDevice;
    try {
      device = await api.requestDevice(requestOptions(this.config, options));
    } catch (error) {
      const text = describeChooserError(error) ?? this.unreachable(error);
      this.info(text);
      if (!this.connection) {
        this.updateStatus({ state: before.state === 'disconnected' ? 'disconnected' : 'idle', message: text });
      }
      return;
    }

    this.stop();
    this.device = device;
    this.updateStatus({ deviceName: device.name || 'Ohne Namen' });
    this.info(`Gerät ausgewählt: ${device.name || 'Ohne Namen'}`);
    this.open(device).start();
  }

  reconnect(): void {
    if (!this.device) return;
    this.info('Manuell neu verbinden');
    if (this.connection) this.connection.restart();
    else this.open(this.device).start();
  }

  disconnect(): void {
    if (!this.connection) return;
    this.stop();
    this.info('Manuell getrennt');
  }

  /** Von der App aufgerufen, wenn die Seite wieder sichtbar wird. */
  wake(): void {
    this.connection?.verify();
    this.connection?.nudge();
  }

  private open(device: GattDevice): BleConnection {
    const connection = new BleConnection(device, {
      setup: (server, session) => this.setup(server, session),
      onStatus: (status) => {
        if (status.state !== 'connected') {
          this.config.detach?.();
          this.clearMeasurements();
        }
        this.updateStatus({
          state: status.state,
          connectedSince: status.connectedSince,
          nextRetryAt: status.nextRetryAt,
          // Beim Verbinden gesetzte Hinweise (fehlender Dienst) stehen lassen.
          message: status.state === 'connected' ? this.status.message : status.message,
        });
        if (status.state === 'connected') this.info('Verbunden');
      },
      onDrop: () => {
        this.updateStatus({ drops: this.status.drops + 1 });
        this.info('Verbindung abgebrochen');
      },
      onFailedAttempt: (error) => {
        this.updateStatus({ failedAttempts: this.status.failedAttempts + 1 });
        this.info(`Verbindungsversuch fehlgeschlagen: ${describe(error)}`);
        return this.unreachable(error);
      },
    });
    this.connection = connection;
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    return connection;
  }

  /** Bluefy meldet teils nur Zahlen wie "2". Die Ursache ist unbekannt, also keine behaupten. */
  private unreachable(error: unknown): string {
    const hint = this.config.wakeHint ?? 'Sensor aufwecken und erneut tippen.';
    return `Sensor nicht erreichbar. ${hint} (Browser meldet: ${describe(error)})`;
  }

  private stop(): void {
    if (this.ticker !== null) clearInterval(this.ticker);
    this.ticker = null;
    this.connection?.dispose();
    this.connection = null;
  }

  private tick(): void {
    this.connection?.verify();
    if (this.status.state !== 'connected') return;
    const now = Date.now();
    for (const { decoder } of this.decoders) this.emitMeasurements(decoder.tick(now), now);
  }

  private async setup(server: GattServer, session: GattSession): Promise<void> {
    for (const { decoder } of this.decoders) decoder.reset();
    const required = this.config.profiles.filter((profile) => profile.required);
    const { services, characteristics } = await discover(
      server,
      required.map((profile) => profile.service),
    );
    if (!session.active) return;
    if (server.connected === false) throw new Error('Verbindung beim Aufbau verloren');
    this.emit({ type: 'services', services });

    let missing: string | null = null;
    // Nacheinander: gleichzeitige GATT-Befehle lehnen manche Browser ab.
    for (const { profile, decoder } of this.decoders) {
      const found = characteristics.find(
        (entry) => entry.service === profile.service && entry.uuid === profile.characteristic,
      );
      if (!found) {
        if (profile.required) {
          missing = `Verbunden, aber ${nameOf(profile.characteristic)} (${shortUuid(profile.characteristic)}) fehlt. Falsches Gerät?`;
        }
        continue;
      }
      const receive = (value: DataView): void => this.receive(profile, decoder, value);
      try {
        // Abonnieren, wenn möglich; bei unklaren Properties trotzdem versuchen.
        if (profile.required || found.properties.includes('notify')) {
          session.listen(found.handle, receive);
          await found.handle.startNotifications();
        }
      } catch (error) {
        if (profile.required) throw error;
        this.info(`${nameOf(profile.characteristic)}: Abo nicht möglich (${describe(error)})`);
      }
      if (!session.active) return;
      if (found.properties.includes('read')) {
        try {
          const value = await found.handle.readValue();
          // Mit Abo kommt der Wert je nach Browser zusätzlich als Ereignis. Das ergibt nur
          // eine doppelte Protokollzeile; sich darauf zu verlassen, wäre riskanter.
          if (session.active) receive(value);
        } catch (error) {
          this.info(`${nameOf(profile.characteristic)}: Lesen nicht möglich (${describe(error)})`);
        }
      }
      if (!session.active) return;
    }

    for (const entry of characteristics) {
      if (!TEXT_CHARACTERISTICS.includes(entry.uuid)) continue;
      try {
        const value = await entry.handle.readValue();
        if (!session.active) return;
        const text = new TextDecoder().decode(value).replace(/\0+$/, '');
        this.info(`${nameOf(entry.uuid)}: ${text}`);
      } catch {
        // Nur Zusatzinfo.
      }
    }
    if (!session.active) return;
    await this.config.attach?.({
      characteristics,
      session,
      raw: (characteristic, data, text) => this.emit({ type: 'raw', at: Date.now(), characteristic, data, text }),
      info: (text) => this.info(text),
    });
    if (!session.active) return;
    this.updateStatus({ message: missing });
    if (missing) this.info(missing);
  }

  private receive(profile: SensorProfile, decoder: PacketDecoder, value: DataView): void {
    const now = Date.now();
    // Kopie: der Browser darf den Puffer nach dem Ereignis wiederverwenden.
    const data = new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
    let text: string;
    try {
      const packet = decoder.decode(new DataView(data.buffer), now);
      text = packet.text;
      this.emitMeasurements(packet.measurements, now);
    } catch (error) {
      text = `Nicht lesbar: ${describe(error)}`;
    }
    this.emit({ type: 'raw', at: now, characteristic: profile.characteristic, data, text });
  }
}

export function requestOptions(config: BleSourceConfig, options: ConnectOptions): RequestOptions {
  const optionalServices = [...ALL_SERVICES];
  return options.showAllDevices
    ? { acceptAllDevices: true, optionalServices }
    : { filters: config.filters, optionalServices };
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message || error.name : String(error);
}

/** null = kein bekannter Fall. */
function describeChooserError(error: unknown): string | null {
  const name = error instanceof Error ? error.name : '';
  if (name === 'NotFoundError') return 'Kein Gerät ausgewählt oder keines gefunden.';
  if (name === 'SecurityError' || name === 'NotAllowedError') {
    return `Bluetooth ist nicht erlaubt (${describe(error)}). HTTPS und Berechtigung prüfen.`;
  }
  return null;
}

export function createCadenceSource(): BleSensorSource {
  return new BleSensorSource({
    id: 'cadence',
    label: 'Trittfrequenz',
    filters: [{ services: [SERVICE.cyclingSpeedCadence] }],
    profiles: [cscProfile, batteryProfile],
    wakeHint: 'Kurbel drehen und erneut tippen.',
  });
}

export function createHeartRateSource(): BleSensorSource {
  return new BleSensorSource({
    id: 'heartRate',
    label: 'Puls',
    filters: [{ services: [SERVICE.heartRate] }],
    profiles: [heartRateProfile, batteryProfile],
    wakeHint: 'Gurt anlegen und erneut tippen.',
  });
}

export function createTrainerSource(bluetooth: () => BluetoothApi | undefined = browserBluetooth): { source: BleSensorSource; control: TrainerControl } {
  const control = new TrainerControl();
  const source = new BleSensorSource({
    id: 'trainer',
    label: 'Rolle',
    filters: [{ services: [SERVICE.fitnessMachine] }],
    profiles: [indoorBikeProfile, batteryProfile],
    wakeHint: 'Rolle einschalten, kurz treten, andere Apps trennen und erneut tippen.',
    attach: (context) => attachControl(control, context),
    detach: () => control.detach(),
  }, bluetooth);
  return { source, control };
}

const bytesOf = (value: DataView): Uint8Array => new Uint8Array(value.buffer, value.byteOffset, value.byteLength).slice();
const hexOf = (data: Uint8Array): string => [...data].map((byte) => byte.toString(16).padStart(2, '0')).join(' ');

/** Feature und Leistungsbereich lesen, Control Point und Status abonnieren. Fehlt etwas, läuft die Fahrt ohne Steuerung. */
async function attachControl(control: TrainerControl, { characteristics, session, raw, info }: AttachContext): Promise<void> {
  const find = (id: string) => characteristics.find((entry) => entry.service === SERVICE.fitnessMachine && entry.uuid === id)?.handle;
  const read = async (id: string): Promise<DataView | null> => {
    try {
      const value = await find(id)?.readValue();
      if (!value) return null;
      raw(id, bytesOf(value), `${nameOf(id)}: ${hexOf(bytesOf(value))}`);
      return value;
    } catch (error) {
      info(`${nameOf(id)}: Lesen nicht möglich (${describe(error)})`);
      return null;
    }
  };
  const feature = await read(CHARACTERISTIC.fitnessMachineFeature);
  const range = await read(CHARACTERISTIC.supportedPowerRange);
  if (!session.active) return;
  const point = find(CHARACTERISTIC.fitnessMachineControlPoint);
  if (!point) return info('Die Rolle hat keinen Control Point: Sie lässt sich nicht steuern.');
  try {
    session.listen(point, (value) => raw(CHARACTERISTIC.fitnessMachineControlPoint, bytesOf(value), control.receive(value)));
    await point.startNotifications();
  } catch (error) {
    return info(`Steuerung nicht möglich, Antworten nicht abonnierbar (${describe(error)})`);
  }
  const status = find(CHARACTERISTIC.fitnessMachineStatus);
  if (status) {
    try {
      session.listen(status, (value) => {
        raw(CHARACTERISTIC.fitnessMachineStatus, bytesOf(value), 'Status');
        control.machineStatus(value);
      });
      await status.startNotifications();
    } catch {
      // Nur Zusatz: Ohne Status fällt verlorene Kontrolle erst an der Antwort auf.
    }
  }
  if (!session.active) return;
  const parsed = feature && parseFeature(feature);
  control.attach({
    async write(data) {
      raw(CHARACTERISTIC.fitnessMachineControlPoint, data, 'Befehl');
      const copy = new Uint8Array(data);
      if (point.writeValueWithResponse) await point.writeValueWithResponse(copy);
      else await point.writeValue!(copy);
    },
    log: info,
  }, parsed, range && parsePowerRange(range));
  info(`Steuerung: Steigung ${control.features.sim ? 'ja' : 'nein'}, Zielleistung ${control.features.erg ? 'ja' : 'nein'}${parsed ? '' : ' (angenommen, Feature nicht lesbar)'}`);
}

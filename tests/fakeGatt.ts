import type {
  BluetoothApi,
  GattCharacteristic,
  GattDevice,
  GattServer,
  GattService,
  RequestOptions,
} from '../src/sensors/gatt';

/**
 * Fake-GATT. Die Characteristic-Objekte bleiben über Reconnects hinweg dieselben: das ist
 * der ungünstigste Fall, weil vergessene Listener dann doppelte Ereignisse liefern.
 */

export class FakeCharacteristic extends EventTarget implements GattCharacteristic {
  value: DataView | null = null;
  writeValueWithResponse?: (data: BufferSource) => Promise<void>;
  notifying = false;
  listenerCount = 0;
  readonly properties: object;

  constructor(
    readonly uuid: string,
    properties: string[],
    private readonly server: FakeServer,
    private readonly initial: number[] = [],
  ) {
    super();
    this.properties = Object.fromEntries(properties.map((name) => [name, true]));
  }

  override addEventListener(type: string, listener: (event: Event) => void): void {
    this.listenerCount++;
    super.addEventListener(type, listener);
  }

  override removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listenerCount--;
    super.removeEventListener(type, listener);
  }

  async readValue(): Promise<DataView> {
    this.server.assertConnected();
    return new DataView(new Uint8Array(this.initial).buffer);
  }

  async startNotifications(): Promise<this> {
    this.server.assertConnected();
    this.notifying = true;
    return this;
  }

  notify(bytes: Uint8Array | number[]): void {
    this.value = new DataView(new Uint8Array(bytes).buffer);
    this.dispatchEvent(new Event('characteristicvaluechanged'));
  }
}

export class FakeService implements GattService {
  constructor(
    readonly uuid: string,
    readonly characteristics: FakeCharacteristic[],
  ) {}

  async getCharacteristics(): Promise<FakeCharacteristic[]> {
    return this.characteristics;
  }

  async getCharacteristic(uuid: string): Promise<FakeCharacteristic> {
    const found = this.characteristics.find((entry) => entry.uuid === uuid);
    if (!found) throw new DOMException('fehlt', 'NotFoundError');
    return found;
  }
}

export class FakeServer implements GattServer {
  connected = false;
  connectCalls = 0;
  /** Nächste Versuche: 'fail' lehnt ab, 'hang' antwortet nie. Leer = klappt. */
  plan: ('ok' | 'fail' | 'hang')[] = [];
  services: FakeService[] = [];
  /** Bildet Browser nach, die getPrimaryServices() ohne Argument nicht können. */
  listingBroken = false;

  constructor(private readonly device: FakeDevice) {}

  assertConnected(): void {
    if (!this.connected) throw new DOMException('getrennt', 'NetworkError');
  }

  async connect(): Promise<this> {
    this.connectCalls++;
    const step = this.plan.shift() ?? 'ok';
    if (step === 'hang') return new Promise(() => {});
    if (step === 'fail') throw new DOMException('nicht erreichbar', 'NetworkError');
    this.connected = true;
    return this;
  }

  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.device.dispatchEvent(new Event('gattserverdisconnected'));
  }

  async getPrimaryServices(): Promise<FakeService[]> {
    this.assertConnected();
    if (this.listingBroken) throw new DOMException('nicht unterstützt', 'NotSupportedError');
    return this.services;
  }

  async getPrimaryService(uuid: string): Promise<FakeService> {
    this.assertConnected();
    const found = this.services.find((entry) => entry.uuid === uuid);
    if (!found) throw new DOMException('fehlt', 'NotFoundError');
    return found;
  }
}

export class FakeDevice extends EventTarget implements GattDevice {
  readonly gatt: FakeServer;

  constructor(readonly name: string) {
    super();
    this.gatt = new FakeServer(this);
  }

  /** Verbindungsabbruch von außen, z. B. Sensor außer Reichweite. */
  drop(): void {
    this.gatt.disconnect();
  }
}

export class FakeBluetooth implements BluetoothApi {
  readonly requests: RequestOptions[] = [];
  next: GattDevice | Error;

  constructor(device: GattDevice) {
    this.next = device;
  }

  async requestDevice(options: RequestOptions): Promise<GattDevice> {
    this.requests.push(options);
    if (this.next instanceof Error) throw this.next;
    return this.next;
  }
}

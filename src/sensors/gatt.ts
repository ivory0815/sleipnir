/**
 * Der Teil von Web Bluetooth, den die App benutzt. Eigene Typen, weil TypeScript keine
 * mitliefert und Tests so ein kleines Fake-GATT einsetzen können.
 */

export interface GattCharacteristic {
  readonly uuid: string;
  readonly properties: object;
  readonly value?: DataView | null;
  readValue(): Promise<DataView>;
  startNotifications(): Promise<unknown>;
  /** Bluefy kennt teils nur writeValue. */
  writeValueWithResponse?(data: BufferSource): Promise<void>;
  writeValue?(data: BufferSource): Promise<void>;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export interface GattService {
  readonly uuid: string;
  getCharacteristic(uuid: string): Promise<GattCharacteristic>;
  getCharacteristics(): Promise<GattCharacteristic[]>;
}

export interface GattServer {
  readonly connected: boolean;
  connect(): Promise<GattServer>;
  disconnect(): void;
  getPrimaryService(uuid: string): Promise<GattService>;
  getPrimaryServices(): Promise<GattService[]>;
}

export interface GattDevice {
  readonly name?: string | null;
  readonly gatt?: GattServer | null;
  addEventListener(type: string, listener: (event: Event) => void): void;
  removeEventListener(type: string, listener: (event: Event) => void): void;
}

export interface DeviceFilter {
  services?: string[];
  namePrefix?: string;
}

export type RequestOptions =
  | { filters: DeviceFilter[]; optionalServices: string[] }
  | { acceptAllDevices: true; optionalServices: string[] };

export interface BluetoothApi {
  requestDevice(options: RequestOptions): Promise<GattDevice>;
  /** Nur in Bluefy, nicht Teil des Standards. */
  setScreenDimEnabled?(enabled: boolean): unknown;
}

export function browserBluetooth(): BluetoothApi | undefined {
  return (navigator as Navigator & { bluetooth?: BluetoothApi }).bluetooth;
}

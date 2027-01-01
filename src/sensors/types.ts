/**
 * Schnittstelle zwischen Sensoren und Rest der App.
 *
 * - SensorSource: liefert Messwerte, egal ob per Bluetooth oder simuliert.
 * - PacketDecoder/SensorProfile: wertet die Rohpakete einer Characteristic aus.
 *
 * Ein weiterer Dienst, z. B. Cycling Power (0x1818), braucht nur ein weiteres SensorProfile und
 * eine BleSourceConfig, keine Änderung an der Verbindung.
 */

export type Metric = 'cadence' | 'heartRate' | 'battery' | 'power' | 'speed';

export interface Measurement {
  metric: Metric;
  /** null = derzeit kein gültiger Wert bekannt. */
  value: number | null;
}

export interface DecodedPacket {
  /** Lesbare Fassung für das Protokoll. */
  text: string;
  measurements: Measurement[];
}

export interface PacketDecoder {
  decode(data: DataView, now: number): DecodedPacket;
  /** Regelmäßig aufgerufen, damit Werte auch ohne neue Pakete ablaufen können. */
  tick(now: number): Measurement[];
  /** Vor jeder neuen Verbindung: Zählerstände der alten Verbindung vergessen. */
  reset(): void;
}

export interface SensorProfile {
  service: string;
  characteristic: string;
  /** Ohne diese Characteristic ist die Quelle nutzlos. */
  required: boolean;
  createDecoder(): PacketDecoder;
}

export type ConnectionState =
  | 'idle'
  | 'choosing'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'error';

export interface SensorStatus {
  state: ConnectionState;
  deviceName: string | null;
  /** Zeitpunkt (ms) des aktuellen Verbindungsaufbaus, sonst null. */
  connectedSince: number | null;
  /** Ungewollte Abbrüche einer stehenden Verbindung seit dem Laden der Seite. */
  drops: number;
  /** Fehlgeschlagene Verbindungsversuche seit dem Laden der Seite. */
  failedAttempts: number;
  /** Zeitpunkt (ms) des nächsten automatischen Versuchs, falls geplant. */
  nextRetryAt: number | null;
  message: string | null;
}

export interface CharacteristicInfo {
  uuid: string;
  properties: string[];
}

export interface ServiceInfo {
  uuid: string;
  characteristics: CharacteristicInfo[];
}

export type SensorEvent =
  | { type: 'status'; status: SensorStatus }
  | { type: 'measurement'; at: number; measurement: Measurement }
  | { type: 'raw'; at: number; characteristic: string; data: Uint8Array; text: string }
  | { type: 'services'; services: ServiceInfo[] }
  | { type: 'info'; at: number; text: string };

export type SensorListener = (event: SensorEvent) => void;

export interface ConnectOptions {
  /** Auswahlliste ohne Filter, falls der Sensor seinen Dienst nicht bewirbt. */
  showAllDevices?: boolean;
}

export interface SensorSource {
  readonly id: string;
  readonly label: string;
  readonly kind: 'ble' | 'demo';
  readonly status: SensorStatus;
  /** Muss direkt aus einem Fingertipp heraus aufgerufen werden. */
  connect(options?: ConnectOptions): Promise<void>;
  /** Verbindet das bereits gewählte Gerät neu, ohne Auswahlliste. */
  reconnect(): void;
  disconnect(): void;
  /** Gibt eine Funktion zum Abmelden zurück. */
  subscribe(listener: SensorListener): () => void;
}

export const INITIAL_STATUS: SensorStatus = {
  state: 'idle',
  deviceName: null,
  connectedSince: null,
  drops: 0,
  failedAttempts: 0,
  nextRetryAt: null,
  message: null,
};

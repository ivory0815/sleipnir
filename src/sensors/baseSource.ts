import {
  INITIAL_STATUS,
  type ConnectOptions,
  type Measurement,
  type SensorEvent,
  type SensorListener,
  type SensorSource,
  type SensorStatus,
} from './types';

/** Gemeinsames für alle Quellen: Abonnenten, Status, Entprellen gleicher Messwerte. */
export abstract class BaseSource implements SensorSource {
  abstract readonly id: string;
  abstract readonly label: string;
  abstract readonly kind: 'ble' | 'demo';

  private readonly listeners = new Set<SensorListener>();
  private currentStatus: SensorStatus = INITIAL_STATUS;
  private readonly lastValues = new Map<string, number | null>();

  get status(): SensorStatus {
    return this.currentStatus;
  }

  abstract connect(options?: ConnectOptions): Promise<void>;
  abstract reconnect(): void;
  abstract disconnect(): void;

  subscribe(listener: SensorListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  protected emit(event: SensorEvent): void {
    for (const listener of [...this.listeners]) listener(event);
  }

  protected updateStatus(change: Partial<SensorStatus>): void {
    this.currentStatus = { ...this.currentStatus, ...change };
    this.emit({ type: 'status', status: this.currentStatus });
  }

  protected emitMeasurements(measurements: readonly Measurement[], now: number): void {
    for (const measurement of measurements) {
      const { metric, value } = measurement;
      if (this.lastValues.has(metric) && this.lastValues.get(metric) === value) continue;
      this.lastValues.set(metric, value);
      this.emit({ type: 'measurement', at: now, measurement });
    }
  }

  /** Nach Verbindungsende: alle bekannten Werte als unbekannt melden. */
  protected clearMeasurements(): void {
    const now = Date.now();
    for (const metric of [...this.lastValues.keys()] as Measurement['metric'][]) {
      this.emitMeasurements([{ metric, value: null }], now);
    }
  }

  protected info(text: string): void {
    this.emit({ type: 'info', at: Date.now(), text });
  }
}

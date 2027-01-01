import type { GattCharacteristic, GattDevice, GattServer } from './gatt';
import type { ConnectionState } from './types';

/**
 * Hält die Verbindung zu einem ausgewählten Gerät und baut sie nach Abbrüchen neu auf.
 * Was nach dem Verbinden passiert (Dienste suchen, abonnieren), übergibt der Aufrufer
 * als setup-Funktion.
 */

/** Listener und Gültigkeit genau eines Verbindungsaufbaus. */
export class GattSession {
  private readonly cleanups: (() => void)[] = [];
  private open = true;

  get active(): boolean {
    return this.open;
  }

  listen(characteristic: GattCharacteristic, handler: (value: DataView) => void): void {
    if (!this.open) return;
    const listener = (event: Event): void => {
      if (!this.open) return;
      const target = event.target as GattCharacteristic | null;
      const value = target?.value ?? characteristic.value;
      if (value) handler(value);
    };
    characteristic.addEventListener('characteristicvaluechanged', listener);
    this.cleanups.push(() =>
      characteristic.removeEventListener('characteristicvaluechanged', listener),
    );
  }

  close(): void {
    this.open = false;
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }
}

export interface ConnectionStatus {
  state: Extract<ConnectionState, 'connecting' | 'connected' | 'reconnecting' | 'disconnected'>;
  connectedSince: number | null;
  nextRetryAt: number | null;
  message: string | null;
}

export interface ConnectionOptions {
  setup(server: GattServer, session: GattSession): Promise<void>;
  onStatus(status: ConnectionStatus): void;
  onDrop(): void;
  /** Liefert den Text, den der Status bis zum nächsten Versuch zeigt. */
  onFailedAttempt(error: unknown): string;
}

export const BACKOFF_MS: readonly number[] = [1000, 2000, 4000, 8000, 15_000, 30_000];
/** connect() läuft auf iOS unter Umständen endlos, deshalb eine eigene Frist. */
export const ATTEMPT_TIMEOUT_MS = 20_000;
/** Erst eine so lange stabile Verbindung setzt die Wartezeiten zurück. */
export const STABLE_MS = 10_000;
const RECONNECT_PAUSE_MS = 300;

export class BleConnection {
  private state: ConnectionStatus['state'] = 'disconnected';
  private connectedSince: number | null = null;
  private session: GattSession | null = null;
  /** Bricht den laufenden Versuch ab; null, wenn keiner läuft. */
  private abortAttempt: ((reason: Error) => void) | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retries = 0;
  /** Steigt mit jedem Versuch; ältere Versuche erkennen daran, dass sie überholt sind. */
  private generation = 0;
  private disposed = false;

  constructor(
    private readonly device: GattDevice,
    private readonly options: ConnectionOptions,
  ) {
    device.addEventListener('gattserverdisconnected', this.handleDisconnected);
  }

  start(): void {
    if (this.disposed) return;
    this.retries = 0;
    void this.attempt();
  }

  /** Manuell neu verbinden, auch aus einer (scheinbar) stehenden Verbindung heraus. */
  restart(): void {
    if (this.disposed) return;
    this.retries = 0;
    this.teardown();
    this.setStatus('connecting');
    this.retryTimer = setTimeout(() => void this.attempt(), RECONNECT_PAUSE_MS);
  }

  /** Zieht einen wartenden Versuch vor, z. B. wenn die Seite wieder sichtbar wird. */
  nudge(): void {
    if (this.state === 'reconnecting' && this.retryTimer !== null) void this.attempt();
  }

  /** Fängt Abbrüche auf, zu denen kein Ereignis kam. */
  verify(): void {
    if (this.state === 'connected' && this.device.gatt?.connected === false) {
      this.handleDisconnected();
    }
  }

  /** Beendet die Verbindung endgültig. Danach ist das Objekt verbraucht. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.device.removeEventListener('gattserverdisconnected', this.handleDisconnected);
    this.teardown();
    this.setStatus('disconnected');
  }

  private async attempt(): Promise<void> {
    const generation = ++this.generation;
    this.clearRetry();
    this.session?.close();
    const session = new GattSession();
    this.session = session;
    this.setStatus(this.retries === 0 ? 'connecting' : 'reconnecting');

    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const aborted = new Promise<never>((_, reject) => {
        this.abortAttempt = reject;
        timeout = setTimeout(
          () => reject(new Error('Zeitüberschreitung beim Verbinden')),
          ATTEMPT_TIMEOUT_MS,
        );
      });
      await Promise.race([this.open(session), aborted]);
      if (generation !== this.generation) return;
      this.abortAttempt = null;
      this.connectedSince = Date.now();
      this.setStatus('connected');
    } catch (error) {
      if (generation !== this.generation) return;
      this.abortAttempt = null;
      session.close();
      this.disconnectGatt();
      this.scheduleRetry(this.options.onFailedAttempt(error));
    } finally {
      clearTimeout(timeout);
    }
  }

  private async open(session: GattSession): Promise<void> {
    const gatt = this.device.gatt;
    if (!gatt) throw new Error('Gerät bietet keine GATT-Verbindung an');
    const server = await gatt.connect();
    if (!session.active) {
      // Verspätet verbunden, obwohl der Versuch schon aufgegeben wurde.
      if (!this.session?.active) this.disconnectGatt();
      return;
    }
    await this.options.setup(server, session);
    if (server.connected === false) throw new Error('Verbindung beim Aufbau verloren');
  }

  private readonly handleDisconnected = (): void => {
    if (this.state === 'connected') {
      const stable = this.connectedSince !== null && Date.now() - this.connectedSince >= STABLE_MS;
      if (stable) this.retries = 0;
      this.session?.close();
      this.options.onDrop();
      this.scheduleRetry('Verbindung verloren');
    } else {
      this.abortAttempt?.(new Error('Verbindung beim Aufbau verloren'));
    }
  };

  private scheduleRetry(message: string): void {
    this.clearRetry();
    const delay = BACKOFF_MS[Math.min(this.retries, BACKOFF_MS.length - 1)] ?? 30_000;
    this.retries++;
    this.retryTimer = setTimeout(() => void this.attempt(), delay);
    this.setStatus('reconnecting', message, Date.now() + delay);
  }

  private teardown(): void {
    this.generation++;
    this.abortAttempt = null;
    this.clearRetry();
    this.session?.close();
    // Zustand vor disconnect() ändern: das Ereignis kommt teils synchron und
    // darf nicht als Abbruch zählen.
    this.state = 'disconnected';
    this.disconnectGatt();
  }

  private disconnectGatt(): void {
    try {
      this.device.gatt?.disconnect();
    } catch {
      // War schon getrennt.
    }
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
  }

  private setStatus(
    state: ConnectionStatus['state'],
    message: string | null = null,
    nextRetryAt: number | null = null,
  ): void {
    this.state = state;
    if (state !== 'connected') this.connectedSince = null;
    this.options.onStatus({ state, connectedSince: this.connectedSince, nextRetryAt, message });
  }
}

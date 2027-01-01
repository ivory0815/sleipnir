import type { BluetoothApi } from '../sensors/gatt';
import { WakeLockController, type WakeLockEnv } from './wakeLock';

/**
 * Hält das Display während der Fahrt an: Screen Wake Lock und, falls vorhanden, die
 * Bluefy-Funktion setScreenDimEnabled. Deren Bedeutung ist aus dem Namen geschlossen
 * (false = nicht abdunkeln) und am Gerät noch nicht geprüft.
 */
export class KeepAwake {
  private wanted = false;
  private dimCalled = false;
  private readonly wakeLock: WakeLockController;

  constructor(
    private readonly env: WakeLockEnv & { bluetooth?: Pick<BluetoothApi, 'setScreenDimEnabled'> | undefined },
    private readonly note: (text: string) => void,
  ) {
    this.wakeLock = new WakeLockController(env, (state, detail) => note(`Wake Lock: ${state} ${detail}`.trim()));
    env.document.addEventListener('visibilitychange', () => {
      if (this.wanted && env.document.visibilityState === 'visible') this.setDim(false);
    });
  }

  enable(): void {
    if (this.wanted) return;
    this.wanted = true;
    this.setDim(false);
    void this.wakeLock.enable();
  }

  disable(): void {
    if (!this.wanted) return;
    this.wanted = false;
    this.setDim(true);
    void this.wakeLock.disable();
  }

  describe(): string {
    if (this.wakeLock.state === 'active') return 'Display bleibt laut Browser an.';
    if (this.dimCalled) return 'Abdunkeln über Bluefy abgeschaltet, Wirkung ungeprüft.';
    return 'Display-Sperre lässt sich hier nicht verhindern. Automatische Sperre am iPad prüfen.';
  }

  private setDim(enabled: boolean): void {
    const { bluetooth } = this.env;
    if (typeof bluetooth?.setScreenDimEnabled !== 'function') return;
    try {
      const result = bluetooth.setScreenDimEnabled(enabled);
      this.dimCalled = !enabled;
      Promise.resolve(result).catch((error: unknown) => {
        this.dimCalled = false;
        this.note(`setScreenDimEnabled: ${String(error)}`);
      });
    } catch (error) {
      this.dimCalled = false;
      this.note(`setScreenDimEnabled: ${String(error)}`);
    }
  }
}

import { errorText } from './format';

/** Screen Wake Lock API, samt erneuter Anforderung nach dem Zurückkehren zur Seite. */

export type WakeLockState = 'unsupported' | 'off' | 'requesting' | 'active' | 'released' | 'error';

interface Sentinel {
  readonly released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

export interface WakeLockEnv {
  wakeLock?: { request(type: 'screen'): Promise<Sentinel> } | undefined;
  document: Pick<Document, 'visibilityState' | 'addEventListener'>;
}

export class WakeLockController {
  private wanted = false;
  private pending = false;
  private sentinel: Sentinel | null = null;
  state: WakeLockState;
  detail = '';

  constructor(
    private readonly env: WakeLockEnv,
    private readonly onChange: (state: WakeLockState, detail: string) => void,
  ) {
    this.state = env.wakeLock ? 'off' : 'unsupported';
    env.document.addEventListener('visibilitychange', () => {
      if (env.document.visibilityState === 'visible') void this.acquire();
    });
  }

  async enable(): Promise<void> {
    this.wanted = true;
    await this.acquire();
  }

  async disable(): Promise<void> {
    this.wanted = false;
    const sentinel = this.sentinel;
    this.sentinel = null;
    if (this.env.wakeLock) this.set('off');
    await sentinel?.release().catch(() => {});
  }

  private async acquire(): Promise<void> {
    const api = this.env.wakeLock;
    if (!api || !this.wanted || this.pending || this.sentinel) return;
    this.pending = true;
    this.set('requesting');
    try {
      const sentinel = await api.request('screen');
      if (!this.wanted) {
        await sentinel.release().catch(() => {});
        return;
      }
      this.sentinel = sentinel;
      sentinel.addEventListener('release', () => {
        if (this.sentinel !== sentinel) return;
        this.sentinel = null;
        this.set('released', 'Vom System freigegeben');
      });
      this.set('active');
    } catch (error) {
      if (this.wanted) this.set('error', errorText(error));
    } finally {
      this.pending = false;
    }
  }

  private set(state: WakeLockState, detail = ''): void {
    this.state = state;
    this.detail = detail;
    this.onChange(state, detail);
  }
}

/**
 * Uhr für den manuellen Displaytest. Geht das Display aus, friert iOS die Seite ein;
 * das zeigt sich als Lücke zwischen zwei Ticks.
 */
export class RuntimeClock {
  startedAt: number | null = null;
  longestGapMs = 0;
  hiddenCount = 0;
  private lastTick = 0;

  start(now: number): void {
    this.startedAt = this.lastTick = now;
    this.longestGapMs = 0;
    this.hiddenCount = 0;
  }

  stop(): void {
    this.startedAt = null;
  }

  tick(now: number): void {
    if (this.startedAt === null) return;
    this.longestGapMs = Math.max(this.longestGapMs, now - this.lastTick);
    this.lastTick = now;
  }

  hidden(): void {
    if (this.startedAt !== null) this.hiddenCount++;
  }
}

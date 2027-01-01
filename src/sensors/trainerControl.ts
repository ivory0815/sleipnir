/**
 * Steuert die Rolle über den FTMS Control Point. Die App sagt nur, was gelten soll (drive), alles
 * Weitere passiert hier: Kontrolle anfordern, starten, Befehle einzeln nacheinander schreiben und auf
 * die Antwort warten, nicht öfter als einmal je Sekunde, nach einem Neuverbinden von vorn.
 */
import {
  OPCODE,
  RESULT_TEXT,
  simulationCommand,
  targetPowerCommand,
  type PowerRange,
  type TrainerFeatures,
} from './ftms';

export type TrainerTarget =
  | { kind: 'sim'; grade: number; crr: number; cw: number }
  | { kind: 'erg'; watts: number }
  /** Pause, Ziel: möglichst leicht. */
  | { kind: 'idle' };

export type ControlState =
  /** Nicht verbunden. */
  | 'offline'
  /** Kein Control Point oder weder Steigung noch Zielleistung. */
  | 'unsupported'
  /** Steuerbar, aber gerade ohne Kontrolle. */
  | 'ready'
  | 'active'
  /** Die Rolle gibt die Kontrolle nicht her; wird erneut versucht. */
  | 'refused';

export interface ControlLink {
  write(data: Uint8Array): Promise<void>;
  log(text: string): void;
}

export const CONTROL_TEXT: Readonly<Record<ControlState, string>> = {
  offline: 'nicht verbunden',
  unsupported: 'nicht steuerbar',
  ready: 'steuerbar',
  active: 'wird gesteuert',
  refused: 'Kontrolle verweigert',
};

/** Mindestabstand zwischen zwei Vorgaben, ms. */
export const WRITE_EVERY_MS = 1000;
export const RESPONSE_TIMEOUT_MS = 3000;
const RETRY_MS = 2000;
const REFUSED_RETRY_MS = 5000;
const IDLE_WATTS = 50;
const FLAT = { grade: 0, crr: 0.005, cw: 0.21 };

type Outcome = 'ok' | 'unsupported' | 'denied' | 'failed';

export class TrainerControl {
  features: TrainerFeatures = { sim: false, erg: false };
  private link: ControlLink | null = null;
  private range: PowerRange | null = null;
  private target: TrainerTarget | null = null;
  private releasing = false;
  private active = false;
  private refused = false;
  private lastSent = '';
  private notBefore = 0;
  private busy = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pending: { opcode: number; resolve(outcome: Outcome): void } | null = null;
  private abort: () => void = () => {};

  get state(): ControlState {
    if (!this.link) return 'offline';
    if (!this.features.sim && !this.features.erg) return 'unsupported';
    if (this.refused) return 'refused';
    return this.active ? 'active' : 'ready';
  }

  /** Nach jedem (Neu-)Verbinden. features = null: Die Rolle sagt nichts, dann wird es probiert. */
  attach(link: ControlLink, features: TrainerFeatures | null, range: PowerRange | null): void {
    this.detach();
    this.link = link;
    this.features = { ...(features ?? { sim: true, erg: true }) };
    this.range = range;
    void this.pump();
  }

  detach(): void {
    this.generation++;
    this.link = null;
    this.active = this.refused = false;
    this.lastSent = '';
    this.notBefore = 0;
    if (this.releasing) {
      this.releasing = false;
      this.target = null;
    }
    this.clearTimer();
    this.abort();
  }

  /** Was ab jetzt gelten soll. Darf beliebig oft aufgerufen werden. */
  drive(target: TrainerTarget): void {
    // Ohne Verbindung nur eine laufende Fahrt nachführen: Sonst griffe ein alter Tipp beim nächsten Verbinden.
    if (!this.link && !this.target) return;
    this.target = target;
    void this.pump();
  }

  /** Ende der Fahrt: leicht stellen, anhalten, Kontrolle zurückgeben. */
  release(): void {
    this.target = null;
    if (!this.link || (!this.active && !this.busy)) return;
    this.releasing = true;
    this.notBefore = 0;
    void this.pump();
  }

  /** Indication des Control Points: 0x80, Befehl, Ergebnis. */
  receive(data: DataView): string {
    if (data.byteLength < 3 || data.getUint8(0) !== OPCODE.response) return 'unbekannte Antwort';
    const opcode = data.getUint8(1);
    const result = data.getUint8(2);
    if (this.pending?.opcode === opcode) {
      this.pending.resolve(result === 1 ? 'ok' : result === 2 ? 'unsupported' : result === 5 ? 'denied' : 'failed');
    }
    return `Antwort auf 0x${opcode.toString(16).padStart(2, '0')}: ${RESULT_TEXT[result] ?? result}`;
  }

  /** Fitness Machine Status: 0x01 zurückgesetzt, 0xFF Kontrolle verloren. */
  machineStatus(data: DataView): void {
    const code = data.byteLength > 0 ? data.getUint8(0) : 0;
    if (code !== 0x01 && code !== 0xff) return;
    this.active = false;
    this.lastSent = '';
    void this.pump();
  }

  private command(target: TrainerTarget): Uint8Array {
    if (target.kind === 'erg' && this.features.erg) return targetPowerCommand(target.watts, this.range);
    if (target.kind === 'sim' && this.features.sim) return simulationCommand(target);
    // Pause, oder diese Art kann die Rolle nicht: nichts Schweres stehen lassen.
    return this.features.sim ? simulationCommand(FLAT) : targetPowerCommand(IDLE_WATTS, this.range);
  }

  private async pump(): Promise<void> {
    if (this.busy || !this.link) return;
    const wait = this.notBefore - Date.now();
    if (wait > 0) return this.later(wait);
    this.busy = true;
    this.clearTimer();
    const { generation } = this;
    try {
      await this.work(generation);
    } finally {
      this.busy = false;
      // Während des Schreibens neu verbunden: mit der neuen Verbindung weiter.
      if (generation !== this.generation) void this.pump();
    }
  }

  private async work(generation: number): Promise<void> {
    while (generation === this.generation) {
      if (this.releasing) {
        if (this.active) {
          await this.send(this.command({ kind: 'idle' }));
          await this.send(Uint8Array.of(OPCODE.stop, 0x01));
          await this.send(Uint8Array.of(OPCODE.reset));
        }
        if (generation !== this.generation) return;
        this.releasing = this.active = false;
        this.lastSent = '';
        continue;
      }
      const { target } = this;
      if (!target || (!this.features.sim && !this.features.erg)) return;
      if (!this.active) {
        const outcome = await this.send(Uint8Array.of(OPCODE.requestControl));
        if (generation !== this.generation) return;
        this.refused = outcome !== 'ok';
        if (this.refused) return this.backOff(REFUSED_RETRY_MS);
        // Manche Rollen kennen Start nicht; das macht nichts.
        await this.send(Uint8Array.of(OPCODE.start));
        if (generation !== this.generation) return;
        this.active = true;
        this.lastSent = '';
        continue;
      }
      const bytes = this.command(target);
      const key = bytes.join();
      if (key === this.lastSent) return;
      const outcome = await this.send(bytes);
      if (generation !== this.generation) return;
      if (outcome === 'ok') {
        this.lastSent = key;
        return this.backOff(WRITE_EVERY_MS);
      }
      if (outcome === 'unsupported') {
        if (bytes[0] === OPCODE.simulation) this.features.sim = false;
        else this.features.erg = false;
        continue;
      }
      if (outcome === 'denied') {
        this.active = false;
        this.lastSent = '';
        return this.backOff(WRITE_EVERY_MS);
      }
      return this.backOff(RETRY_MS);
    }
  }

  private backOff(ms: number): void {
    this.notBefore = Date.now() + ms;
    this.later(ms);
  }

  private later(ms: number): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.pump();
    }, ms);
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Ein Befehl samt Warten auf seine Antwort. */
  private async send(data: Uint8Array): Promise<Outcome> {
    const { link } = this;
    if (!link) return 'failed';
    let timeout: ReturnType<typeof setTimeout> | undefined;
    // Frist und Verbindungsende beenden auch ein hängendes Schreiben.
    const given = new Promise<Outcome>((resolve) => {
      timeout = setTimeout(() => {
        link.log(`Keine Antwort auf 0x${data[0]!.toString(16).padStart(2, '0')}`);
        resolve('failed');
      }, RESPONSE_TIMEOUT_MS);
      this.abort = () => resolve('failed');
    });
    // Vor dem Schreiben warten: Die Antwort kann vor dessen Ende da sein.
    const answer = new Promise<Outcome>((resolve) => {
      this.pending = { opcode: data[0]!, resolve };
    });
    try {
      return await Promise.race([link.write(data).then(() => answer), given]);
    } catch (error) {
      link.log(`Schreiben gescheitert: ${error instanceof Error ? error.message : String(error)}`);
      return 'failed';
    } finally {
      clearTimeout(timeout);
      this.pending = null;
      this.abort = () => {};
    }
  }
}

import { RealError } from './build';
import type { Answer, Request } from './world.worker';

/** Was hier von einem Worker gebraucht wird. */
export interface WorkerLike {
  onmessage: ((event: MessageEvent<Answer>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: Request): void;
  terminate(): void;
}

/** ms. */
export interface Patience {
  /** Bis der Hintergrund sich zum ersten Mal meldet. */
  start: number;
  /** So lange darf er beim Arbeiten schweigen. */
  silent: number;
  /** Danach noch einmal so viel: War das iPad gesperrt, laufen hier alle Uhren auf einmal ab, bevor seine Nachrichten ankommen. */
  grace: number;
}
/** Beim Rechnen meldet er sich alle 5 s (world.worker.ts). Der längste Schritt am Stück dauert auf dem Entwicklungsrechner 3 s. */
export const PATIENCE: Patience = { start: 20_000, silent: 45_000, grace: 20_000 };

/** Fehlermeldungen für das Protokoll: ohne Zitate und Kommazahlen, darin könnten Orte stecken. */
export const discreet = (text: string): string => text.replace(/["„“'`][^"„“'`]*["„“'`]/g, '…').replace(/-?\d+[.,]\d+/g, '#').slice(0, 200);

const createWorker = (): WorkerLike => new Worker(new URL('./world.worker.ts', import.meta.url), { type: 'module', name: 'welt' });

/**
 * Hintergrund, der nie hängen bleibt: WebKit beendet ihn bei Speichermangel, ohne etwas zu melden, und manche Browser
 * starten ihn gar nicht erst. Beides wird hier zu einem RealError mit einem Text für die Oberfläche.
 */
export class Background {
  private worker: WorkerLike | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private fail: (error: RealError) => void = () => {};
  private receive: (answer: Answer) => void = () => {};

  constructor(private readonly create: () => WorkerLike = createWorker, private readonly patience = PATIENCE) {}

  /** Startet und wartet, bis er bereit ist. failed kommt höchstens einmal, auch später noch; danach ist er beendet. */
  start(receive: (answer: Answer) => void, failed: (error: RealError) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      let state: 'startet' | 'bereit' | 'beendet' = 'startet';
      const over = (error: RealError): void => {
        const before = state;
        if (before === 'beendet') return;
        state = 'beendet';
        this.stop();
        if (before === 'bereit') failed(error);
        else reject(error);
      };
      this.fail = over;
      this.receive = receive;
      const broken = (detail: string): RealError => new RealError('worker', `Dieser Browser startet die Berechnung im Hintergrund nicht${detail ? ` (${discreet(detail)})` : ''}. Die echte Strecke geht hier nicht.`);
      try {
        this.worker = this.create();
      } catch (error) {
        over(broken(error instanceof Error ? error.message : String(error)));
        return;
      }
      this.timer = setTimeout(() => over(broken('keine Antwort')), this.patience.start);
      this.worker.onerror = (event) => over(state === 'bereit' ? new RealError('worker', `Die Berechnung im Hintergrund ist gescheitert${event.message ? `: ${discreet(event.message)}` : ''}.`) : broken(event.message ?? ''));
      this.worker.onmessage = ({ data }) => {
        if (data.type === 'ready') {
          clearTimeout(this.timer);
          this.timer = undefined;
          if (data.missing.length > 0) over(new RealError('worker', `Dem Browser fehlt für die echte Strecke: ${data.missing.join(', ')}. Ein Update von iPadOS hilft vielleicht.`));
          else {
            state = 'bereit';
            resolve();
          }
          return;
        }
        if (this.timer !== undefined) this.watch();
        if (data.type !== 'alive') this.receive(data);
      };
    });
  }

  /** Ab jetzt muss er sich regelmäßig melden. */
  watch(): void {
    const { silent, grace } = this.patience;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = setTimeout(() => this.fail(new RealError('worker', 'Der Browser hat die Berechnung im Hintergrund beendet, vermutlich war der Arbeitsspeicher knapp. Bitte andere Apps und Tabs schließen.')), grace);
    }, silent);
  }

  /** Er hat nichts mehr zu tun und darf schweigen. */
  relax(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  send(request: Request): void {
    this.worker?.postMessage(request);
  }

  stop(): void {
    this.relax();
    if (!this.worker) return;
    this.worker.onmessage = this.worker.onerror = null;
    this.worker.terminate();
    this.worker = null;
  }
}

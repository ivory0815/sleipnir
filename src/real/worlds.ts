import { Track, type Route, type TrackData } from '../ride/route';
import type { ComicBlock } from '../scene/comic/bauer';
import type { Quality } from '../scene/quality';
import { Background, discreet } from './background';
import { RealError, type BuildProgress, type RealErrorKind } from './build';
import { blockKey, LONGEST, VERSION, type Head, type Kopf, type WorldStats } from './types';
import type { TileWish } from './world.worker';
import { WorldStore } from './worldStore';

/** Vorsichtig geschätzter Platz je Kilometer samt zwischengelagerter Karten und Höhen, Bytes (gemessen). */
const ROOM_PER_KM = 3_000_000;

/** Was auf dem iPad von echten Strecken liegt, je Kennung der Strecke. */
export interface Loaded {
  worlds: ReadonlyMap<string, WorldStats>;
  /** Fahrbar, aber ohne das, was neuere Welten zeigen. */
  older: ReadonlySet<string>;
  /** Abgebrochen: Geholte Karten warten auf den nächsten Versuch. */
  started: ReadonlySet<string>;
  /** Von einer anderen Fassung der App gerechnet und hier nicht lesbar. */
  outdated: ReadonlySet<string>;
}
const NOTHING: Loaded = { worlds: new Map(), older: new Set(), started: new Set(), outdated: new Set() };

/** Echte Strecken: laden, löschen, für die Fahrt öffnen. */
export class Worlds {
  private readonly store = new WorldStore();
  /** Zuletzt gelesener Stand, für die Anzeige. */
  loaded: Loaded = NOTHING;

  /** note schreibt ins Diagnoseprotokoll. Dort stehen nie Namen oder Orte. */
  constructor(private readonly note: (text: string) => void = () => {}) {}

  /** Liest den Stand neu. Wirft nie: Ist der Speicher nicht lesbar, gibt es keine echten Strecken. */
  async refresh(): Promise<Loaded> {
    try {
      const { heads, outdated, started } = await this.store.overview();
      this.loaded = { worlds: new Map(heads.map(({ id, stats }) => [id, stats])), older: new Set(heads.filter(({ version }) => version < VERSION).map(({ id }) => id)), started: new Set(started), outdated: new Set(outdated) };
    } catch (error) {
      this.note(`Speicher nicht lesbar: ${discreet(String(error))}`);
      this.loaded = NOTHING;
    }
    return this.loaded;
  }

  async remove(id: string): Promise<void> {
    await this.store.remove(id);
    await this.refresh();
  }

  /** Wirft einen abgebrochenen Versuch weg, eine fertige Welt bleibt. */
  async discard(id: string): Promise<void> {
    await this.store.discard(id);
    await this.refresh();
  }

  /** Holt und rechnet im Hintergrund. Wirft RealError. Abbrechen beendet den Hintergrund sofort; Geholtes bleibt für den nächsten Versuch. */
  async build(track: TrackData, signal: AbortSignal, progress: (state: BuildProgress) => void): Promise<WorldStats> {
    const begun = Date.now();
    const seconds = (): number => Math.round((Date.now() - begun) / 1000);
    const km = Math.round(track.length / 1000);
    let at = 'Start';
    const background = new Background();
    try {
      // Vor dem ersten Byte: Ob es passt, weiß der Browser ungefähr.
      const estimate = await navigator.storage?.estimate?.().catch(() => null);
      const free = estimate?.quota ? estimate.quota - (estimate.usage ?? 0) : null;
      this.note(`Laden beginnt: ${km} km, frei ${free === null ? 'unbekannt' : `${Math.round(free / 1e6)} MB`}`);
      if (free !== null && track.length <= LONGEST && free < (track.length / 1000) * ROOM_PER_KM) throw new RealError('full', 'Der Speicher des Browsers ist fast voll.');
      const { stats } = await new Promise<Head>((resolve, reject) => {
        const aborted = (): void => reject(new RealError('aborted', 'Abgebrochen.'));
        if (signal.aborted) return aborted();
        signal.addEventListener('abort', aborted, { once: true });
        const receive: Parameters<Background['start']>[0] = (data) => {
          if (data.type === 'progress') {
            at = `${data.state.stage} ${Math.floor(data.state.share * 100)} %`;
            progress(data.state);
          } else if (data.type === 'built') resolve(data.head);
          else if (data.type === 'error') reject(new RealError((data.kind ?? 'server') as RealErrorKind, data.message));
        };
        background.start(receive, reject).then(() => {
          background.watch();
          background.send({ type: 'build', track });
        }, reject);
      });
      this.note(`Geladen: ${km} km in ${seconds()} s, davon Rechnen ${Math.round(stats.computeMs / 1000)} s, ${stats.requests} Kartenanfragen, ${stats.tiles} Höhenkacheln, ${Math.round(stats.bytes / 1e6)} MB`);
      return stats;
    } catch (error) {
      const kind = error instanceof RealError ? error.kind : 'unbekannt';
      this.note(`${kind === 'aborted' ? 'Abgebrochen' : `Laden gescheitert (${kind})`} bei ${at}, ${km} km, nach ${seconds()} s: ${discreet(error instanceof Error ? error.message : String(error))}`);
      throw error;
    } finally {
      background.stop();
      await this.refresh();
    }
  }
}

type Reply<T> = { result: T | null; problem: string | null };
const tileKey = ({ bx, bz, x, z, side, size }: TileWish): string => `${bx} ${bz} ${x} ${z} ${side} ${size}`;
/** So oft hintereinander darf der Hintergrund in einer Fahrt scheitern. Danach bleibt es bei dem, was schon steht. */
const FAILURES = 3;

type Opened = { head: Kopf; real: boolean; problem: string | null };

/** Geöffnete Landschaft für eine Fahrt, echt oder erfunden: liefert Blöcke, sobald sie gebraucht werden. */
export class OpenWorld {
  head!: Kopf;
  /** Die geladene echte Strecke, keine erfundene Landschaft. */
  real = false;
  /** Warum eine echte Strecke nicht zu lesen war. */
  problem: string | null = null;
  private readonly waiting = new Map<string, (answer: Reply<never>) => void>();
  /** Hintergrund mit geöffneter Welt; null = er muss erst (wieder) starten. */
  private link: Promise<Opened> | null = null;
  private failures = 0;
  private closed = false;

  private constructor(private readonly course: Route, private readonly stufe: Quality, private readonly background: Background, private invented: boolean) {}

  /** Nimmt die echte Strecke, wenn sie geladen ist, sonst die erfundene Landschaft; mit invented immer diese. Wirft, wenn der Hintergrund nicht will. */
  static async open(course: Route, stufe: Quality, invented = false, background = new Background()): Promise<OpenWorld> {
    const world = new OpenWorld(course, stufe, background, invented);
    try {
      Object.assign(world, await world.connect());
      // Startet der Hintergrund in der Fahrt neu, muss dieselbe Landschaft herauskommen.
      world.invented = !world.real;
      return world;
    } catch (error) {
      world.close();
      throw error;
    }
  }

  /** Ein Block, fertig zum Zeichnen. Wirft nie: Fehlt er, steht der Grund in problem. Ist der Hintergrund beendet, startet er neu. */
  block(bx: number, bz: number): Promise<Reply<ComicBlock>> {
    return this.ask(blockKey(bx, bz), { type: 'block', bx, bz });
  }

  /** Bodenbild einer Kachel. Wirft nie. */
  tile(wish: TileWish): Promise<Reply<Uint16Array<ArrayBuffer>>> {
    return this.ask(tileKey(wish), { type: 'tile', ...wish });
  }

  private async ask<T>(key: string, request: Parameters<Background['send']>[0]): Promise<Reply<T>> {
    if (this.closed || this.failures >= FAILURES) return { result: null, problem: 'Der Hintergrund ist beendet' };
    try {
      await this.connect();
    } catch (error) {
      return { result: null, problem: error instanceof Error ? error.message : String(error) };
    }
    return new Promise((resolve) => {
      this.waiting.set(key, resolve as (answer: Reply<never>) => void);
      this.background.watch();
      this.background.send(request);
    });
  }

  close(): void {
    this.closed = true;
    this.background.stop();
    this.drop('Geschlossen');
  }

  private connect(): Promise<Opened> {
    return (this.link ??= new Promise<Opened>((resolve, reject) => {
      const failed = (error: RealError): void => {
        this.link = null;
        this.failures++;
        this.background.stop();
        reject(error);
        this.drop(error.message);
      };
      const receive: Parameters<Background['start']>[0] = (data) => {
        if (data.type === 'opened') {
          this.background.relax();
          const { head, real, problem } = data;
          resolve({ head, real, problem });
        } else if (data.type === 'error') failed(new RealError('worker', data.message));
        else if (data.type === 'block' || data.type === 'tile') {
          const [key, result] = data.type === 'block' ? [blockKey(data.bx, data.bz), data.scene] : [tileKey(data.wish), data.pixels];
          if (result) this.failures = 0;
          const done = this.waiting.get(key);
          this.waiting.delete(key);
          if (this.waiting.size === 0) this.background.relax();
          done?.({ result: result as never, problem: data.problem });
        }
      };
      this.background.start(receive, failed).then(() => {
        this.background.watch();
        this.background.send({ type: 'open', id: this.course.id, track: this.course instanceof Track ? this.course.data : null, stufe: this.stufe, invented: this.invented });
      }, failed);
    }));
  }

  private drop(problem: string): void {
    const all = [...this.waiting.values()];
    this.waiting.clear();
    for (const done of all) done({ result: null, problem });
  }
}

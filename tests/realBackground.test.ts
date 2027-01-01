import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Background, discreet, type WorkerLike } from '../src/real/background';
import type { Answer, Request } from '../src/real/world.worker';
import { OpenWorld } from '../src/real/worlds';
import { FJELL } from '../src/ride/routes';

const PATIENCE = { start: 100, silent: 100, grace: 50 };

/** Hintergrund ohne Browser: reply bestimmt, was er auf eine Nachricht antwortet. */
class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  ended = false;
  constructor(private readonly reply: (request: Request) => Answer | null, ready: Answer | null = { type: 'ready', missing: [] }) {
    if (ready) queueMicrotask(() => this.say(ready));
  }
  say(answer: Answer): void {
    this.onmessage?.({ data: answer } as MessageEvent<Answer>);
  }
  postMessage(request: Request): void {
    const answer = this.reply(request);
    if (answer) queueMicrotask(() => this.say(answer));
  }
  terminate(): void {
    this.ended = true;
  }
}

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe('Hintergrund', () => {
  const start = (worker: () => WorkerLike) => {
    const failures: string[] = [];
    const background = new Background(worker, PATIENCE);
    const started = background.start(() => {}, (error) => failures.push(error.message)).then(() => 'bereit', (error: Error) => error.message);
    return { background, started, failures };
  };

  it('meldet, wenn der Browser ihn nicht startet, nicht antwortet oder etwas nicht kann', async () => {
    expect(await start(() => { throw new Error('Module nicht erlaubt'); }).started).toContain('startet die Berechnung im Hintergrund nicht (Module nicht erlaubt)');
    const silent = start(() => new FakeWorker(() => null, null));
    await vi.advanceTimersByTimeAsync(101);
    expect(await silent.started).toContain('keine Antwort');
    const old = new FakeWorker(() => null, { type: 'ready', missing: ['Packen im Hintergrund (CompressionStream)'] });
    expect(await start(() => old).started).toContain('CompressionStream');
    expect(old.ended).toBe(true);
  });

  it('merkt, wenn er ohne ein Wort beendet wird, aber nicht, solange er sich meldet oder nichts zu tun hat', async () => {
    const worker = new FakeWorker(() => null);
    const { background, started, failures } = start(() => worker);
    expect(await started).toBe('bereit');
    await vi.advanceTimersByTimeAsync(10_000);
    background.watch();
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(90);
      worker.say({ type: 'alive' });
    }
    expect(failures).toEqual([]);
    await vi.advanceTimersByTimeAsync(151);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('Arbeitsspeicher');
    expect(worker.ended).toBe(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(failures).toHaveLength(1);
  });

  it('schreibt weder Koordinaten noch Namen ins Protokoll', () => {
    expect(discreet('Block „Musterweg 3“ bei 12.34567, -8,9 fehlt "Tour"')).toBe('Block … bei #, # fehlt …');
  });
});

describe('Offene Welt', () => {
  const opened = { type: 'opened', head: { length: 1 } as never, real: true, problem: null } as const;
  it('startet den Hintergrund in der Fahrt neu und gibt nach drei Fehlschlägen auf', async () => {
    let [count, dead] = [0, false];
    const make = (): WorkerLike => {
      count++;
      return new FakeWorker((request) => (request.type === 'open' ? opened : request.type === 'block' && !dead ? { type: 'block', bx: request.bx, bz: request.bz, scene: {} as never, problem: null } : null));
    };
    const world = await OpenWorld.open(FJELL, 'mittel', false, new Background(make, PATIENCE));
    expect((await world.block(0, 0)).result).not.toBeNull();
    dead = true;
    const lost = Promise.all([world.block(1, 0), world.block(2, 0)]);
    await vi.advanceTimersByTimeAsync(200);
    expect((await lost).map(({ result }) => result)).toEqual([null, null]);
    dead = false;
    expect((await world.block(1, 0)).result).not.toBeNull();
    expect(count).toBe(2);
    dead = true;
    for (let i = 0; i < 5; i++) {
      const answer = world.block(3, i);
      await vi.advanceTimersByTimeAsync(200);
      expect((await answer).result).toBeNull();
    }
    expect(count).toBe(4);
    world.close();
  });

  it('holt Bodenbilder in der gewählten Stufe, auch nach einem Neustart des Hintergrunds', async () => {
    const styles: unknown[] = [];
    let dead = false;
    const make = (): WorkerLike => new FakeWorker((request) => {
      if (request.type === 'open') styles.push(request.stufe);
      if (request.type === 'open') return opened;
      if (request.type !== 'tile' || dead) return null;
      const { type: _, ...wish } = request;
      return wish.x === 96 ? { type: 'tile', wish, pixels: null, problem: 'fehlt im Speicher' } : { type: 'tile', wish, pixels: new Uint16Array([wish.x, wish.size]), problem: null };
    });
    const world = await OpenWorld.open(FJELL, 'hoch', false, new Background(make, PATIENCE));
    const tile = (x: number, size = 256): ReturnType<OpenWorld['tile']> => world.tile({ bx: 1, bz: -2, x, z: 32, side: 32, size });
    // Zwei Größen derselben Kachel dürfen sich nicht verwechseln.
    const found = await Promise.all([tile(0), tile(0, 512), tile(32)]);
    expect(found.map(({ result }) => [...result!])).toEqual([[0, 256], [0, 512], [32, 256]]);
    expect(await tile(96)).toEqual({ result: null, problem: 'fehlt im Speicher' });
    dead = true;
    const lost = tile(0);
    await vi.advanceTimersByTimeAsync(200);
    expect((await lost).result).toBeNull();
    dead = false;
    expect((await tile(0)).result).not.toBeNull();
    expect(styles).toEqual(['hoch', 'hoch']);
    world.close();
    expect((await tile(0)).result).toBeNull();
  });

  it('nimmt ohne gespeicherte Welt die erfundene Landschaft und bleibt nach einem Neustart dabei', async () => {
    const asked: boolean[] = [];
    let dead = false;
    const make = (): WorkerLike => new FakeWorker((request) => {
      if (request.type !== 'open') return dead ? null : { type: 'block', bx: 0, bz: 0, scene: {} as never, problem: null };
      asked.push(request.invented);
      return { ...opened, real: false, problem: 'kaputt' };
    });
    const world = await OpenWorld.open(FJELL, 'niedrig', false, new Background(make, PATIENCE));
    expect(world).toMatchObject({ real: false, problem: 'kaputt' });
    dead = true;
    const lost = world.block(0, 0);
    await vi.advanceTimersByTimeAsync(200);
    await lost;
    dead = false;
    expect((await world.block(0, 0)).result).not.toBeNull();
    expect(asked).toEqual([false, true]);
    world.close();
  });

  it('beendet den Hintergrund, wenn er die Strecke nicht öffnen kann', async () => {
    const worker = new FakeWorker(() => ({ type: 'error', kind: 'fehler', message: 'malt nicht' }) as Answer);
    await expect(OpenWorld.open(FJELL, 'mittel', false, new Background(() => worker, PATIENCE))).rejects.toThrow('malt nicht');
    expect(worker.ended).toBe(true);
  });
});

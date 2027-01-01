/// <reference lib="webworker" />
import { ELEVATION_URL } from '../config';
import { browserOverpass } from '../osm/overpass';
import { Course } from '../ride/course';
import { Track, type TrackData } from '../ride/route';
import { ErfundeneWelt } from '../erfunden/welt';
import type { Quality } from '../scene/quality';
import { Bauer, transfersOf, type ComicBlock } from '../scene/comic/bauer';
import { buildWorld, RealError, type BuildProgress } from './build';
import type { Head, Kopf } from './types';
import { WorldStore } from './worldStore';

/** Rechnet Welten beim Import und liefert in der Fahrt fertige Blöcke. Je Aufgabe läuft ein eigener Worker. */
export type Request =
  | { type: 'build'; track: TrackData }
  /** track = null: Fjellrunde. invented = auch dann die erfundene Landschaft, wenn die echte Strecke geladen ist. */
  | { type: 'open'; id: string; track: TrackData | null; stufe: Quality; invented: boolean }
  | { type: 'block'; bx: number; bz: number }
  | ({ type: 'tile' } & TileWish);

/** Bodenbild einer Kachel: Ecke ab der Ecke des Blocks, Kantenlänge in m und in Bildpunkten. */
export interface TileWish { bx: number; bz: number; x: number; z: number; side: number; size: number }

export type Answer =
  /** Kommt von selbst nach dem Start. missing = was dieser Browser im Hintergrund nicht kann. */
  | { type: 'ready'; missing: string[] }
  /** Lebenszeichen beim Rechnen und beim Warten auf das Netz. */
  | { type: 'alive' }
  | { type: 'progress'; state: BuildProgress }
  | { type: 'built'; head: Head }
  /** real = die geladene echte Strecke; problem = warum sie sich nicht lesen ließ. */
  | { type: 'opened'; head: Kopf; real: boolean; problem: string | null }
  | { type: 'block'; bx: number; bz: number; scene: ComicBlock | null; problem: string | null }
  | { type: 'tile'; wish: TileWish; pixels: Uint16Array<ArrayBuffer> | null; problem: string | null }
  | { type: 'error'; kind: string | null; message: string };

const ALIVE_MS = 5000;
const store = new WorldStore();
const send = (answer: Answer, transfer: Transferable[] = []): void => (self as unknown as DedicatedWorkerGlobalScope).postMessage(answer, transfer);
const rest = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

async function fetchTile(zoom: number, x: number, y: number): Promise<Uint8Array> {
  const offline = (): RealError => new RealError('offline', 'Die Höhendaten sind nicht erreichbar.');
  for (let tries = 0; ; tries++) {
    let response: Response;
    try {
      response = await fetch(`${ELEVATION_URL}/${zoom}/${x}/${y}.png`, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error', signal: AbortSignal.timeout(30_000) });
      if (response.status === 200) {
        const data = new Uint8Array(await response.arrayBuffer());
        // Kein Bild: Unter der Adresse liegt etwas anderes.
        if (data[0] !== 0x89) throw new RealError('missing', 'Unter der eingestellten Adresse gibt es keine Höhendaten.');
        return data;
      }
    } catch (error) {
      if (error instanceof RealError) throw error;
      if (tries >= 2) throw offline();
      await rest(1500 * (tries + 1));
      continue;
    }
    if (response.status === 404 || response.status === 405) throw new RealError('missing', 'Unter der eingestellten Adresse gibt es keine Höhendaten.');
    if (tries >= 2) throw response.status >= 500 ? offline() : new RealError('server', `Der Höhendienst meldet einen Fehler (HTTP ${response.status}).`);
    await rest(1500 * (tries + 1));
  }
}

const full = (error: unknown): boolean => error instanceof DOMException && (error.name === 'QuotaExceededError' || error.name === 'QuotaExceeded');

async function build(track: TrackData): Promise<Head> {
  const overpass = browserOverpass();
  const signal = new AbortController().signal;
  const shelf = await store.begin(track.id);
  try {
    const head = await buildWorld(track, {
      ask: (query, waiting) => overpass.ask(query, signal, waiting),
      async tile(zoom, x, y) {
        const key = `${zoom}/${x}/${y}`;
        const known = await store.tile(track.id, key);
        if (known) return known;
        const data = await fetchTile(zoom, x, y);
        // Passt sie nicht mehr in den Speicher, wird sie beim Fortsetzen eben neu geholt.
        await store.saveTile(track.id, key, data).catch(() => {});
        return data;
      },
      loadCell: (key) => store.cell(track.id, key),
      saveCell: (key, cell) => store.saveCell(track.id, key, cell),
      saveBlock: (block) => store.saveBlock(track.id, shelf, block),
      progress: (state) => send({ type: 'progress', state }),
      rest,
      now: () => performance.now(),
    });
    head.loadedAt = Date.now();
    head.shelf = shelf;
    await store.finish(head);
    return head;
  } catch (error) {
    // Leere Karten braucht auch der nächste Versuch nicht.
    if (error instanceof RealError && error.kind === 'blank') await store.discard(track.id).catch(() => {});
    if (!full(error)) throw error;
    // Halbe Blöcke und Karten geben den Platz wieder frei. Eine ältere Welt bleibt.
    await store.discard(track.id).catch(() => {});
    throw new RealError('full', 'Der Speicher des Browsers ist voll.');
  }
}

let bauer: Bauer | null = null;
const textOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

self.onmessage = async ({ data }: MessageEvent<Request>): Promise<void> => {
  try {
    if (data.type === 'build') {
      const pulse = setInterval(() => send({ type: 'alive' }), ALIVE_MS);
      try {
        send({ type: 'built', head: await build(data.track) });
      } finally {
        clearInterval(pulse);
      }
    } else if (data.type === 'open') {
      if ([typeof OffscreenCanvas, typeof Path2D, typeof DOMMatrix].includes('undefined')) throw new Error('Dieser Browser malt im Hintergrund nicht');
      const { id, track, stufe, invented } = data;
      let problem: string | null = null;
      const real = invented || !track ? null : await store.head(id).catch((error: unknown) => ((problem = textOf(error)), null));
      if (real) {
        bauer = new Bauer(real, stufe, (bx, bz) => store.block(real, bx, bz));
        send({ type: 'opened', head: real, real: true, problem });
      } else {
        const world = new ErfundeneWelt(track ? new Track(track) : new Course());
        bauer = new Bauer(world.head, stufe, async (bx, bz) => world.block(bx, bz));
        send({ type: 'opened', head: world.head, real: false, problem });
      }
    } else if (data.type === 'tile') {
      const { type: _, ...wish } = data;
      try {
        if (!bauer) throw new Error('Keine Welt geöffnet');
        const pixels = await bauer.paint(wish.bx, wish.bz, wish.x, wish.z, wish.side, wish.size);
        send({ type: 'tile', wish, pixels, problem: null }, [pixels.buffer]);
      } catch (error) {
        send({ type: 'tile', wish, pixels: null, problem: textOf(error) });
      }
    } else {
      const { bx, bz } = data;
      try {
        if (!bauer) throw new Error('Keine Welt geöffnet');
        const scene = await bauer.block(bx, bz);
        send({ type: 'block', bx, bz, scene, problem: null }, transfersOf(scene));
      } catch (error) {
        send({ type: 'block', bx, bz, scene: null, problem: textOf(error) });
      }
    }
  } catch (error) {
    send({ type: 'error', kind: error instanceof RealError ? error.kind : null, message: textOf(error) });
  }
};

send({
  type: 'ready',
  missing: [
    typeof CompressionStream === 'undefined' || typeof DecompressionStream === 'undefined' ? 'Packen im Hintergrund (CompressionStream)' : '',
    typeof indexedDB === 'undefined' ? 'Speicher im Hintergrund (IndexedDB)' : '',
  ].filter(Boolean),
});

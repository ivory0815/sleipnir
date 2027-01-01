import { Projection } from '../osm/classify';
import { OverpassError } from '../osm/overpass';
import type { TrackData } from '../ride/route';
import { Bridges, BridgeScout } from './bridges';
import { AROUND_BLOCK, countVotes, fillBlock, Placed, type Shared, type Votes } from './content';
import { Heights } from './elevation';
import { coastQuery, seaOf } from './coast';
import { Bins, boxOf, cellKey, closed, inside, touches, type Box } from './geometry';
import { cellQuery, isWater, readElements, type Bounds } from './osm';
import { besideTrack, buildPath, nearTrack, PathIndex, toPathData } from './path';
import { SHAPE_MARGIN, shapeBlock, Shapes, tilesOf } from './shape';
import { Terrain } from './terrain';
import { BLOCK, BLOCK_TILES, LONGEST, REACH, SIDE, SQUARE, VERSION, type Block, type Head, type Point2, type Point3, type Thing } from './types';

/** Geholtes Stück der Karte: Quadrate aus 4 mal 4 Blöcken. */
export interface Cell {
  /** Womit gefragt wurde. Passt es nicht mehr, wird neu geholt. */
  query: string;
  things: Thing[];
  votes: [id: string, green: number, grey: number][];
}
const CELL_BLOCKS = SQUARE / BLOCK;
/** Weiter weg von allem, was die Karte zeigt, gilt eine Stelle der Tour als unbekannt, m. Kennt der Kartendienst mehr als MOST_BLANK der Tour nicht, lohnt die Welt nicht. */
const FAR_OFF = 150;
const MOST_BLANK = 0.5;
/** Unter diesem Namen liegt die Küste neben den Stücken der Karte. */
const COAST = 'kueste';
/** Kleiner wird eine zu große Anfrage nicht mehr geteilt, m. */
const SMALLEST = 300;
/** Pause zwischen zwei Anfragen, ms: der Kartendienst gehört allen. Nach einer langsamen Antwort wird länger gewartet. */
const PAUSE_MS = 2000;
const LONGEST_PAUSE_MS = 15_000;
/** Ist der Kartendienst mitten im Laden voll oder weg, wird mit wachsendem Abstand weiter gefragt, ms. */
const RETRY_MS = [10_000, 30_000, 60_000, 120_000, 180_000] as const;
/** So viele Punkte aus Stücken der Karte bleiben beim Rechnen im Speicher, je rund 100 Bytes. */
const CACHED = 300_000;

export type Stage = 'karte' | 'hoehen' | 'welt';
export interface BuildProgress {
  stage: Stage;
  /** Über alles, 0..1. */
  share: number;
  /** Der Kartendienst ist ausgelastet, es geht gleich weiter. */
  waiting: boolean;
}

export type RealErrorKind = 'offline' | 'missing' | 'busy' | 'server' | 'full' | 'long' | 'place' | 'aborted' | 'worker' | 'blank';
/** Die Welt ließ sich nicht laden. Der Text steht so in der Oberfläche. */
export class RealError extends Error {
  override readonly name = 'RealError';
  constructor(readonly kind: RealErrorKind, message: string) {
    super(message);
  }
}

/** Alles, was von außen kommt: Netz, Speicher, Uhr. */
export interface BuildEnv {
  /** Fragt den Kartendienst. Wirft OverpassError. */
  ask(query: string, waiting: () => void): Promise<unknown[]>;
  tile(zoom: number, x: number, y: number): Promise<Uint8Array>;
  loadCell(key: string): Promise<Cell | null>;
  /** Darf scheitern, ohne dass die Welt scheitert: Dann wird beim Fortsetzen neu gefragt. */
  saveCell(key: string, cell: Cell): Promise<void>;
  /** Liefert die gespeicherte Größe in Bytes. */
  saveBlock(block: Block): Promise<number>;
  progress(state: BuildProgress): void;
  /** Lässt anderes zu Wort kommen, mindestens ms lang. */
  rest(ms: number): Promise<void>;
  now(): number;
}

/** Blöcke, die eine Tour berührt. slack = Platz für das, was die Linie später noch neben dem GPS liegt. */
export function blocksOf({ xs, zs }: Pick<TrackData, 'xs' | 'zs'>, slack = 0): [bx: number, bz: number][] {
  const reach = REACH + 30 + SIDE + slack;
  const found = new Map<number, [number, number]>();
  for (let i = 0; i < xs.length; i++) {
    const [x, z] = [xs[i]!, zs[i]!];
    for (let bx = Math.floor((x - reach) / BLOCK); bx <= (x + reach) / BLOCK; bx++) {
      for (let bz = Math.floor((z - reach) / BLOCK); bz <= (z + reach) / BLOCK; bz++) {
        const key = cellKey(bx, bz);
        if (found.has(key)) continue;
        const [dx, dz] = [Math.max(0, bx * BLOCK - x, x - (bx + 1) * BLOCK), Math.max(0, bz * BLOCK - z, z - (bz + 1) * BLOCK)];
        if (Math.hypot(dx, dz) < reach) found.set(key, [bx, bz]);
      }
    }
  }
  return [...found.values()];
}

const dilate = (blocks: readonly (readonly [number, number])[]): [number, number][] => {
  const found = new Map<number, [number, number]>();
  for (const [bx, bz] of blocks) for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) found.set(cellKey(bx + dx, bz + dz), [bx + dx, bz + dz]);
  return [...found.values()];
};
const cellOf = (block: number): number => Math.floor(block / CELL_BLOCKS);
const problemOf = (error: unknown): unknown => (error instanceof OverpassError ? new RealError(error.kind === 'heavy' ? 'server' : error.kind, error.message) : error);

/** Immer dieselbe Reihenfolge, gleich welches Stück der Karte zuerst ankam. */
const byId = (things: ReadonlyMap<string, Thing>): Thing[] => [...things.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
const blockBox = (bx: number, bz: number, by: number): Box => [bx * BLOCK - by, bz * BLOCK - by, (bx + 1) * BLOCK + by, (bz + 1) * BLOCK + by];

/** Reihenfolge der Blöcke in einem Stück der Karte: außen herum, damit jedes Nachbarstück nur einmal geladen wird. */
const RING = [0, 1, 2, 3, 11, 12, 13, 4, 10, 15, 14, 5, 9, 8, 7, 6];

/** Blöcke entlang der Tour, ein Stück der Karte nach dem anderen: So liegt immer nur die nähere Umgebung im Speicher. */
function alongTour(blocks: readonly [number, number][], path: PathIndex): [number, number][] {
  const first = new Map<number, number>();
  const cell = ([bx, bz]: [number, number]): number => cellKey(cellOf(bx), cellOf(bz));
  for (const block of blocks) {
    const { best } = path.nearest((block[0] + 0.5) * BLOCK, (block[1] + 0.5) * BLOCK, REACH + BLOCK);
    first.set(cell(block), Math.min(first.get(cell(block)) ?? Infinity, best < 0 ? path.points.length : best));
  }
  const place = ([bx, bz]: [number, number]): number => RING[(bz - cellOf(bz) * CELL_BLOCKS) * CELL_BLOCKS + bx - cellOf(bx) * CELL_BLOCKS]!;
  return [...blocks].sort((a, b) => first.get(cell(a))! - first.get(cell(b))! || cell(a) - cell(b) || place(a) - place(b));
}

/** Geholte Stücke der Karte. Im Speicher bleiben nur die zuletzt gebrauchten. */
class Sheets {
  private readonly ready = new Map<string, { things: Thing[]; size: number }>();
  /** Was sich nicht zwischenspeichern ließ, bleibt im Speicher. */
  private readonly held = new Map<string, Thing[]>();

  constructor(private readonly env: Pick<BuildEnv, 'loadCell'>, private readonly cells: { has(key: string): boolean }) {}

  hold(key: string, things: Thing[]): void {
    this.held.set(key, things);
  }

  keep(key: string, things: Thing[]): void {
    this.ready.delete(key);
    this.ready.set(key, { things, size: things.reduce((sum, { line }) => sum + line.length + 4, 0) });
    let total = 0;
    for (const { size } of this.ready.values()) total += size;
    for (const [old, { size }] of this.ready) {
      if (total <= CACHED || old === key) break;
      this.ready.delete(old);
      total -= size;
    }
  }

  async get(key: string): Promise<Thing[]> {
    const things = this.ready.get(key)?.things ?? this.held.get(key) ?? (await this.env.loadCell(key))?.things;
    if (!things) throw new RealError('full', 'Der Speicher des Browsers hat Kartendaten verworfen. Bitte noch einmal laden.');
    this.keep(key, things);
    return things;
  }

  /** Alles, was das Rechteck berührt. */
  async around(box: Box): Promise<Thing[]> {
    const own = new Map<string, Thing>();
    for (let cx = cellOf(Math.floor(box[0] / BLOCK)); cx <= cellOf(Math.floor(box[2] / BLOCK)); cx++) {
      for (let cz = cellOf(Math.floor(box[1] / BLOCK)); cz <= cellOf(Math.floor(box[3] / BLOCK)); cz++) {
        const key = `${cx}/${cz}`;
        if (this.cells.has(key)) for (const thing of await this.get(key)) if (!own.has(thing.id) && touches(boxOf(thing.line), box)) own.set(thing.id, thing);
      }
    }
    return byId(own);
  }
}

/**
 * Rechnet die Welt einer Tour und legt sie blockweise ab. Der Kopf ist das Ergebnis; erst wer ihn speichert,
 * macht die Welt gültig. Unterbrochen, geht es beim nächsten Mal mit den schon geholten Karten weiter.
 */
export async function buildWorld(track: TrackData, env: BuildEnv): Promise<Head> {
  const { origin } = track;
  if (!origin) throw new RealError('place', 'Zu dieser Strecke ist kein Ort gespeichert. Bitte dieselbe Datei noch einmal importieren.');
  if (track.length > LONGEST) throw new RealError('long', `Die Tour ist zu lang für die echte Strecke, möglich sind zurzeit ${LONGEST / 1000} km.`);
  const begun = env.now();
  let computeMs = 0;
  const compute = <T>(work: () => T): T => {
    const start = env.now();
    try {
      return work();
    } finally {
      computeMs += env.now() - start;
    }
  };
  let waiting = false;
  const say = (stage: Stage, share: number): void => env.progress({ stage, share, waiting });
  say('karte', 0);

  // --- Karte
  const projection = new Projection(origin);
  const rough = blocksOf(track, 40);
  const cells = new Map<string, { cx: number; cz: number; box: Box }>();
  const course = { points: [...track.xs].map((x, i) => ({ x, z: track.zs[i]!, y: 0, bridge: false, way: '' })) };
  const index = new PathIndex(course.points);
  for (const [bx, bz] of rough) {
    // Nur das Stück mit Kacheln in Reichweite fragen, nicht den ganzen Block.
    const near = index.roughIn([bx * BLOCK, bz * BLOCK, (bx + 1) * BLOCK, (bz + 1) * BLOCK], 1000);
    const [cx, cz] = [cellOf(bx), cellOf(bz)];
    for (let t = 0; t < BLOCK_TILES ** 2; t++) {
      const [x0, z0] = [bx * BLOCK + (t % BLOCK_TILES) * SIDE, bz * BLOCK + Math.floor(t / BLOCK_TILES) * SIDE];
      if (near(x0 + SIDE / 2, z0 + SIDE / 2) > REACH + 100) continue;
      const key = `${cx}/${cz}`;
      const cell = cells.get(key);
      if (!cell) cells.set(key, { cx, cz, box: [x0, z0, x0 + SIDE, z0 + SIDE] });
      else cell.box = [Math.min(cell.box[0], x0), Math.min(cell.box[1], z0), Math.max(cell.box[2], x0 + SIDE), Math.max(cell.box[3], z0 + SIDE)];
    }
  }
  const boundsOf = ([x0, z0, x1, z1]: Box): Bounds => {
    const [a, b] = [projection.toEarth({ x: x0 - 5, z: z1 + 5 }), projection.toEarth({ x: x1 + 5, z: z0 - 5 })];
    return { south: a.lat, west: a.lon, north: b.lat, east: b.lon };
  };
  let requests = 0;
  /** Hat der Dienst in diesem Versuch schon geantwortet? Und wie lange brauchte er zuletzt? */
  let [answered, took] = [false, 0];
  const ask = async (query: string, stage: () => void): Promise<unknown[]> => {
    for (let tries = 0; ; tries++) {
      if (requests > 0) await env.rest(Math.min(LONGEST_PAUSE_MS, Math.max(PAUSE_MS, took)));
      requests++;
      const asked = env.now();
      try {
        const elements = await env.ask(query, () => {
          waiting = true;
          stage();
        });
        answered = true;
        return elements;
      } catch (error) {
        // War er noch nie zu erreichen, fehlt das Netz ganz: gleich melden.
        if (!(error instanceof OverpassError) || (error.kind !== 'offline' && error.kind !== 'busy') || !answered || tries >= RETRY_MS.length) throw error;
        waiting = true;
        stage();
        await env.rest(RETRY_MS[tries]!);
      } finally {
        took = env.now() - asked;
        waiting = false;
      }
    }
  };
  const fetchThings = async (box: Box, stage: () => void): Promise<Thing[]> => {
    let elements: unknown[];
    try {
      elements = await ask(cellQuery(boundsOf(box)), stage);
    } catch (error) {
      const [x0, z0, x1, z1] = box;
      if (!(error instanceof OverpassError) || error.kind !== 'heavy' || Math.max(x1 - x0, z1 - z0) < SMALLEST * 2) throw problemOf(error);
      const [mx, mz] = [(x0 + x1) / 2, (z0 + z1) / 2];
      const parts = new Map<string, Thing>();
      for (const part of [[x0, z0, mx, mz], [mx, z0, x1, mz], [x0, mz, mx, z1], [mx, mz, x1, z1]] as Box[]) for (const thing of await fetchThings(part, stage)) parts.set(thing.id, thing);
      return [...parts.values()];
    }
    return compute(() => readElements(elements, projection));
  };

  /** Meer, aus einer Anfrage nach der Küste für die ganze Tour. */
  const fetchSea = async (): Promise<Thing[]> => {
    const squares = [...cells.values()].map(({ cx, cz }) => [cx, cz] as const);
    const query = coastQuery(squares.map(([cx, cz]) => boundsOf([cx * SQUARE, cz * SQUARE, (cx + 1) * SQUARE, (cz + 1) * SQUARE])));
    let cell = await env.loadCell(COAST);
    if (cell?.query !== query) {
      let elements: unknown[];
      try {
        elements = await ask(query, () => say('karte', 0.55));
      } catch (error) {
        throw problemOf(error);
      }
      cell = { query, things: compute(() => readElements(elements, projection)), votes: [] };
      await env.saveCell(COAST, cell).catch(() => {});
    }
    const { things } = cell;
    return compute(() => seaOf(things.filter(({ tags, line }) => tags['natural'] === 'coastline' && line.length > 1).map(({ line }) => [...line]), squares, SQUARE));
  };

  // Nur was die ganze Tour betrifft, bleibt im Speicher. Alles andere liegt in den gespeicherten Stücken.
  const [usable, tight] = [nearTrack(track), besideTrack(track)];
  const [ways, waters, obstacles] = [new Map<string, Thing>(), new Map<string, Thing>(), new Map<string, Thing>()];
  const scout = new BridgeScout();
  const votes: Votes = new Map();
  const sheets = new Sheets(env, cells);
  let done = 0;
  /** Stellen der Tour in diesem Stück, an denen die Karte gar nichts zeigt. Auf einem See oder im Wald fehlen Wege zu Recht. */
  const blankIn = (things: readonly Thing[], cx: number, cz: number): number => {
    const near = new Bins<true>(FAR_OFF);
    for (const { line } of things) for (let i = 1; i < line.length; i++) near.put(boxOf([line[i - 1]!, line[i]!]), true);
    const areas = things.filter(({ line }) => closed(line)).map((thing) => ({ ...thing, box: boxOf(thing.line) }));
    let count = 0;
    for (let i = 0; i < track.xs.length; i++) {
      const [x, z] = [track.xs[i]!, track.zs[i]!];
      if (Math.floor(x / SQUARE) === cx && Math.floor(z / SQUARE) === cz && near.within([x - FAR_OFF, z - FAR_OFF, x + FAR_OFF, z + FAR_OFF]).size === 0 && !areas.some(({ box, line }) => touches(box, [x, z, x, z]) && inside([line], x, z))) count++;
    }
    return count / track.xs.length;
  };
  let blank = 0;
  for (const [key, { cx, cz, box }] of cells) {
    const stage = (): void => say('karte', (done / cells.size) * 0.55);
    stage();
    const query = cellQuery(boundsOf(box));
    let cell = await env.loadCell(key);
    if (cell?.query !== query) {
      const things = await fetchThings(box, stage);
      cell = { query, things, votes: compute(() => countVotes(things, (x, z) => Math.floor(x / SQUARE) === cx && Math.floor(z / SQUARE) === cz)) };
      try {
        await env.saveCell(key, cell);
      } catch {
        sheets.hold(key, things);
      }
    }
    sheets.keep(key, cell.things);
    blank += compute(() => blankIn(cell.things, cx, cz));
    // Sofort aufhören: Ein Dienst, der nur ein Land kennt, antwortet sonst hundertmal mit nichts.
    if (blank > MOST_BLANK) throw new RealError('blank', 'Der Kartendienst kennt in der Gegend dieser Tour keine Wege. Vermutlich liegt sie außerhalb seines Gebiets.');
    for (const thing of cell.things) {
      if (usable(thing)) ways.set(thing.id, thing);
      if (isWater(thing)) waters.set(thing.id, thing);
      if (tight(thing)) obstacles.set(thing.id, thing);
    }
    scout.scout(cell.things);
    for (const [id, green, grey] of cell.votes) {
      const [a, b] = votes.get(id) ?? [0, 0];
      votes.set(id, [a + green, b + grey]);
    }
    done++;
  }
  for (const sea of await fetchSea()) waters.set(sea.id, sea);

  // --- Tour auf die Wege legen
  say('hoehen', 0.55);
  await env.rest(0);
  const matched = compute(() => buildPath(track, byId(ways), byId(obstacles)));
  ways.clear();
  obstacles.clear();
  const path = new PathIndex(matched.points);
  const lined = { xs: matched.points.map(({ x }) => x), zs: matched.points.map(({ z }) => z) };
  const blocks = blocksOf(lined)
    .filter(([bx, bz]) => tilesOf(path, bx, bz).length > 0)
    .sort((a, b) => cellOf(a[1]) - cellOf(b[1]) || cellOf(a[0]) - cellOf(b[0]) || a[1] - b[1] || a[0] - b[0]);
  const route = compute(() => alongTour(blocks, path));

  // --- Höhen
  const heights = new Heights(projection, env.tile);
  const wide = dilate(route);
  for (const [at, [bx, bz]] of wide.entries()) {
    say('hoehen', 0.56 + (at / wide.length) * 0.09);
    await heights.load(bx, bz);
  }
  heights.release();

  // --- Wasserspiegel und Brücken der ganzen Tour
  say('welt', 0.65);
  const terrain = new Terrain(heights.field, path, blocks);
  const work = terrain.prepare(byId(waters));
  while (!compute(() => work.next()).done) await env.rest(0);
  waters.clear();
  const spans = new Map<string, Thing>();
  for (const key of cells.keys()) {
    for (const thing of await sheets.get(key)) if (scout.wanted(thing)) spans.set(thing.id, thing);
    await env.rest(0);
  }
  const bridges = compute(() => new Bridges(byId(spans), path, terrain));
  spans.clear();
  await env.rest(0);

  // --- Boden formen
  const shapes = new Shapes();
  for (const [at, [bx, bz]] of route.entries()) {
    say('welt', 0.68 + (at / route.length) * 0.12);
    const box = blockBox(bx, bz, SHAPE_MARGIN);
    // Straßen am Boden zählen nur, wo ein Damm steht.
    const things = bridges.dams.within(blockBox(bx, bz, SHAPE_MARGIN + 60)).size > 0 ? await sheets.around(blockBox(bx, bz, AROUND_BLOCK)) : [];
    await shapes.put(bx, bz, compute(() => shapeBlock(terrain, bridges, bridges.levelIn(things, box), bx, bz)));
    await env.rest(0);
  }
  const heightAt = (x: number, z: number): number => shapes.heightAt(x, z);
  const { decks, painted, fills } = await bridges.decks(heightAt, (places) => {
    const near = new Map<number, [number, number]>();
    for (const { x, z } of places) {
      for (const dx of [-20, 20]) for (const dz of [-20, 20]) {
        const [bx, bz] = [Math.floor((x + dx) / BLOCK), Math.floor((z + dz) / BLOCK)];
        near.set(cellKey(bx, bz), [bx, bz]);
      }
    }
    return shapes.open(near.values());
  });
  const over = (line: readonly Point3[]): Box => boxOf(line.map(([x, , z]): Point2 => [x, z]));
  const shared: Shared = {
    terrain, votes, heightAt,
    decks: new Placed(decks, ({ line }) => over(line)), fills: new Placed(fills, over), painted: new Placed(painted, ({ line }) => boxOf(line)),
  };
  await env.rest(0);

  // --- Blöcke füllen
  let [bytes, houses, trees] = [0, 0, 0];
  for (const [at, [bx, bz]] of route.entries()) {
    say('welt', 0.8 + (at / route.length) * 0.2);
    const things = await sheets.around(blockBox(bx, bz, AROUND_BLOCK));
    await shapes.open(dilate([[bx, bz]]));
    const block = compute(() => fillBlock(shared, bx, bz, shapes.get(bx, bz), things));
    houses += block.houses.length;
    trees += block.trees.length;
    bytes += await env.saveBlock(block);
    await env.rest(0);
  }
  say('welt', 1);
  const total = (matched.points.length - 1) * matched.step;
  return {
    id: track.id, version: VERSION, loadedAt: begun, length: track.length, loop: track.loop, path: toPathData(matched, terrain.covered), blocks,
    stats: {
      houses, trees, bytes, computeMs: Math.round(computeMs), totalMs: Math.round(env.now() - begun), requests, tiles: heights.count,
      offsets: matched.offsets, heightGap: matched.heightGap, stretch: total / track.length, jumps: matched.jumps, blank,
    },
  };
}

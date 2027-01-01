import { Bins, boxOf, inside } from '../../real/geometry';
import { RealRoad } from '../../real/road';
import { HEIGHT_ROW, heightIn } from '../../real/shape';
import { BLOCK, BLOCK_CELLS, BLOCK_TILES, blockKey, CELL, SIDE, TILE, type Bau, type Block, type Kopf, type Point2, type Point3, type Stroke, type TreeKind } from '../../real/types';
import { greenOf, heightsOf, sceneOf } from '../real/blockScene';
import type { Quality } from '../quality';
import { baum, type Chance } from './baeume';
import { bau, mast, Schrift } from './bauten';
import { Beiwerk, stuecke } from './beiwerk';
import { ABSTAND, stelleAuf, type Stelle, type Wesen } from './felddinge';
import { Flur, Siedlung } from './flur';
import { haus } from './haeuser';
import { HALME, schilder, type Schild } from './kleinzeug';
import { isTier, Leben } from './leben';
import { Tinte } from './linien';
import { Bild, Maler } from './malen';
import { farbeOf } from './muster';
import { buffersOf, Felder, KIND, Netz, netzOf, rgb, type NetzData, type P3, type Rgb } from './netz';
import { WURF } from './sonne';

/** Kachel des Bodens: Ecke ab der Ecke des Blocks, Kantenlänge, Form. */
export interface Kachel { x: number; z: number; side: number; netz: NetzData }
/** Wie ein Netz gezeichnet wird (welt.ts). */
export type Art = 'fest' | 'nah' | 'weit' | 'gras' | 'tinte' | 'tafeln' | 'schrift' | 'leben';
/** Ein Block im Comic-Stil, fertig für die Grafikeinheit. */
export interface ComicBlock {
  bx: number;
  bz: number;
  /** nah und weit mit derselben Nummer sind dieselben Bäume, fein und grob. */
  netze: { art: Art; nummer: number; netz: NetzData }[];
  kacheln: Kachel[];
  /** Punkte der Fahrlinie, die im Schatten liegen. */
  schatten: number[];
}
export const transfersOf = ({ netze, kacheln }: ComicBlock): ArrayBuffer[] => [...netze, ...kacheln].flatMap(({ netz }) => buffersOf(netz));

interface Baum { p: P3; kind: TreeKind; size: number; near: number; chance: Chance }
/** Was Nachbarn von einem Block brauchen: Boden, Grün, Schatten. */
interface Grund {
  block: Block;
  heights: Int32Array;
  green: Uint8Array;
  bild: Bild;
  trees: Baum[];
  /** Einzelne Dinge und Tiere, aus dem Block und dazuerfunden. */
  bauten: Bau[];
  wesen: Wesen[];
  /** Häuser nach dem Ort ihres Schattens. */
  houses: Bins<{ ring: Point2[]; high: number }>;
  /** Schatten von Brücken, wie sie auf dem Boden liegen. */
  bridges: Bins<Point2[]>;
  /** Schatten von Kronen: Mitte und Halbmesser, quer zur Sonne. */
  crowns: Bins<Point3>;
  away: (x: number, z: number) => number;
  /** Was wo liegt; null = zu weit weg von der Tour, dort steht nichts Kleines. */
  flur: Flur | null;
  /** Straßen, über Land ohne Gehweg. Braucht die Häuser der Nachbarn, deshalb erst beim Zeichnen (ausbauen). */
  strokes?: Stroke[];
}

/** So nah an der Tour braucht ein Block seine Flur, m. */
const TENDED = 230;
/** So viele Blöcke bleiben im Hintergrund stehen. Nötig sind die um den Fahrer samt Nachbarn. */
const KEPT = 40;
/** Weiter neben der Tour entfallen Geländerstäbe und alles, was so schmal ist, m. */
const [FINE, THIN] = [55, 0.13];
/** Näher an der Tour bekommt ein Baum eine feine Fassung, m. */
const ROUND = 75;
/** So weit neben der Tour bekommen Häuser auf Hoch Striche, m. */
const INKED = 260;
const [SX, SZ] = WURF;

/** Baut Blöcke und malt Böden. Läuft im Hintergrund (world.worker.ts); ohne Kacheln zu malen auch in Tests. */
export class Bauer {
  private readonly known = new Map<string, Promise<Grund | null>>();
  private readonly existing: ReadonlySet<string>;
  private readonly road: RealRoad;
  /** Stücke der Tour je Block. */
  private readonly pieces: ReadonlyMap<string, number[]>;
  /** Alle Punkte der Fahrlinie. */
  private readonly line = new Bins<number>(16);
  /** Stellen, an denen es etwas zu sehen geben soll. */
  private readonly stellen: Stelle[] = [];
  private maler: Maler | null = null;
  private readonly hoch: boolean;
  /** Echte Strecke; erfundene haben eine feste Fahrbahnbreite. */
  private readonly echt: boolean;

  constructor(private readonly head: Kopf, private readonly stufe: Quality, private readonly load: (bx: number, bz: number) => Promise<Block | null>) {
    this.hoch = stufe === 'hoch';
    this.echt = head.half === undefined;
    const { path, length, loop, blocks } = head;
    this.existing = new Set(blocks.map(([bx, bz]) => blockKey(bx, bz)));
    this.road = new RealRoad(path, length, loop, { length, loop });
    this.pieces = stuecke((meter) => this.road.pointAt(meter), this.road.total, (x, z) => blockKey(Math.floor(x / BLOCK), Math.floor(z / BLOCK)));
    for (let i = 0; i < path.xs.length; i++) this.line.put([path.xs[i]!, path.zs[i]!, path.xs[i]!, path.zs[i]!], i);
    for (let nummer = 0; (nummer + 0.5) * ABSTAND < this.road.total; nummer++) {
      const { x, z, dirX, dirZ } = this.road.pointAt((nummer + 0.5) * ABSTAND);
      // Im Tunnel gibt es nichts zu sehen.
      if (path.bridge[Math.round(((nummer + 0.5) * ABSTAND) / path.step)] !== 2) this.stellen.push({ nummer, x, z, dirX, dirZ });
    }
  }

  /** Abstand zur Fahrlinie, höchstens most. */
  private clear(x: number, z: number, most: number): number {
    const { xs, zs } = this.head.path;
    let least = most;
    for (const i of this.line.within([x - most, z - most, x + most, z + most])) least = Math.min(least, Math.hypot(xs[i]! - x, zs[i]! - z));
    return least;
  }

  private grund(bx: number, bz: number): Promise<Grund | null> {
    const key = blockKey(bx, bz);
    if (!this.existing.has(key)) return Promise.resolve(null);
    const known = this.known.get(key);
    // Zuletzt gebraucht steht hinten.
    this.known.delete(key);
    const found = known ?? this.load(bx, bz).then((block) => {
      if (!block) throw new Error('fehlt im Speicher');
      return this.lay(block);
    });
    this.known.set(key, found);
    if (!known) found.catch(() => this.known.delete(key));
    for (const old of this.known.keys()) {
      if (this.known.size <= KEPT) break;
      this.known.delete(old);
    }
    return found;
  }

  /** Der Block und seine acht Nachbarn, soweit es sie gibt. */
  private async around(bx: number, bz: number): Promise<{ own: Grund; all: Map<string, Grund> }> {
    const keys = [-1, 0, 1].flatMap((dx) => [-1, 0, 1].map((dz) => [bx + dx, bz + dz] as const));
    const found = await Promise.all(keys.map(([x, z]) => this.grund(x, z)));
    const all = new Map(found.flatMap((ground, i) => (ground ? [[blockKey(...keys[i]!), ground] as const] : [])));
    const own = all.get(blockKey(bx, bz));
    if (!own) throw new Error('Diesen Block gibt es nicht');
    return { own, all };
  }

  private lay(block: Block): Grund {
    const { bx, bz, decks, houses: list, furniture = [] } = block;
    const { path } = this.head;
    const heights = heightsOf(block);
    const [x0, z0] = [bx * BLOCK, bz * BLOCK];
    const near: Point2[] = [];
    for (let i = 0; i < path.xs.length; i += 3) if (Math.abs(path.xs[i]! - x0 - BLOCK / 2) < BLOCK / 2 + 320 && Math.abs(path.zs[i]! - z0 - BLOCK / 2) < BLOCK / 2 + 320) near.push([path.xs[i]!, path.zs[i]!]);
    const away = (x: number, z: number): number => near.reduce((least, [u, v]) => Math.min(least, Math.hypot(u - x, v - z)), Infinity);
    const bild = new Bild(WURF);
    const [houses, bridges] = [new Bins<{ ring: Point2[]; high: number }>(32), new Bins<Point2[]>(32)];
    for (const house of list) {
      const { ring } = house;
      const high = haus(null, house);
      bild.house(ring, high);
      const [u0, v0, u1, v1] = boxOf(ring);
      houses.put([Math.min(u0, u0 + SX * high), Math.min(v0, v0 + SZ * high), Math.max(u1, u1 + SX * high), Math.max(v1, v1 + SZ * high)], { ring, high });
    }
    for (const { kind, width, line } of decks) {
      for (let i = 1; kind !== 'tour' && i < line.length; i++) {
        const [a, b] = [line[i - 1]!, line[i]!];
        if (Math.floor(b[0] / BLOCK) !== bx || Math.floor(b[2] / BLOCK) !== bz) continue;
        const size = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
        const [nx, nz] = [(-(b[2] - a[2]) / size) * (width / 2), ((b[0] - a[0]) / size) * (width / 2)];
        const fall = ([x, y, z]: P3, side: number): Point2 => { const high = Math.max(0, y - heightIn(heights, bx, bz, x, z)); return [x + nx * side + SX * high, z + nz * side + SZ * high]; };
        // In Kurven etwas überlappend, sonst fiele Licht durch die Knicke.
        const [ex, ez] = [((b[0] - a[0]) / size) * width * 0.12, ((b[2] - a[2]) / size) * width * 0.12];
        const ring = [fall(a, -1), fall(a, 1), fall(b, 1), fall(b, -1)].map(([x, z], k): Point2 => (k < 2 ? [x - ex, z - ez] : [x + ex, z + ez]));
        // Wo die Platte auf dem Boden aufliegt, fiele der Schatten auf die Straße davor.
        if (Math.max(a[1] - heightIn(heights, bx, bz, a[0], a[2]), b[1] - heightIn(heights, bx, bz, b[0], b[2])) < 0.5) continue;
        bild.patch(ring);
        bridges.put(boxOf(ring), ring);
      }
    }
    const green = greenOf(block);
    let flur: Flur | null = null;
    let { bauten = [] } = block;
    let [wesen, planted]: [Wesen[], Block['trees']] = [[], block.trees];
    if (near.some(([x, z]) => x > x0 - TENDED && x < x0 + BLOCK + TENDED && z > z0 - TENDED && z < z0 + BLOCK + TENDED)) {
      flur = new Flur(block, this.echt ? new Siedlung(list).strassen(block.strokes) : block.strokes, this.echt);
      if (this.echt) flur.begruenen(green);
      const fund = this.beleben(block, bauten, heights, flur);
      bauten = [...bauten.filter(({ art }) => !isTier(art)), ...fund.bauten];
      planted = [...planted, ...fund.baeume];
      ({ wesen } = fund);
    } else bauten = bauten.filter(({ art }) => !isTier(art));
    const trees = planted.flatMap(([x, z, kind, size]): Baum[] => {
      const chance: Chance = (salt) => { const value = Math.sin(x * 12.9898 + z * 78.233 + salt * 37.719) * 43758.5453; return value - Math.floor(value); };
      const far = away(x, z);
      // Weit weg verdecken sich die Bäume ohnehin: Dort steht jeder zweite, etwas größer, und kein Busch.
      if (kind === 'bush' ? far > 140 : far > 220 && chance(40) < 0.5) return [];
      return [{ p: [x, heightIn(heights, bx, bz, x, z), z], kind, size: far > 220 ? size * 1.15 : size, near: far, chance }];
    });
    const crowns = new Bins<Point3>(16);
    for (const { p, kind, size, near: far, chance } of trees) {
      for (const [x, z, high, radius] of baum(null, p, kind, size, far, chance, 1, this.hoch)) {
        bild.ball(x, z, high, radius);
        const [u, v] = [x + SX * high, z + SZ * high];
        if (far < 30) crowns.put([u - radius, v - radius, u + radius, v + radius], [u, v, radius]);
      }
      if (kind !== 'bush') bild.stem(p[0], p[2], 3 * size, 0.4 * size);
    }
    for (const { kind, x, z, high = 5.6 } of furniture) bild.stem(x, z, kind === 'laterne' ? high : 2.9, 0.13);
    for (const item of bauten) {
      if (away(item.x, item.z) > 200) continue;
      for (const [x, z, high, radius] of bau(null, null, item)) bild.ball(x, z, high, radius);
      const pole = mast(item);
      if (pole) bild.stem(...pole);
    }
    return { block, heights, green, bild, trees, bauten, wesen, houses, bridges, crowns, away, flur };
  }

  /** Erfindet dazu, was auf den Flächen stehen und leben könnte (felddinge.ts). */
  private beleben(block: Block, bauten: readonly Bau[], heights: Int32Array, flur: Flur): ReturnType<typeof stelleAuf> {
    const { bx, bz } = block;
    const [x0, z0] = [bx * BLOCK, bz * BLOCK];
    const mine = (x: number, z: number): boolean => x >= x0 && x < x0 + BLOCK && z >= z0 && z < z0 + BLOCK;
    const standing = new Bins<Point3>(32);
    const stands = (x: number, z: number, r: number): void => standing.put([x - r, z - r, x + r, z + r], [x, z, r]);
    for (const [x, z, kind, size] of block.trees) stands(x, z, (kind === 'bush' ? 0.9 : 1.6) * size);
    for (const { x, z } of block.furniture ?? []) stands(x, z, 0.6);
    for (const { art, x, z, size = 1, line } of bauten) {
      if (art === 'zaun') for (const [u, , v] of line ?? []) stands(u, v, 1.6);
      else if (art !== 'leitung' && art !== 'ballon') stands(x, z, art === 'silo' ? size + 1 : art === 'windrad' || art === 'strommast' ? 3 : art === 'steg' ? 24 : art === 'huette' || art === 'stamm' ? 2.8 : 1.5);
    }
    for (const { line } of block.barriers) for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      const count = Math.ceil(Math.hypot(b[0] - a[0], b[2] - a[2]) / 1.5) || 1;
      for (let k = 0; k <= count; k++) stands(a[0] + ((b[0] - a[0]) * k) / count, a[2] + ((b[2] - a[2]) * k) / count, 0.9);
    }
    return stelleAuf({
      bx, bz, stufe: this.stufe, half: this.head.half ?? 0,
      stellen: this.stellen.filter(({ x, z }) => x > x0 - 130 && x < x0 + BLOCK + 130 && z > z0 - 130 && z < z0 + BLOCK + 130),
      // Außerhalb kennt der Block nichts: Dort stellt der Nachbar auf.
      flaeche: (x, z) => (mine(x, z) ? flur.at(x, z) : 'haus'),
      heightAt: (x, z) => heightIn(heights, bx, bz, x, z),
      clear: (x, z, most) => this.clear(x, z, most),
      taken: (x, z, by) => [...standing.within([x - by, z - by, x + by, z + by])].some(([u, v, r]) => Math.hypot(u - x, v - z) < by + r),
    }, bauten.filter(({ art }) => isTier(art)));
  }

  /** Zweiter Schritt, sobald die Nachbarn da sind. */
  private ausbauen(own: Grund, all: ReadonlyMap<string, Grund>): Stroke[] {
    return (own.strokes ??= this.echt ? new Siedlung([...all.values()].flatMap(({ block }) => block.houses)).strassen(own.block.strokes) : own.block.strokes);
  }

  /** Alles, was in einem Block steht, und die Form seines Bodens. Wirft, wenn er fehlt. */
  async block(bx: number, bz: number): Promise<ComicBlock> {
    const { own, all } = await this.around(bx, bz);
    const { block, away, heights } = own;
    const { hoch, stufe, head: { path } } = this;
    const [ox, oz] = [bx * BLOCK, bz * BLOCK];
    const net = (): Netz => new Netz(ox, oz);
    const fields = new Felder(away, net);
    const trees = new Felder(away, () => ({ nah: net(), weit: net() }));
    // Gras reicht nicht so weit und wirft keinen Schatten.
    const grass = new Felder(away, net);
    const inks = new Felder(away, () => new Tinte(ox, oz));
    /** Liegt der Ort im Schatten eines Hauses oder einer Brücke? up = Höhe über dem Boden, m. */
    const shaded = (x: number, z: number, up: number): boolean => [...all.values()].some(({ houses, bridges }) => bridges.at(x, z).some((ring) => inside([ring], x, z)) || houses.at(x, z).some(({ ring, high }) => {
      const long = high - up;
      const steps = Math.max(1, Math.ceil((long * Math.hypot(SX, SZ)) / 3));
      for (let k = 0; k <= steps; k++) if (inside([ring], x - (SX * long * k) / steps, z - (SZ * long * k) / steps)) return true;
      return false;
    }));

    for (const house of block.houses) {
      const [x, z] = house.ring[0]!;
      haus(fields.at(x, z), house, hoch && away(x, z) < INKED ? inks.at(x, z) : null);
    }
    // Brücken, Bordsteine, Laternen und Geländer aus dem gemeinsamen Kern; Häuser, Bäume und Tafeln eigene
    const { furniture = [] } = block;
    const { city, water, dashes } = sceneOf({ ...block, strokes: this.ausbauen(own, all), furniture: furniture.filter(({ kind }) => kind !== 'schild').map((item) => (item.kind === 'halt' ? { ...item, look: [] } : item)) }, path);
    enter(fields, { city, water, dashes }, ox, oz, away);
    for (const { p, kind, size, near, chance } of own.trees) {
      const light = shaded(p[0], p[2], 3) ? 0 : 1;
      if (near < ROUND && stufe !== 'niedrig') {
        const { nah, weit } = trees.at(p[0], p[2]);
        baum(nah, p, kind, size, near, chance, light, hoch);
        baum(weit, p, kind, size, near, chance, light, hoch, true);
      } else baum(fields.at(p[0], p[2]), p, kind, size, near, chance, light, hoch);
    }
    const letters = new Schrift(ox, oz);
    for (const item of own.bauten) bau(fields.at(item.x, item.z), letters, item);
    const alive = new Felder(away, () => new Leben(ox, oz));
    for (const { art, x, z, turn, weg, pick, size = 1, up = 0 } of own.wesen) {
      const at = (side: number, front: number): number => heightIn(heights, bx, bz, x + Math.cos(turn) * side + Math.sin(turn) * front, z - Math.sin(turn) * side + Math.cos(turn) * front);
      const reach = weg > 1 && !up ? weg : 1;
      const y = art === 'ente' ? spiegelAt(block, x, z) : at(0, 0);
      alive.at(x, z).add({ art, x, y: y + up, z, turn, weg, pick, size, along: up || art === 'ente' ? 0 : (at(0, reach) - at(0, 0)) / reach, across: at(0.5, 0) - at(-0.5, 0), ground: rgb(farbeOf(own.flur?.at(x, z) ?? '')) });
    }
    const signs = furniture.filter(({ kind, x, z }) => (kind === 'schild' || kind === 'halt') && away(x, z) < 150).map(({ kind, x, y, z, turn, look = [] }): Schild => ({ x, y, z, turn, look, post: kind === 'schild' }));
    const boards = schilder(signs, (x, z) => fields.at(x, z), ox, oz);

    const groundAt = (x: number, z: number): { ground: Grund | undefined; cx: number; cz: number } => { const [cx, cz] = [Math.floor(x / BLOCK), Math.floor(z / BLOCK)]; return { ground: all.get(blockKey(cx, cz)), cx, cz }; };
    const beside = new Beiwerk({
      at: (meter) => this.road.pointAt(meter),
      crop: (x, z) => {
        const { ground, cx, cz } = groundAt(x, z);
        const crop = ground?.flur?.at(x, z);
        return ground && crop && crop in HALME ? { crop, p: [x, heightIn(ground.heights, cx, cz, x, z), z] } : null;
      },
      green: (x, z) => {
        const { ground, cx, cz } = groundAt(x, z);
        const at = Math.floor(z - cz * BLOCK) * BLOCK + Math.floor(x - cx * BLOCK);
        return ground && ground.green[at >> 3]! & (1 << (at & 7)) ? [x, heightIn(ground.heights, cx, cz, x, z), z] : null;
      },
      clear: (x, z) => {
        let least = Infinity;
        for (const i of this.line.within([x - 3, z - 3, x + 3, z + 3])) least = Math.min(least, Math.hypot(path.xs[i]! - x, path.zs[i]! - z));
        return least;
      },
      sunny: (x, z) => (shaded(x, z, 0) ? 0 : 1),
      half: this.head.half ?? 0,
    }, { fields, trees, grass }, stufe);
    for (const piece of this.pieces.get(blockKey(bx, bz)) ?? []) beside.strew(piece);

    const netze: ComicBlock['netze'] = [];
    const put = (art: Art, nummer: number, netz: NetzData | null): void => { if (netz) netze.push({ art, nummer, netz }); };
    fields.all().forEach((field, i) => put('fest', i, field.build()));
    trees.all().forEach(({ nah, weit }, i) => {
      put('nah', i, nah.build());
      put('weit', i, weit.build());
    });
    grass.all().forEach((field, i) => put('gras', i, field.build()));
    inks.all().forEach((field, i) => put('tinte', i, field.build()));
    alive.all().forEach((field, i) => put('leben', i, field.build()));
    put('tafeln', 0, boards);
    put('schrift', 0, letters.build());
    const schatten: number[] = [];
    const leafy = (x: number, z: number): boolean => [...all.values()].some(({ crowns }) => crowns.at(x, z).some(([u, v, radius]) => Math.hypot(u - x, v - z) < radius));
    for (const i of this.line.within([ox, oz, ox + BLOCK - 0.01, oz + BLOCK - 0.01])) if (path.bridge[i] === 2 || (path.bridge[i] === 0 && (shaded(path.xs[i]!, path.zs[i]!, 0.8) || leafy(path.xs[i]!, path.zs[i]!)))) schatten.push(i);
    return { bx, bz, netze, kacheln: kachelnOf(block, heights, away), schatten };
  }

  /** Bild einer Kachel. x, z, side wie in Kachel. */
  async paint(bx: number, bz: number, x: number, z: number, side: number, size: number): Promise<Uint16Array<ArrayBuffer>> {
    const { own, all } = await this.around(bx, bz);
    this.maler ??= new Maler(this.hoch);
    if (own.bild.paint.length === 0) {
      const yards = this.echt ? [...all.values()].flatMap(({ block: { houses } }) => houses.map(({ ring }) => ring)) : [];
      this.maler.lay(own.bild, { ...own.block, strokes: this.ausbauen(own, all) }, { tour: this.tourIn(bx, bz), yards, flur: own.flur, echt: this.echt });
    }
    return this.maler.tile(own.bild, [...all.values()].map(({ bild }) => bild), bx * BLOCK + x, bz * BLOCK + z, side, size);
  }

  /** Die Fahrlinie am Boden, soweit sie den Block berührt, in Stücken. */
  private tourIn(bx: number, bz: number): Point2[][] {
    const { xs, zs, bridge } = this.head.path;
    const parts: Point2[][] = [];
    let open: Point2[] | null = null;
    for (let i = 0; i < xs.length; i++) {
      const on = bridge[i] === 0 && xs[i]! > bx * BLOCK - 10 && xs[i]! < (bx + 1) * BLOCK + 10 && zs[i]! > bz * BLOCK - 10 && zs[i]! < (bz + 1) * BLOCK + 10;
      if (!on) open = null;
      else if (open) open.push([xs[i]!, zs[i]!]);
      else parts.push((open = [[xs[i]!, zs[i]!]]));
    }
    return parts.filter((part) => part.length > 1);
  }
}

/** Wasserspiegel an einem Ort: der des nächsten Uferpunkts. */
function spiegelAt({ waters }: Block, x: number, z: number): number {
  const own = waters.find(({ rings }) => inside(rings, x, z));
  if (!own?.levels) return own?.level ?? 0;
  const { rings, levels } = own;
  let [least, level] = [Infinity, own.level];
  rings.forEach((ring, i) => ring.forEach(([u, v], k) => {
    const far = Math.hypot(u - x, v - z);
    if (far < least) [least, level] = [far, levels[i]![k]!];
  }));
  return level;
}

/** Übernimmt Bauteile, Wasser und Striche. Dort zählt alles ab der Ecke des Blocks. */
function enter(fields: Felder<Netz>, { city, water, dashes }: Pick<ReturnType<typeof sceneOf>, 'city' | 'water' | 'dashes'>, ox: number, oz: number, away: Grund['away']): void {
  const cornersOf = (list: Float32Array, i: number, up = 0): [P3, P3, P3] => [0, 3, 6].map((k): P3 => [list[i + k]! + ox, list[i + k + 1]! + up, list[i + k + 2]! + oz]) as [P3, P3, P3];
  for (const { positions, normals, colors } of city) {
    for (let i = 0; i < positions.length; i += 9) {
      const [a, b, c] = cornersOf(positions, i);
      if (narrow(a, b, c) && away(a[0], a[2]) > FINE) continue;
      const v = (i / 3) * 4;
      fields.at(a[0], a[2]).triangle(a, b, c, [normals[v]! / 127, normals[v + 1]! / 127, normals[v + 2]! / 127], bunt(colors[v]!, colors[v + 1]!, colors[v + 2]!));
    }
  }
  for (const [list, color, kind, up] of [[water, rgb(0x49b8ee), KIND.wasser, 0], [dashes, rgb(0xfffdf4), KIND.halm, 0.015]] as const) {
    for (let i = 0; i < list.length; i += 9) {
      const corners = cornersOf(list, i, up);
      const field = fields.at(corners[0][0], corners[0][2]);
      const [a, b, c] = corners.map((corner) => field.point(corner, [0, 1, 0], color, [0, 0, kind, 0])) as [number, number, number];
      // Die Striche kommen in beiden Drehrichtungen vor.
      field.face(a, b, c);
      field.face(a, c, b);
    }
  }
}

/** Teilt den Boden eines Blocks: unter der Tour 32 m große Kacheln, fern bis 256 m. */
function kachelnOf({ bx, bz, moved: rims, tiles: list, cut = [] }: Block, heights: Int32Array, away: Grund['away']): Kachel[] {
  const [moved, tiles, holes] = [new Map(rims.map(([at, x, z]) => [at, [x - bx * BLOCK, z - bz * BLOCK] as const])), new Set(list), new Set(cut)];
  const found: Kachel[] = [];
  const split = (x: number, z: number, side: number): void => {
    const near = away(bx * BLOCK + x + side / 2, bz * BLOCK + z + side / 2);
    if (side > SIDE ? near < side * 0.72 + 14 : side === SIDE && near < SIDE * 0.72 + 5) for (const dx of [0, side / 2]) for (const dz of [0, side / 2]) split(x + dx, z + dz, side / 2);
    else {
      const netz = shape(x, z, side, near > 75);
      if (netz) found.push({ x, z, side, netz });
    }
  };
  /** Gitter mit höchstens 20 Zellen je Seite, egal wie groß die Kachel ist, dazu eine Schürze gegen Ritzen zwischen groben und feinen. */
  const shape = (x0: number, z0: number, side: number, coarse: boolean): NetzData | null => {
    // Neben der Tour Zellen von 3 m, in der Ferne genügen 6 bis 26 m.
    const step = coarse || side > SIDE ? (side / SIDE) * 2 : 1;
    const cells = side / CELL / step;
    const [c0, r0, row] = [Math.round(x0 / CELL), Math.round(z0 / CELL), cells + 1];
    const [positions, index]: [number[], number[]] = [[], []];
    for (let r = 0; r <= cells; r++) {
      for (let c = 0; c <= cells; c++) {
        const [gc, gr] = [c0 + c * step, r0 + r * step];
        const [x, z] = moved.get(gr * (BLOCK_CELLS + 1) + gc) ?? [gc * CELL, gr * CELL];
        positions.push(x, heights[(gr + 1) * HEIGHT_ROW + gc + 1]! / 100, z);
      }
    }
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        const [gc, gr] = [c0 + c * step, r0 + r * step];
        if (!tiles.has(Math.floor(gr / TILE) * BLOCK_TILES + Math.floor(gc / TILE))) continue;
        const at = r * row + c;
        // Löcher vor Tunneln (cutsIn in shape.ts)
        const face = step === 1 ? (gr * BLOCK_CELLS + gc) * 2 : -2;
        if (!holes.has(face)) index.push(at, at + row, at + 1);
        if (!holes.has(face + 1)) index.push(at + 1, at + row, at + row + 1);
      }
    }
    if (index.length === 0) return null;
    const rim: number[] = [];
    for (let i = 0; i < cells; i++) rim.push(i);
    for (let i = 0; i < cells; i++) rim.push(i * row + cells);
    for (let i = cells; i > 0; i--) rim.push(cells * row + i);
    for (let i = cells; i > 0; i--) rim.push(i * row);
    const below = rim.map((at) => positions.push(positions[at * 3]!, positions[at * 3 + 1]! - 0.35 * step, positions[at * 3 + 2]!) / 3 - 1);
    rim.forEach((a, i) => {
      const k = (i + 1) % rim.length;
      index.push(a, rim[k]!, below[i]!, rim[k]!, below[k]!, below[i]!);
    });
    return netzOf([{ name: 'position', size: 3, array: new Float32Array(positions) }], index);
  };
  for (const x of [0, BLOCK / 2]) for (const z of [0, BLOCK / 2]) split(x, z, BLOCK / 2);
  return found;
}

/** Ist das Dreieck an seiner kürzesten Höhe schmaler als THIN? */
function narrow(a: P3, b: P3, c: P3): boolean {
  const [u, v] = [[b[0] - a[0], b[1] - a[1], b[2] - a[2]], [c[0] - a[0], c[1] - a[1], c[2] - a[2]]] as [P3, P3];
  const twice = Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]);
  return twice < THIN * Math.max(Math.hypot(...u), Math.hypot(...v), Math.hypot(c[0] - b[0], c[1] - b[1], c[2] - b[2]));
}

/** Lineare Farbe aus real/city.ts (0 bis 255) als satte Bildschirmfarbe. */
function bunt(...linear: [r: number, g: number, b: number]): Rgb {
  const [r, g, b] = linear.map((value) => (value / 255) ** (1 / 2.2)) as [number, number, number];
  const grey = (r + g + b) / 3;
  const lift = (value: number): number => Math.max(0, Math.min(1, (grey + (value - grey) * 1.25) * 1.06 + 0.04));
  return [lift(r), lift(g), lift(b)];
}

import { readFileSync } from 'node:fs';
import type { CoursePoint } from '../src/ride/course';
import type { Route } from '../src/ride/route';
import type { Boden } from '../src/erfunden/gelaende';
import { ErfundeneWelt } from '../src/erfunden/welt';
import { audit, corridor, DrawnGround, ridesOf, type Fault, type Report } from '../src/real/audit';
import { cellKey } from '../src/real/geometry';
import { BLOCK, blockKey, type Block, type Head } from '../src/real/types';
import { Bauer, type ComicBlock } from '../src/scene/comic/bauer';
import type { Quality } from '../src/scene/quality';
import type { RiderBody } from '../src/scene/riderBody';
import { parseRider } from '../src/scene/riderModel';

/** Ein Stück einer erfundenen Strecke mit allem, was die App dort zeichnet. */
export class Abschnitt {
  readonly welt: ErfundeneWelt;
  readonly blocks: Block[];
  readonly ground: DrawnGround;
  /** Nur dieses Stück der Linie. */
  readonly piece: Pick<Head, 'path' | 'length' | 'loop'>;
  private readonly known = new Map<string, Block>();

  constructor(readonly route: Route, from = 0, to = route.length) {
    this.welt = new ErfundeneWelt(route);
    const { path } = this.welt.head;
    const [first, last] = [Math.floor(from / path.step), Math.min(path.xs.length - 1, Math.ceil(to / path.step))];
    const cut = <T extends { slice(a: number, b: number): T }>(list: T): T => list.slice(first, last + 1);
    const length = (last - first) * path.step;
    this.piece = { path: { step: path.step, xs: cut(path.xs), ys: cut(path.ys), zs: cut(path.zs), bridge: cut(path.bridge), along: Float64Array.of(0, length) }, length, loop: this.welt.head.loop && from === 0 && to >= route.length };
    const keys = new Set<string>();
    this.piece.path.xs.forEach((x, i) => { for (const dx of [-200, 0, 200]) for (const dz of [-200, 0, 200]) keys.add(blockKey(Math.floor((x + dx) / BLOCK), Math.floor((this.piece.path.zs[i]! + dz) / BLOCK))); });
    this.blocks = [...keys].map((key) => { const [bx, bz] = key.split('/').map(Number) as [number, number]; return this.block(bx, bz); });
    this.ground = new DrawnGround(this.blocks);
  }

  block(bx: number, bz: number): Block {
    const key = blockKey(bx, bz);
    let found = this.known.get(key);
    if (!found) this.known.set(key, (found = this.welt.block(bx, bz)));
    return found;
  }

  /** Gerechnetes Land an einem Ort. */
  land(x: number, z: number): Boden {
    return (this.welt as unknown as { land: { at(x: number, z: number): Boden } }).land.at(x, z);
  }

  audit(): Report {
    return audit(this.piece, this.blocks);
  }

  /** Höchster Wasserspiegel an einem Ort, -Infinity = keiner. */
  water(x: number, z: number): number {
    let level = -Infinity;
    for (const { waters } of this.blocks) for (const { level: own, rings: [ring] } of waters) if (x >= ring![0]![0] && x <= ring![2]![0] && z >= ring![0]![1] && z <= ring![2]![1]) level = Math.max(level, own);
    return level;
  }

  async drawn(stufe: Quality): Promise<ComicBlock[]> {
    const bauer = new Bauer(this.welt.head, stufe, async (bx, bz) => this.block(bx, bz));
    const list: ComicBlock[] = [];
    for (const { bx, bz } of this.blocks) list.push(await bauer.block(bx, bz));
    return list;
  }

  /** Was auf der ganzen Breite der Fahrbahn steht, wo Fahrer und Geist fahren können. */
  obstacles(drawn: readonly ComicBlock[]): Fault[] {
    const rides = ridesOf(this.piece);
    /** Felder von 8 m rund um die Fahrbahn: Nur Dreiecke mit einer Ecke darin werden genau geprüft. */
    const near = new Set<number>();
    for (const { x, z } of rides) for (const dx of [-8, 0, 8]) for (const dz of [-8, 0, 8]) near.add(cellKey(Math.floor((x + dx) / 8), Math.floor((z + dz) / 8)));
    const parts = drawn.flatMap(({ bx, bz, netze }) => netze.filter(({ art }) => art !== 'gras' && art !== 'tinte').map(({ netz: { attributes, index } }) => {
      const positions = attributes[0]!.array;
      const close = new Uint8Array(positions.length / 3);
      for (let i = 0; i < close.length; i++) if (near.has(cellKey(Math.floor((positions[i * 3]! + bx * BLOCK) / 8), Math.floor((positions[i * 3 + 2]! + bz * BLOCK) / 8)))) close[i] = 1;
      const kept: number[] = [];
      for (let i = 0; i < index.length; i += 3) if (close[index[i]!] || close[index[i + 1]!] || close[index[i + 2]!]) kept.push(index[i]!, index[i + 1]!, index[i + 2]!);
      return { positions, index: kept, bx, bz };
    }));
    // Alle Spuren hintereinander: So werden die Dreiecke nur einmal durchgesehen.
    const lanes = [-2.5, -1.2, 0, 1.2, 2.5].flatMap((side) => rides.map((ride): CoursePoint => ({ ...ride, x: ride.x - ride.dirZ * side, z: ride.z + ride.dirX * side })));
    return corridor(lanes, parts).map(({ meter, to, by }) => ({ meter: meter % rides.length, to: to % rides.length, by }));
  }
}

export const triangles = (drawn: readonly ComicBlock[], ...arts: string[]): number => drawn.reduce((sum, { netze }) => sum + netze.filter(({ art }) => arts.includes(art)).reduce((own, { netz }) => own + netz.index.length / 3, 0), 0);

export const NOTHING_WRONG = { stufen: [], knicke: [], wellen: [], ecken: [], wasserFahrbahn: [], wasserBoden: [], haus: [], mauer: [], bruecke: [], moebel: [] };

/** Der geladene Fahrer, wie ihn die App zeigt. */
export async function loadBody(): Promise<{ rider: RiderBody; ghost: RiderBody }> {
  const load = (name: string): ArrayBuffer => {
    const file = readFileSync(new URL(`../assets/fahrer/${name}.glb`, import.meta.url));
    return file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) as ArrayBuffer;
  };
  return parseRider(load('fahrer'), load('rad'));
}

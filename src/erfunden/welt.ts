import { area, Bins, boxOf, cellKey, clipRings, hash, inside, Raster, round, touches, type Box } from '../real/geometry';
import { HEIGHT_ROW, heightIn } from '../real/shape';
import { BLOCK, BLOCK_CELLS, BLOCK_TILES, CELL, REACH, SIDE, type Bau, type Block, type Furniture, type House, type Kopf, type Point2, type Point3, type TreeKind } from '../real/types';
import type { CoursePoint } from '../ride/course';
import { Track, type Route } from '../ride/route';
import { ausstattungOf, kindAt, type Ausstattung } from './ausstattung';
import { BEWUCHS, WALD, type Bewuchs } from './bewuchs';
import { BRIDGE_AT, FjellGelaende } from './fjell';
import { beside, ROAD_HALF, StreckenGelaende, type Boden } from './gelaende';
import { armLine, cornersOf, firstFrom, footingOf, reach } from './orte';

/*
 * Erfundene Landschaft als Blöcke, genau in der Form, in der auch die echten Strecken liegen: Derselbe Bauer zeichnet beide.
 * Fahrbahn, Physik und Anzeigen kommen aus der Strecke der App, hier entsteht nur, was daneben zu sehen ist.
 */

/** Abstand der Punkte auf der Linie, m. */
const STEP = 2;
/** So weit reicht die gerechnete Linie eines Rundkurses mindestens, m. Danach beginnt sie wieder am Start (RealRoad). */
const ENDLESS = 160_000;
/** Halbe Länge einer Brücke, m. */
const SPAN = 12;
/** Zellen je Seite eines groben Felds: Weit neben der Straße genügen dessen Ecken. */
const GROUP = 4;
/** Ab diesem Abstand zur Straße ist das Land grob gerechnet, m. Näher liegen Seen und Bäche. */
const COARSE = { fjell: 340, strecke: 200 } as const;
/** Bäume bis hierhin, m. */
const TREES = 330;
/** Abstand der Bäume im Wald, m. */
const TREE_CELL = 6;
/** Wald nah an der Straße, dahinter, weit weg: Anteil der Bäume und ihre Größe. */
const THIN = [0.72, 0.4, 0.25] as const;
const GROWN = [1.1, 1.3, 1.5] as const;
/** Felder: Länge entlang der Straße und Abstände der beiden Reihen, m. */
const FIELD = 115;
const FIELD_ROWS = [[14, 66], [71, 150]] as const;
/** Bis hier wächst Gras zum Streuen (Beiwerk), m. */
const GRASS = 23;
/** Stück eines Zauns, m. */
const PIECE = 12;
/** Mitte der Randlinie, m. Außen bleibt ein Stück Asphalt: Dort franst die gemalte Kante auf Hoch aus. */
const EDGE = ROAD_HALF - 0.32;

type Land = FjellGelaende | StreckenGelaende;
/** Streckenmeter über alle Runden: von, bis. */
type Range = readonly [from: number, to: number];

const mod = (value: number, by: number): number => ((value % by) + by) % by;

/** Ein und aus im Wechsel, wie Block.green. */
function runs(cells: Uint8Array): number[] {
  const list: number[] = [];
  let [value, since] = [0, 0];
  for (let at = 0; at < cells.length; at++) {
    if (cells[at] === value) continue;
    list.push(at - since);
    [value, since] = [cells[at]!, at];
  }
  list.push(cells.length - since);
  return list;
}

export class ErfundeneWelt {
  readonly head: Kopf;
  private readonly land: Land;
  private readonly dinge: Ausstattung;
  private readonly fjell: boolean;
  private readonly grazing: Ausstattung['dinge'];
  private readonly bridges: readonly number[];
  /** Punkte der Linie, alle 16 m. */
  private readonly line = new Bins<number>(256);
  /** Ecken der groben Felder, je Block neu. */
  private corners = new Map<number, Boden>();

  constructor(private readonly course: Route) {
    this.fjell = !(course instanceof Track);
    this.land = course instanceof Track ? new StreckenGelaende(course) : new FjellGelaende(course as ConstructorParameters<typeof FjellGelaende>[0]);
    this.dinge = ausstattungOf(course);
    this.grazing = this.dinge.dinge.filter(({ art }) => art === 'schaf' || art === 'kuh');
    this.bridges = this.land instanceof StreckenGelaende ? this.land.waters.streams.map(({ at }) => at) : [BRIDGE_AT];
    // Die Fjellrunde schließt sich wirklich. Jede andere Runde läuft in dieser Landschaft immer weiter.
    const laps = this.fjell || !course.loop ? 1 : Math.max(2, Math.ceil(ENDLESS / course.length));
    const length = course.length * laps;
    const count = Math.round(length / STEP);
    const step = length / count;
    const path = { step, xs: new Float64Array(count + 1), ys: new Float64Array(count + 1), zs: new Float64Array(count + 1), bridge: new Uint8Array(count + 1), along: Float64Array.of(0, length) };
    for (let i = 0; i <= count; i++) {
      const { x, z, height } = course.at(i * step);
      [path.xs[i], path.ys[i], path.zs[i]] = [x, height, z];
      path.bridge[i] = this.onBridge(i * step, SPAN) ? 1 : 0;
    }
    const near = new Map<number, [number, number]>();
    for (let i = 0; i <= count; i += 8) {
      const [x, z] = [path.xs[i]!, path.zs[i]!];
      this.line.put([x, z, x, z], i);
      for (let bx = Math.floor((x - REACH) / BLOCK); bx <= (x + REACH) / BLOCK; bx++) for (let bz = Math.floor((z - REACH) / BLOCK); bz <= (z + REACH) / BLOCK; bz++) near.set(cellKey(bx, bz), [bx, bz]);
    }
    this.head = { path, length, loop: this.fjell, blocks: [...near.values()], half: ROAD_HALF };
  }

  private onBridge(along: number, by: number): boolean {
    const at = this.course.loop ? mod(along, this.course.length) : along;
    return this.bridges.some((bridge) => Math.abs(bridge - at) < by);
  }

  /** Stücke der Strecke, die näher als by am Rechteck liegen. */
  private ranges(box: Box, by: number): Range[] {
    const { path: { xs, zs, step } } = this.head;
    const grown: Box = [box[0] - by, box[1] - by, box[2] + by, box[3] + by];
    const hits = [...this.line.within(grown)].filter((i) => xs[i]! >= grown[0] && xs[i]! <= grown[2] && zs[i]! >= grown[1] && zs[i]! <= grown[3]).sort((a, b) => a - b);
    const list: [number, number][] = [];
    for (const i of hits) {
      const last = list.at(-1);
      if (last && i - last[1] <= 16) last[1] = i;
      else list.push([i, i]);
    }
    return list.map(([from, to]) => [(from - 8) * step, (to + 8) * step]);
  }

  /** Alles aus einer Liste einer Runde, das in diese Stücke fällt, mit Streckenmetern über alle Runden. */
  private *placed<T extends { along: number }>(list: readonly T[], ranges: readonly Range[]): Generator<{ item: T; along: number }> {
    const { length, loop } = this.course;
    const seen = new Set<string>();
    for (const [from, to] of ranges) {
      for (let lap = loop ? Math.floor(from / length) : 0; lap * length <= to && (loop || lap === 0); lap++) {
        for (let i = firstFrom(list, from - lap * length); i < list.length && list[i]!.along + lap * length <= to; i++) {
          // Die Fjellrunde kommt am Start wieder an sich selbst vorbei.
          const key = `${this.fjell ? 0 : lap} ${i}`;
          if (seen.has(key)) continue;
          seen.add(key);
          yield { item: list[i]!, along: list[i]!.along + lap * length };
        }
      }
    }
  }

  private plantsAt({ along, side }: Pick<Boden, 'along' | 'side'>): Bewuchs {
    return BEWUCHS[kindAt(side < 0 ? this.dinge.left : this.dinge.right, this.course.wrap(along))];
  }

  private corner(column: number, row: number): Boden {
    const key = cellKey(column, row);
    let found = this.corners.get(key);
    if (!found) this.corners.set(key, (found = this.land.at(column * GROUP * CELL, row * GROUP * CELL)));
    return found;
  }

  /** Höhen in cm mit Rand. Der Wert eines Eckpunkts hängt nur von seinem Ort ab: An Blockgrenzen passt alles zusammen. */
  private ground(bx: number, bz: number): { heights: Int32Array; wet: Float64Array } {
    const far = this.fjell ? COARSE.fjell : COARSE.strecke;
    const heights = new Int32Array(HEIGHT_ROW ** 2);
    /** Wasserspiegel je Eckpunkt, NaN = trocken. */
    const wet = new Float64Array(HEIGHT_ROW ** 2).fill(NaN);
    for (let r = 0; r < HEIGHT_ROW; r++) {
      for (let c = 0; c < HEIGHT_ROW; c++) {
        const [column, row] = [bx * BLOCK_CELLS + c - 1, bz * BLOCK_CELLS + r - 1];
        const [gc, gr] = [Math.floor(column / GROUP), Math.floor(row / GROUP)];
        const [a, b] = [column / GROUP - gc, row / GROUP - gr];
        const own = this.corner(gc, gr);
        const at = r * HEIGHT_ROW + c;
        if (a === 0 && b === 0) {
          heights[at] = Math.round(own.height * 100);
          if (own.wet > 0) wet[at] = own.level;
        } else if (own.road > far) {
          const [p, q, s] = [this.corner(gc + 1, gr), this.corner(gc, gr + 1), this.corner(gc + 1, gr + 1)];
          heights[at] = Math.round(((own.height * (1 - a) + p.height * a) * (1 - b) + (q.height * (1 - a) + s.height * a) * b) * 100);
        } else {
          const spot = this.land.at(column * CELL, row * CELL);
          heights[at] = Math.round(spot.height * 100);
          if (spot.wet > 0) wet[at] = spot.level;
        }
      }
    }
    return { heights, wet };
  }

  block(bx: number, bz: number): Block {
    this.corners = new Map();
    const { course, land, head: { path } } = this;
    const box: Box = [bx * BLOCK, bz * BLOCK, (bx + 1) * BLOCK, (bz + 1) * BLOCK];
    const mine = (x: number, z: number): boolean => x >= box[0] && x < box[2] && z >= box[1] && z < box[3];
    const { heights, wet } = this.ground(bx, bz);
    const heightAt = (x: number, z: number): number => (mine(x, z) ? heightIn(heights, bx, bz, x, z) : land.at(x, z).height);
    const around = [...this.line.within([box[0] - REACH - 100, box[1] - REACH - 100, box[2] + REACH + 100, box[3] + REACH + 100])].map((i): Point2 => [path.xs[i]!, path.zs[i]!]);
    const tiles: number[] = [];
    for (let at = 0; at < BLOCK_TILES ** 2; at++) {
      const [x, z] = [box[0] + ((at % BLOCK_TILES) + 0.5) * SIDE, box[1] + (Math.floor(at / BLOCK_TILES) + 0.5) * SIDE];
      if (around.some(([u, v]) => Math.hypot(u - x, v - z) < REACH + 30)) tiles.push(at);
    }
    const near = this.ranges(box, 40);
    const wide = this.ranges(box, 400);
    /** Hier steht oder liegt schon etwas, 1 m genau. Die Straße gehört nicht dazu, von ihr zählt der genaue Abstand. */
    const taken = new Raster(box[0] + 0.5, box[1] + 0.5, 1, BLOCK, BLOCK);
    const disc = (x: number, z: number, by: number): void => taken.stroke([[x, z], [x, z]], by, 1);

    const waters = watersOf(wet, bx, bz);
    for (const { rings } of waters) taken.fill(rings, 1);
    /** Fahrlinie samt Auslauf vor dem Start und hinter dem Ziel, alle 4 m und an festen Stellen: Die Stücke der Blöcke passen aneinander. */
    const lines = near.map(([from, to]) => {
      const list: { along: number; point: CoursePoint }[] = [];
      for (let i = Math.floor(from / 4) - 3; i <= Math.ceil(to / 4) + 3; i++) list.push({ along: i * 4, point: course.at(i * 4) });
      return list;
    });
    const roads = lines.map((list) => list.map(({ point: { x, z } }): Point2 => [round(x), round(z)]));

    const { strokes, areas } = this.paint(bx, bz, box, lines, wide, taken);

    const houses: House[] = [];
    for (const { item, along } of this.placed(this.dinge.homes, wide)) {
      const { side, width, depth, turn, style, levels, high, type, pick } = item;
      const corners = cornersOf(footingOf(course.at(along), { side, turn, width, depth }));
      const ring = corners.map(({ x, z }): Point2 => [round(x), round(z)]);
      if (area(ring) < 0) ring.reverse();
      if (!touches(boxOf(ring), box, 4)) continue;
      const spots = corners.map(({ x, z }) => land.at(x, z));
      const [low, top] = [Math.min(...spots.map(({ height }) => height)), Math.max(...spots.map(({ height }) => height))];
      // Nicht im Wasser, nicht am Steilhang, nicht zu nah an einem anderen Stück der Straße
      if (spots.some((spot) => spot.wet > 0 || spot.road < 6) || top - low > 5) continue;
      taken.fill([ring], 1);
      const [ax, az] = ring[0]!;
      for (const [x, z] of ring) disc(x, z, 2.5);
      taken.stroke([...ring, [ax, az]], 2.5, 1);
      if (!mine(ax, az)) continue;
      const floor = round(top + 0.15);
      houses.push({ ring, holes: [], style, roof: 'walm', levels, foot: round(low - 0.5), lift: 0, top: round(floor + levels * high), floor, box: null, pick, type, near: Math.min(300, Math.abs(side)) });
    }

    const bauten: Bau[] = [];
    const furniture: Furniture[] = [];
    for (const { item: { art, side, turn, clear, size, text }, along } of this.placed(this.dinge.dinge, wide)) {
      const point = course.at(along);
      const { x, z } = beside(point, side);
      if (clear > 0) disc(x, z, clear + 1);
      if (!mine(x, z)) continue;
      const spot = land.at(x, z);
      // Ein Ding neben der Straße kann in einer Kehre auf einem anderen Stück der Straße landen.
      if (art !== 'steg' && side !== 0 && (spot.wet > 0 || spot.road < Math.min(Math.abs(side), 5) - 0.6)) continue;
      if (art !== 'steg' && side !== 0 && houses.some(({ ring }) => inside([ring], x, z))) continue;
      const heading = Math.atan2(point.dirX, point.dirZ);
      const y = side === 0 ? point.height : art === 'steg' ? spot.level : heightAt(x, z);
      if (art === 'steg') {
        if (spot.wet > 0 && land instanceof FjellGelaende) bauten.push({ art, x, y, z, turn: Math.atan2(land.lake.x - x, land.lake.z - z) });
      } else if (art === 'ballon') bauten.push({ art, x, y: y + turn, z, turn: 0, size });
      // turn zählt im Uhrzeigersinn von oben, der Winkel atan2(x, z) dagegen.
      else bauten.push({ art, x, y, z, turn: art === 'windrad' ? turn : heading - turn, ...(size !== undefined && { size }), ...(text && { text }) });
    }
    for (const { item: { side }, along } of this.placed(this.dinge.lampen, near)) {
      const point = course.at(along);
      const { x, z } = beside(point, side);
      if (!mine(x, z) || this.onBridge(along, SPAN + 6) || taken.at(...beyond(point, side, 1.6))) continue;
      furniture.push({ kind: 'laterne', x, y: heightAt(x, z), z, turn: Math.atan2(point.x - x, point.z - z), high: 4.4 });
      disc(x, z, 1);
    }
    for (const line of this.fences(near, mine, taken)) bauten.push({ art: 'zaun', x: line.at[0], y: heightAt(...line.at), z: line.at[1], turn: 0, size: line.white ? 1 : 0, line: line.points.map(([x, z]): Point3 => [x, heightAt(x, z), z]) });

    const trees = this.trees(box, mine, taken, near);
    const dashes: Block['dashes'] = [];
    for (const [from, to] of near) {
      for (let along = Math.ceil(from / 9) * 9; along < to; along += 9) {
        const [a, b] = [course.at(along), course.at(along + 3)];
        if (mine(a.x, a.z)) dashes.push([round(a.x), round(a.height), round(a.z), round(b.x), round(b.height), round(b.z)]);
      }
    }
    // Randlinien: gezeichnet statt gemalt, damit sie auch dicht vor der Kamera scharf sind
    for (const list of lines) {
      for (let i = 1; i < list.length; i++) {
        const [a, b] = [list[i - 1]!, list[i]!];
        if (!mine(a.point.x, a.point.z)) continue;
        for (const face of [-1, 1]) {
          const [p, q] = [beside(a.point, face * EDGE), beside(b.point, face * EDGE)];
          dashes.push([round(p.x), round(a.point.height), round(p.z), round(q.x), round(b.point.height), round(q.z), 0.16]);
        }
      }
    }
    const decks: Block['decks'] = [];
    for (const bridge of this.placed(this.bridges.map((along) => ({ along })), near)) {
      const line: Point3[] = [];
      for (let off = -SPAN - 1; off <= SPAN + 1; off += 2) {
        const { x, z, height } = course.at(bridge.along + off);
        line.push([round(x), round(height), round(z)]);
      }
      decks.push({ kind: 'secondary', way: 'landstrasse', width: ROAD_HALF * 2 + 1.4, line });
    }

    return {
      bx, bz, tiles, moved: [], waters, houses, areas, strokes, trees, barriers: [], decks, fills: [], dashes, furniture, bauten,
      heights: Array.from(heights, (value, at) => value - (heights[at - 1] ?? 0)),
      green: runs(this.green(box, roads, taken, areas)),
    };
  }

  /** Felder, Waldboden, Straße und Abzweige. */
  private paint(bx: number, bz: number, box: Box, lines: readonly { along: number; point: CoursePoint }[][], wide: readonly Range[], taken: Raster): Pick<Block, 'strokes' | 'areas'> {
    const { course, land, dinge } = this;
    const grown: Box = [box[0] - 4, box[1] - 4, box[2] + 4, box[3] + 4];
    const areas: Block['areas'] = [{ kind: 'wiese', rings: [[[grown[0], grown[1]], [grown[2], grown[1]], [grown[2], grown[3]], [grown[0], grown[3]]]] }];
    const area = (kind: string, ring: Point2[]): void => {
      const rings = clipRings([ring], grown);
      if (rings) areas.push({ kind, rings });
    };
    const groundOf = (plants: Bewuchs): string | null => plants.ground ?? (plants.trees >= WALD ? 'wald' : null);
    const { length, loop } = course;
    // Weit draußen genügen die groben Felder, in Zeilen zusammengefasst.
    const [count, size] = [BLOCK_CELLS / GROUP, GROUP * CELL];
    for (let r = 0; r < count; r++) {
      let [kind, since]: [string | null, number] = [null, 0];
      for (let c = 0; c <= count; c++) {
        const spot = c < count ? this.corner(bx * count + c, bz * count + r) : null;
        const next = spot && (spot.road > 40 || (!loop && (spot.along < -100 || spot.along > length + 100))) ? groundOf(this.plantsAt(spot)) : null;
        if (next === kind) continue;
        if (kind) area(kind, [[box[0] + since * size, box[1] + r * size], [box[0] + c * size, box[1] + r * size], [box[0] + c * size, box[1] + (r + 1) * size], [box[0] + since * size, box[1] + (r + 1) * size]]);
        [kind, since] = [next, c];
      }
    }
    const pieces = Math.max(1, Math.round(length / FIELD));
    const long = length / pieces;
    const strip = (from: number, to: number, face: number, inner: number, outer: number): Point2[] => {
      const at = (along: number, side: number): Point2 => { const { x, z } = beside(course.at(along), face * side); return [round(x), round(z)]; };
      const steps = outer > 70 ? 1 : 6;
      const points = Array.from({ length: steps + 1 }, (_, i) => from + ((to - from) * i) / steps);
      return [...points.map((along) => at(along, inner)), ...points.reverse().map((along) => at(along, outer))];
    };
    const fields: [string, Point2[]][] = [];
    /** Häuser und Tiere stehen auf der Wiese, nicht im Korn. */
    const standing = [...this.placed(dinge.homes, wide), ...this.placed(this.grazing, wide)].map(({ item, along }): Point2 => { const { x, z } = beside(course.at(along), item.side); return [x, z]; });
    for (const [from, to] of wide) {
      for (let i = Math.floor(from / long); i * long < to; i++) {
        // Vor dem Start und hinter dem Ziel läuft das Land weiter, aber ohne Felder.
        const beyond = !loop && (i < 0 || i >= pieces);
        const own = beyond ? (i < 0 ? 0 : pieces - 1) : mod(i, pieces);
        for (const face of [-1, 1]) {
          const middle = { along: (own + 0.5) * long, side: face };
          const plants = this.plantsAt(middle);
          const under = groundOf(plants);
          if (under) area(under, strip(i * long, (i + 1) * long, face, plants.ground ? 1 : 7.5, 62));
          for (const [row, [inner, outer]] of plants.crops && !beyond ? FIELD_ROWS.entries() : []) {
            const crop = plants.crops![mod(own * 2 + row * 3 + (face > 0 ? 1 : 0), plants.crops!.length)];
            const lot = strip(i * long + 3, (i + 1) * long - 3, face, inner, outer);
            // Kein Acker im See und keiner quer über ein anderes Stück der Straße
            if (crop && lot.every(([x, z]) => { const spot = land.at(x, z); return spot.wet === 0 && spot.road > 10; }) && !standing.some(([x, z]) => inside([lot], x, z))) fields.push([crop, lot]);
          }
          if (plants.snow) for (let k = 0; k < 5; k++) {
            const [along, side, size] = [(i + hash(own, k * 7 + face)) * long, face * (9 + hash(k, own * 3 + face) * 90), 3 + hash(own * 5, k + face * 2) * 9];
            const { x, z } = beside(course.at(along), side);
            if (land.at(x, z).road > size + 5) area('schnee', Array.from({ length: 14 }, (_, n): Point2 => { const r = size * (0.75 + 0.35 * hash(n + own, k)); return [round(x + Math.cos(n * 0.4488) * r * 1.4), round(z + Math.sin(n * 0.4488) * r)]; }));
          }
        }
      }
    }
    for (const [crop, ring] of fields) area(crop, ring);

    const strokes: Block['strokes'] = [];
    const stroke = (kind: string, width: number, line: Point2[]): void => {
      if (line.length > 1 && touches(boxOf(line), box, width / 2 + 2)) strokes.push({ kind, width, line, walk: false });
    };
    for (const { item, along } of this.placed(dinge.arms, wide)) {
      if (!(land instanceof StreckenGelaende) || reach(course as Track, land, item) === 0) continue;
      const { x, z, dirX, dirZ, start } = armLine(course.at(along), item);
      const line = [0, 0.5, 1].map((part): Point2 => [round(x + dirX * (start * 0.4 + item.length * part)), round(z + dirZ * (start * 0.4 + item.length * part))]);
      stroke(item.half > 2.2 ? 'asphalt' : 'kiesweg', item.half * 2, line);
      taken.stroke(line, item.half + 1.2, 1);
    }
    for (const list of lines) {
      let open: Point2[] = [];
      const close = (): void => { stroke('landstrasse', ROAD_HALF * 2, open); open = []; };
      for (const { along, point: { x, z } } of list) {
        if (this.onBridge(along, SPAN - 2)) close();
        else open.push([round(x), round(z)]);
      }
      close();
    }
    return { areas, strokes };
  }

  /** Zäune in Stücken; ein Stück gehört dem Block, in dem es beginnt. */
  private *fences(near: readonly Range[], mine: (x: number, z: number) => boolean, taken: Raster): Generator<{ at: Point2; points: Point2[]; white: boolean }> {
    const { course, land } = this;
    const pieces = this.dinge.zaeune.flatMap(({ along, to, side, white }) => {
      const count = Math.max(0, Math.floor((to - along) / PIECE));
      return Array.from({ length: count }, (_, i) => ({ along: along + i * PIECE, side, white }));
    }).sort((a, b) => a.along - b.along);
    for (const { item: { side, white }, along } of this.placed(pieces, near)) {
      const points = [0, 1, 2, 3, 4, 5].map((i): Point2 => { const { x, z } = beside(course.at(along + (i / 5) * PIECE), side); return [x, z]; });
      const [x, z] = points[0]!;
      if (!mine(x, z)) continue;
      if (points.some(([u, v]) => { const spot = land.at(u, v); return taken.at(u, v) || spot.wet > 0 || spot.road < Math.abs(side) - 0.8; }) || this.onBridge(along + PIECE / 2, SPAN + 12)) continue;
      yield { at: [x, z], points, white };
    }
  }

  private trees(box: Box, mine: (x: number, z: number) => boolean, taken: Raster, near: readonly Range[]): Block['trees'] {
    const { course, land } = this;
    const trees: Block['trees'] = [];
    const plant = (x: number, z: number, kind: TreeKind, size: number): void => void trees.push([round(x, 10), round(z, 10), kind, round(size)]);
    // Allee: gleiche Abstände auf beiden Seiten
    for (const [from, to] of near) {
      for (let along = Math.ceil(from / 13) * 13; along < to; along += 13) {
        const at = course.wrap(along);
        for (const face of [-1, 1]) {
          if (kindAt(face < 0 ? this.dinge.left : this.dinge.right, at) !== 'allee' || along < 75) continue;
          const { x, z } = beside(course.at(along), face * 6.6);
          if (mine(x, z) && !taken.at(x, z) && land.at(x, z).wet === 0) plant(x, z, 'birch', 1.25 + hash(x, z) * 0.25);
        }
      }
    }
    for (let r = Math.ceil(box[1] / TREE_CELL); r * TREE_CELL < box[3]; r++) {
      for (let c = Math.ceil(box[0] / TREE_CELL); c * TREE_CELL < box[2]; c++) {
        const [x, z] = [c * TREE_CELL + (hash(c * 6, r * 6) - 0.5) * 5, r * TREE_CELL + (hash(r * 6, c * 6) - 0.5) * 5];
        if (!mine(x, z)) continue;
        const rough = this.corner(Math.round(x / (GROUP * CELL)), Math.round(z / (GROUP * CELL)));
        if (rough.road > TREES) continue;
        const chance = hash(c * 18 + 1, r * 42);
        const guess = this.plantsAt(rough);
        // Nah an der Straße und an Übergängen zählt der genaue Ort.
        const spot = rough.road < 45 || rough.wet > 0 ? land.at(x, z) : rough;
        const plants = spot === rough ? guess : this.plantsAt(spot);
        // Hinter den ersten Reihen verdecken sich die Bäume: Dort stehen weniger, dafür größere.
        const depth = plants.trees < WALD ? 0 : spot.road < 38 ? 0 : spot.road < 130 ? 1 : 2;
        if (chance > plants.trees * THIN[depth]! || spot.wet > 0 || taken.at(x, z)) continue;
        // Auf Feldern steht nichts, nur an ihrem Rand.
        if (plants.crops && spot.road > 12 && spot.road < 155 && hash(r, c * 3) < 0.72) continue;
        const kind = choose(plants.species, hash(c * 30, r * 18 + 2));
        if (spot.road < (kind === 'bush' ? 6.2 : 8)) continue;
        plant(x, z, kind, GROWN[depth]! * ((plants.bare ? 0.55 : 0.95) + hash(r * 6, c * 54) * 0.55));
      }
    }
    return trees;
  }

  /** Wo Beiwerk Gras und Blumen streuen darf. */
  private green(box: Box, roads: readonly Point2[][], taken: Raster, areas: Block['areas']): Uint8Array {
    const grass = new Raster(box[0] + 0.5, box[1] + 0.5, 1, BLOCK, BLOCK);
    for (const line of roads) grass.stroke(line, GRASS, 1);
    for (const { kind, rings } of areas) if (!['wiese', 'wald', 'heide', 'geroell'].includes(kind)) grass.fill(rings, 0);
    // Zwischen Steinen wächst weniger.
    for (const { kind, rings } of areas) if (kind === 'geroell') {
      const bare = new Raster(box[0] + 0.5, box[1] + 0.5, 1, BLOCK, BLOCK);
      bare.fill(rings, 1);
      for (let at = 0; at < bare.cells.length; at++) if (bare.cells[at] && hash(at % BLOCK >> 1, at / BLOCK >> 1) < 0.7) grass.cells[at] = 0;
    }
    for (let at = 0; at < grass.cells.length; at++) if (taken.cells[at]) grass.cells[at] = 0;
    for (const line of roads) grass.stroke(line, ROAD_HALF + 0.5, 0);
    return grass.cells;
  }
}

/** Ort, der by weiter von der Straße weg liegt als side. */
function beyond(point: CoursePoint, side: number, by: number): [number, number] {
  const { x, z } = beside(point, side + Math.sign(side) * by);
  return [x, z];
}

function choose(species: Bewuchs['species'], pick: number): TreeKind {
  const list = Object.entries(species) as [TreeKind, number][];
  let left = pick * list.reduce((sum, [, weight]) => sum + weight, 0);
  for (const [kind, weight] of list) if ((left -= weight) <= 0) return kind;
  return list[0]![0];
}

/** Wasserflächen als Rechtecke über allen nassen Zellen. Am Rand steigt der Boden über den Spiegel und schneidet die Uferlinie. */
function watersOf(wet: Float64Array, bx: number, bz: number): Block['waters'] {
  /** Etwas Überstand gegen Ritzen zwischen Nachbarn, m. */
  const LAP = 0.04;
  const open = new Map<string, { c0: number; c1: number; r0: number; r1: number; level: number }>();
  const done: { c0: number; c1: number; r0: number; r1: number; level: number }[] = [];
  for (let r = 0; r < BLOCK_CELLS; r++) {
    const row = new Set<string>();
    for (let c = 0; c < BLOCK_CELLS; ) {
      const level = levelIn(wet, c, r);
      const c0 = c;
      while (c < BLOCK_CELLS && Object.is(levelIn(wet, c, r), level)) c++;
      if (Number.isNaN(level)) continue;
      const key = `${c0} ${c} ${level}`;
      row.add(key);
      const known = open.get(key);
      if (known) known.r1 = r + 1;
      else open.set(key, { c0, c1: c, r0: r, r1: r + 1, level });
    }
    for (const [key, rect] of open) if (!row.has(key)) {
      done.push(rect);
      open.delete(key);
    }
  }
  return [...done, ...open.values()].map(({ c0, c1, r0, r1, level }) => {
    const [x0, z0, x1, z1] = [bx * BLOCK + c0 * CELL - LAP, bz * BLOCK + r0 * CELL - LAP, bx * BLOCK + c1 * CELL + LAP, bz * BLOCK + r1 * CELL + LAP];
    return { level: round(level), rings: [[[x0, z0], [x1, z0], [x1, z1], [x0, z1]]] };
  });
}

/** Spiegel in einer Zelle, NaN = ganz trocken. */
function levelIn(wet: Float64Array, c: number, r: number): number {
  const at = (r + 1) * HEIGHT_ROW + c + 1;
  let level = NaN;
  for (const i of [at, at + 1, at + HEIGHT_ROW, at + HEIGHT_ROW + 1]) if (!(wet[i]! <= level) && !Number.isNaN(wet[i]!)) level = wet[i]!;
  return level;
}

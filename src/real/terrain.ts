import { DerivedField, NODES, STEP, type Field } from './elevation';
import { area, Bins, boxOf, clamp, cellKey, clipRings, inside, Raster, ringOf, round, smooth, touches, type Box } from './geometry';
import type { PathIndex } from './path';
import { ACROSS, BLOCK, SQUARE, type Bore, type Point2, type Thing } from './types';
import { joined, Level, type Gauge, type Water } from './water';

interface Anchor {
  x: number;
  z: number;
  /** Übliche Höhe der Tour an dieser Stelle. */
  y: number;
}

/** Knoten rings um einen Block, die beim Glätten mitzählen: Öffnung 2 * 10 und Weichzeichner 28. */
const PAD = 48;

/** So viel Gelände muss über der Fahrbahn liegen, damit ein Tunnel stehen bleibt, und so lang muss er sein, m. */
const COVER = 6;
const SHORTEST = 16;
/** Je Quadrat dieser Größe gibt es eine Messstelle für den Wasserspiegel, m. */
const GAUGED = 256;

/** Kleinster, dann größter Wert der Umgebung: nimmt Häuser und Baumkronen heraus, die in den Höhendaten stecken. */
function opened(source: Float32Array, size: number, reach: number): Float32Array {
  /** step = Schritt entlang der Linie, line = Schritt zur nächsten Linie. */
  const pass = (from: Float32Array, least: boolean, step: number, line: number): Float32Array => {
    const to = new Float32Array(from.length);
    for (let row = 0; row < size; row++) {
      for (let place = 0; place < size; place++) {
        const at = row * line + place * step;
        const last = row * line + Math.min(size - 1, place + reach) * step;
        let value = from[at]!;
        for (let other = row * line + Math.max(0, place - reach) * step; other <= last; other += step) if (least ? from[other]! < value : from[other]! > value) value = from[other]!;
        to[at] = value;
      }
    }
    return to;
  };
  return pass(pass(pass(pass(source, true, 1, size), true, size, 1), false, 1, size), false, size, 1);
}

const inner = (window: Float32Array, pad: number): Float32Array => {
  const size = NODES + pad * 2;
  return Float32Array.from({ length: NODES * NODES }, (_, at) => window[(Math.floor(at / NODES) + pad) * size + (at % NODES) + pad]!);
};

/** Weichgezeichnet; Stellen ohne Gewicht (Wasser) zählen nicht mit. Gerechnet wird nur der Block selbst, ohne den Rand pad. */
function blurred(source: Float32Array, pad: number, sigma: number, weights: Float32Array | null): Float32Array {
  const size = NODES + pad * 2;
  const reach = Math.min(pad, Math.ceil(sigma * 2.5));
  const kernel = Float64Array.from({ length: reach * 2 + 1 }, (_, i) => Math.exp(-(((i - reach) / sigma) ** 2) / 2));
  const both = (values: Float32Array): Float64Array => {
    const rows = new Float64Array(NODES * size);
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < NODES; c++) {
        const from = r * size + c + pad - reach;
        let sum = 0;
        for (let i = 0; i < kernel.length; i++) sum += kernel[i]! * values[from + i]!;
        rows[r * NODES + c] = sum;
      }
    }
    const result = new Float64Array(NODES * NODES);
    for (let r = 0; r < NODES; r++) {
      for (let c = 0; c < NODES; c++) {
        let sum = 0;
        for (let i = 0; i < kernel.length; i++) sum += kernel[i]! * rows[(r + pad - reach + i) * NODES + c]!;
        result[r * NODES + c] = sum;
      }
    }
    return result;
  };
  if (!weights) {
    const total = kernel.reduce((sum, weight) => sum + weight, 0) ** 2;
    return Float32Array.from(both(source), (value) => value / total);
  }
  const [top, bottom] = [both(source.map((value, i) => value * weights[i]!)), both(weights)];
  return Float32Array.from(top, (value, i) => value / Math.max(bottom[i]!, 1e-9));
}

/**
 * Ruhiges Gelände der ganzen Tour. Die Höhendaten zeigen nur, ob die Gegend steigt oder fällt; die Höhe selbst gibt
 * die Tour vor. Alles hängt nur vom Ort ab, nie vom Block, in dem gerechnet wird: So passen Nachbarn genau aneinander.
 */
export class Terrain {
  waters: Water[] = [];
  readonly bores: Bore[] = [];
  /** Je Punkt der Tour: 1 = im Tunnel, unter Gelände. */
  readonly covered: Uint8Array;
  /** Je Punkt der Tour: So breit darf sie das Gelände neben sich einebnen, 1 = wie überall, 0 = am Portal. */
  private readonly open: Float32Array;
  /** Beruhigte Höhen und tiefste erlaubte Höhe am Wasser. Beide entstehen zusammen (form). */
  private readonly calm = new DerivedField((bx, bz) => this.form(bx, bz)?.calm);
  private readonly floor = new DerivedField((bx, bz) => this.form(bx, bz)?.floor);
  private readonly offsets = new DerivedField((bx, bz) => this.offsetsOf(bx, bz));
  /** Versatz an den Stützpunkten der Tour gegen calm. */
  private readonly known = new Map<Anchor, number>();
  private readonly waterBins = new Bins<Water>(BLOCK);
  private readonly present: ReadonlySet<number>;
  private readonly anchors: Anchor[] = [];
  private readonly anchorBins = new Bins<Anchor>(800);

  constructor(private readonly raw: Field, readonly path: PathIndex, private readonly blocks: readonly (readonly [bx: number, bz: number])[]) {
    this.present = new Set(blocks.map(([bx, bz]) => cellKey(bx, bz)));
    // Brückenrampen und Senken zählen nicht (gleitender Median über 300 m), sonst würden daraus Hügel in der ganzen Umgebung.
    const { points } = path;
    this.covered = new Uint8Array(points.length);
    this.open = new Float32Array(points.length).fill(1);
    const reach = Math.round(150 / 2);
    for (let i = 0; i < points.length; i += 10) {
      const { x, z, bridge, tunnel } = points[i]!;
      if (bridge || tunnel) continue;
      const part = points.slice(Math.max(0, i - reach), i + reach + 1).map(({ y }) => y).sort((a, b) => a - b);
      this.anchors.push({ x, z, y: part[part.length >> 1]! });
    }
    if (this.anchors.length === 0) this.anchors.push(points[0]!);
    for (const anchor of this.anchors) this.anchorBins.put([anchor.x, anchor.z, anchor.x, anchor.z], anchor);
  }

  /** So viel liegt die Tour über den Höhendaten: nah gewichtet, weiter weg allmählich im Mittel. */
  private offsetAt(x: number, z: number, field: Field, known: Map<Anchor, number>): number {
    let [sum, weight] = [0, 0];
    for (const anchor of this.anchorBins.within([x - 2400, z - 2400, x + 2400, z + 2400])) {
      const d = (anchor.x - x) ** 2 + (anchor.z - z) ** 2;
      if (d > 5_760_000) continue;
      const g = Math.exp(-d / 80_000) + 0.02 * Math.exp(-d / 640_000);
      let off = known.get(anchor);
      if (off === undefined) known.set(anchor, (off = anchor.y - field.at(anchor.x, anchor.z)));
      sum += off * g;
      weight += g;
    }
    return weight > 0 ? sum / weight : 0;
  }

  /** Die Wasserspiegel. Alles andere entsteht erst, wenn es gebraucht wird: So liegt nie das Gelände der ganzen Tour im Speicher. */
  *prepare(things: readonly Thing[]): Generator<undefined, void> {
    yield* this.findWaters(things);
    for (const water of this.waters) this.waterBins.put(water.box, water);
    this.dig();
  }

  /** Beruhigtes Gelände eines Blocks und die tiefste erlaubte Höhe am Wasser. */
  private form(bx: number, bz: number): { calm: Float32Array; floor: Float32Array } | null {
    if (!this.present.has(cellKey(bx, bz))) return null;
    const { raw } = this;
    const size = NODES + PAD * 2;
    const [x0, z0] = [bx * BLOCK - PAD * STEP, bz * BLOCK - PAD * STEP];
    const box: Box = [x0, z0, x0 + size * STEP, z0 + size * STEP];
    const mask = new Raster(x0, z0, STEP, size, size);
    /** Entfernung zum Wasser in Knoten und dessen Spiegel, vom Ufer aus weitergereicht. */
    const near = new Float32Array(size * size).fill(Infinity);
    const level = new Float32Array(size * size);
    for (const water of this.waterBins.within(box)) {
      if (!touches(water.box, box)) continue;
      const rings = clipRings(water.rings, box);
      if (!rings) continue;
      mask.cells.fill(0);
      mask.fill(rings, 1);
      for (let at = 0; at < near.length; at++) {
        if (!mask.cells[at]) continue;
        const own = water.levelAt(x0 + (at % size) * STEP, z0 + Math.floor(at / size) * STEP);
        if (near[at] !== 0 || own < level[at]!) [near[at], level[at]] = [0, own];
      }
    }
    const wet = near.some((value) => value === 0);
    let dry: Float32Array | null = null;
    if (wet) {
      const step = (at: number, from: number, by: number): void => {
        if (near[from]! + by < near[at]!) [near[at], level[at]] = [near[from]! + by, level[from]!];
      };
      for (let at = 0; at < near.length; at++) {
        const [c, r] = [at % size, Math.floor(at / size)];
        if (c > 0) step(at, at - 1, 1);
        if (r > 0) step(at, at - size, 1);
        if (r > 0 && c > 0) step(at, at - size - 1, 1.414);
        if (r > 0 && c < size - 1) step(at, at - size + 1, 1.414);
      }
      for (let at = near.length - 1; at >= 0; at--) {
        const [c, r] = [at % size, Math.floor(at / size)];
        if (c < size - 1) step(at, at + 1, 1);
        if (r < size - 1) step(at, at + size, 1);
        if (r < size - 1 && c < size - 1) step(at, at + size + 1, 1.414);
        if (r < size - 1 && c > 0) step(at, at + size - 1, 1.414);
      }
      // Auch das Ufer (2 Knoten) bleibt außen vor.
      dry = Float32Array.from(near, (value) => (value < 2.9 ? 1e-4 : 1));
    }
    // 160 m weit geöffnet und mit 90 m geglättet: Es bleibt nur, ob die Gegend insgesamt steigt oder fällt.
    const calm = blurred(opened(raw.window(bx, bz, PAD), size, 10), PAD, 11, dry);
    // Am Fluss reißen die Daten das Ufer mit in die Tiefe: Dort liegt der Boden mindestens 1,6 m über dem Spiegel.
    const floor = inner(Float32Array.from(near, (value, at) => (value < PAD ? level[at]! + 1.6 - Math.max(0, value * STEP - 150) * 0.1 : -1e4)), PAD);
    this.calm.set(bx, bz, calm);
    this.floor.set(bx, bz, floor);
    return { calm, floor };
  }

  /** Der Versatz ändert sich langsam: alle 32 m gerechnet, dazwischen gemittelt. */
  private offsetsOf(bx: number, bz: number): Float32Array | undefined {
    if (!this.present.has(cellKey(bx, bz))) return undefined;
    const [every, side] = [4, NODES / 4 + 1];
    const coarse = Float64Array.from({ length: side * side }, (_, at) => this.offsetAt(bx * BLOCK + (at % side) * every * STEP, bz * BLOCK + Math.floor(at / side) * every * STEP, this.calm, this.known));
    return Float32Array.from({ length: NODES * NODES }, (_, at) => {
      const [u, v] = [(at % NODES) / every, Math.floor(at / NODES) / every];
      const [c, r] = [Math.floor(u), Math.floor(v)];
      const [a, b, i] = [u - c, v - r, r * side + c];
      return (coarse[i]! * (1 - a) + coarse[i + 1]! * a) * (1 - b) + (coarse[i + side]! * (1 - a) + coarse[i + side + 1]! * a) * b;
    });
  }

  private *findWaters(things: readonly Thing[]): Generator<undefined, void> {
    const pad = 20;
    const fine = new DerivedField((bx, bz) => (this.present.has(cellKey(bx, bz)) ? blurred(opened(this.raw.window(bx, bz, pad), NODES + pad * 2, 4), pad, 4, null) : undefined));
    const known = new Map<Anchor, number>();
    const found = things.flatMap(({ tags, line, holes = [] }) => {
      const rings = [line, ...holes].map(ringOf);
      return Math.abs(area(rings[0]!)) < 100 ? [] : [{ rings, sea: tags['meer'] !== undefined, box: boxOf(rings[0]!), spots: new Map<number, { heights: number[]; mx: number; mz: number }>() }];
    });
    type Found = (typeof found)[number];
    const take = (water: Found, x: number, z: number): void => {
      const value = fine.at(x, z);
      if (Number.isNaN(value)) return;
      const key = cellKey(Math.floor(x / GAUGED), Math.floor(z / GAUGED));
      let spot = water.spots.get(key);
      if (!spot) water.spots.set(key, (spot = { heights: [], mx: 0, mz: 0 }));
      spot.heights.push(value);
      spot.mx += x;
      spot.mz += z;
    };
    const bins = new Bins<Found>(BLOCK);
    for (const water of found) if (!water.sea) bins.put(water.box, water);
    // Block für Block, damit die Höhen nie alle zugleich im Speicher liegen
    for (const [bx, bz] of this.blocks) {
      const own: Box = [bx * BLOCK, bz * BLOCK, (bx + 1) * BLOCK, (bz + 1) * BLOCK];
      const mask = new Raster(own[0], own[1], STEP, NODES, NODES);
      for (const water of bins.within(own)) {
        const part = touches(water.box, own) ? clipRings(water.rings, own) : null;
        if (!part) continue;
        mask.cells.fill(0);
        mask.fill(part, 1);
        for (let at = 0; at < mask.cells.length; at++) if (mask.cells[at]) take(water, own[0] + (at % NODES) * STEP, own[1] + Math.floor(at / NODES) * STEP);
      }
      yield;
    }
    const waters: Water[] = [];
    // Flüsse stehen in Teilen in der Karte: Was sich berührt, hat einen gemeinsamen Spiegel.
    const inland = found.filter(({ sea }) => !sea);
    const groups = new Map<number, Found[]>();
    for (const [i, group] of joined(inland).entries()) groups.set(group, [...(groups.get(group) ?? []), inland[i]!]);
    for (const parts of groups.values()) {
      const gauges = parts.flatMap((water): Gauge[] => {
        if (water.spots.size === 0) take(water, (water.box[0] + water.box[2]) / 2, (water.box[1] + water.box[3]) / 2);
        return [...water.spots.values()].map(({ heights, mx, mz }) => {
          const [x, z] = [mx / heights.length, mz / heights.length];
          heights.sort((a, b) => a - b);
          return { x, z, weight: heights.length, level: Math.max(heights[Math.floor(heights.length * 0.3)]! + this.offsetAt(x, z, fine, known), this.streetNear(x, z) - 3.8) };
        });
      });
      if (gauges.length === 0) continue;
      const level = new Level(gauges, parts, this.path, this.covered);
      for (const { rings, box } of parts) waters.push({ rings, box, levelAt: (x, z) => level.at(x, z), sea: false });
      yield;
    }
    const seas = found.filter(({ sea }) => sea);
    if (seas.length > 0) {
      const level = new Level([{ x: 0, z: 0, level: this.seaLevel(seas, fine, known), weight: 1 }], seas, this.path, this.covered, true);
      for (const { rings, box } of seas) waters.push({ rings, box, levelAt: (x, z) => level.at(x, z), sea: true });
    }
    this.waters = waters;
  }

  /** Das Meer liegt in den Höhendaten bei 0. Darunter zeigen sie den Grund, der zählt nicht. */
  private seaLevel(seas: readonly { box: Box }[], fine: Field, known: Map<Anchor, number>): number {
    let [nearest, level] = [Infinity, 0];
    for (const { box } of seas) {
      for (const { x, z } of this.anchors) {
        const d = Math.hypot(Math.max(0, box[0] - x, x - box[2]), Math.max(0, box[1] - z, z - box[3]));
        if (d < nearest) [nearest, level] = [d, this.offsetAt(x, z, fine, known)];
      }
    }
    return level;
  }

  /** Über Wasser melden die Daten nur einen Tiefstwert. Als Anhalt dient die übliche Höhe der Tour in der Nähe. */
  private streetNear(x: number, z: number): number {
    const away = Float64Array.from(this.anchors, (anchor) => Math.hypot(anchor.x - x, anchor.z - z));
    const nearest = away.reduce((least, d) => Math.min(least, d), Infinity);
    const heights = this.anchors.filter((_, i) => away[i]! < nearest + 600).map(({ y }) => y).sort((a, b) => a - b);
    return heights[heights.length >> 2]!;
  }

  /** Höhe des Bodens, bevor Dämme, Ufer und Brücken ihn formen. away = Abstand zur Tour, falls grob bekannt. */
  groundAt(x: number, z: number, away = 0): number {
    const { path } = this;
    const { points } = path;
    const y = this.natural(x, z);
    if (away > 130) return y;
    // Am Boden zieht die Tour alles neben sich auf ihre Höhe und läuft bis 95 m flach aus, auf Brücken nichts.
    const near = path.nearest(x, z, 96, false);
    if (near.best < 0) return y;
    // Über einem Tunnel bleibt der Berg, wie er ist, mindestens so hoch wie die Röhre.
    if (this.covered[near.best]) return Math.max(y, points[near.best]!.y + COVER + 0.2 - Math.max(0, near.away - 8) * 1.2);
    // Weich gemittelt statt nächster Punkt: keine Kante, wo zwei Abschnitte gleich weit weg sind.
    let [sum, weight] = [0, 0];
    const soft = 3 + near.away * 0.35;
    const far = (near.away + soft * 3) ** 2;
    const reach = Math.ceil((near.away + soft * 3) / 40);
    const [bx, bz] = [Math.floor(x / 40), Math.floor(z / 40)];
    for (let dx = -reach; dx <= reach; dx++) {
      for (let dz = -reach; dz <= reach; dz++) {
        for (const i of path.bin(bx + dx, bz + dz)) {
          const point = points[i]!;
          const d = (point.x - x) ** 2 + (point.z - z) ** 2;
          if (point.bridge || d > far) continue;
          const g = Math.exp(-(Math.sqrt(d) - near.away) / (soft * 0.5));
          sum += point.y * g;
          weight += g;
        }
      }
    }
    const any = path.nearest(x, z, 96);
    // Vor einem Tunnel wird der Einschnitt schmal.
    const open = this.open[near.best]!;
    const [flat, end] = [9 + 9 * open, 24 + 71 * open];
    const hold = (1 - smooth(flat, end, near.away)) * (points[any.best]!.bridge ? 1 - smooth(0, 25, near.away - any.away) : 1);
    // Direkt neben der Fahrbahn gilt sie allein, weiter draußen das Mittel ringsum, dazwischen fließend.
    const own = path.heightNear(x, z, near.best);
    return y + (own + (sum / weight - own) * smooth(4, 14, near.away) - y) * hold;
  }

  /** Gelände ohne die Tour. */
  private natural(x: number, z: number): number {
    return Math.max(this.calm.at(x, z) + this.offsets.at(x, z), this.floor.at(x, z));
  }

  /** Wo die Karte einen Tunnel zeigt und genug Berg darüber liegt, bleibt er stehen. Sonst fährt die Tour im Einschnitt. */
  private dig(): void {
    const { points, line } = this.path;
    const step = Math.hypot(line[1]![0] - line[0]![0], line[1]![1] - line[0]![1]) || 2;
    for (let start = 0; start < points.length; start++) {
      if (!points[start]!.tunnel || points[start]!.bridge) continue;
      let end = start;
      while (points[end + 1]?.tunnel && !points[end + 1]!.bridge) end++;
      let [from, to] = [-1, -1];
      for (let i = start; i <= end; i++) {
        const { x, y, z } = points[i]!;
        if (this.natural(x, z) - y < COVER) continue;
        if (from < 0) from = i;
        to = i;
      }
      start = end;
      if (from < 0 || (to - from) * step < SHORTEST) continue;
      this.covered.fill(1, from, to + 1);
      const reach = Math.round(80 / step);
      for (let k = 1; k <= reach; k++) for (const i of [from - k, to + k]) if (i >= 0 && i < points.length) this.open[i] = Math.min(this.open[i]!, smooth(0, reach, k));
      const sections: Bore['sections'] = [];
      for (let i = from; i <= to; i += i + 2 > to && i < to ? to - i : 2) {
        const [[ax, az], [bx, bz]] = [line[Math.max(0, i - 2)]!, line[Math.min(line.length - 1, i + 2)]!];
        const size = Math.hypot(bx - ax, bz - az) || 1;
        const [rx, rz] = [-(bz - az) / size, (bx - ax) / size];
        const { x, y, z } = points[i]!;
        // So hoch wie der Boden darüber (groundAt)
        const over = ACROSS.map((side) => {
          const height = this.natural(x + rx * side, z + rz * side);
          return round(Math.max(height, y + COVER + 0.2 - Math.max(0, Math.abs(side) - 8) * 1.2));
        });
        sections.push([round(x), round(y), round(z), round(rx, 1000), round(rz, 1000), ...over]);
      }
      this.bores.push({ sections, portals: [true, true], under: true });
    }
  }
}

/** Ein Ort im Wasser oder nah am Ufer. */
export interface Shore {
  away: number;
  x: number;
  z: number;
  water: Water;
}

/** Ufer und Wasserflächen rings um einen Block. */
export class Shores {
  readonly waters: Water[];
  private readonly bins = new Map<number, { p: Point2; q: Point2; water: Water }[]>();
  private readonly clipped: { water: Water; rings: Point2[][]; box: Box }[] = [];

  constructor(waters: readonly Water[], box: Box) {
    this.waters = waters.filter((water) => touches(water.box, box, 40));
    const wide: Box = [box[0] - 40, box[1] - 40, box[2] + 40, box[3] + 40];
    for (const water of this.waters) {
      // Zugeschnitten entstehen gerade Kanten am Rand: Als Ufer zählen nur die echten, unten.
      const rings = clipRings(water.rings, [box[0] - 80, box[1] - 80, box[2] + 80, box[3] + 80]);
      if (rings) this.clipped.push({ water, rings, box: boxOf(rings[0]!) });
      for (const ring of water.rings) {
        for (let i = 0; i < ring.length; i++) {
          const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
          if (!touches(boxOf([a, b]), wide)) continue;
          // Hier geht das Meer im Nachbarquadrat weiter.
          if (water.sea && ((a[0] === b[0] && a[0] % SQUARE === 0) || (a[1] === b[1] && a[1] % SQUARE === 0))) continue;
          const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 8));
          for (let k = 0; k < count; k++) {
            const at = (t: number): Point2 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
            const [p, q] = [at(k / count), at((k + 1) / count)];
            const key = cellKey(Math.floor(p[0] / 16), Math.floor(p[1] / 16));
            const list = this.bins.get(key);
            if (list) list.push({ p, q, water });
            else this.bins.set(key, [{ p, q, water }]);
          }
        }
      }
    }
  }

  /** Welche Wasserfläche bedeckt den Ort? */
  over(x: number, z: number): Water | null {
    for (const { water, rings, box } of this.clipped) if (x >= box[0] && x <= box[2] && z >= box[1] && z <= box[3] && inside(rings, x, z)) return water;
    return null;
  }

  /** Nächstes Ufer, höchstens etwa 16 m weit. */
  near(x: number, z: number): Shore | null {
    let best: Shore | null = null;
    const [cx, cz] = [Math.floor(x / 16), Math.floor(z / 16)];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        for (const { p, q, water } of this.bins.get(cellKey(cx + dx, cz + dz)) ?? []) {
          const size = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 || 1;
          const t = clamp(((x - p[0]) * (q[0] - p[0]) + (z - p[1]) * (q[1] - p[1])) / size, 0, 1);
          const [sx, sz] = [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
          const d = Math.hypot(sx - x, sz - z);
          if (!best || d < best.away) best = { away: d, x: sx, z: sz, water };
        }
      }
    }
    return best;
  }
}

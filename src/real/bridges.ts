import { Bins, clamp, crossing, inside, ringOf, round, boxOf, touches, type Box } from './geometry';
import { isBridgeArea, isHeavy, isWay, usualWidth, widthOf, yes } from './osm';
import type { PathIndex } from './path';
import type { Terrain } from './terrain';
import type { Deck, Fill, Point2, Point3, Tags, Thing } from './types';

const name = ([x, z]: Point2): string => `${x.toFixed(2)} ${z.toFixed(2)}`;

/** Knoten einer Brücke, eines Damms oder einer Zufahrt, alle 6 m. */
export interface Joint {
  x: number;
  y: number;
  z: number;
  /** Höhe des Bodens hier. */
  base: number;
  bridge: boolean;
  heavy: boolean;
  fixed: boolean;
  /** So hoch muss sie mindestens liegen (Durchfahrt), und was die Rampen davor daraus machen. */
  least: number;
  need: number | null;
  top: number | null;
  /** Nicht selbst in der Karte, sondern dazwischen eingefügt. */
  inner: boolean;
  half: number;
  next: Joint[];
}

export interface Span {
  tags: Tags;
  joints: Joint[];
  box: Box;
}

/** Ein Stück Weg mit Höhe und halber Breite. */
export interface Part {
  a: { x: number; y: number; z: number };
  b: { x: number; y: number; z: number };
  half: number;
}

/** Abstand zu einem Stück Weg und dessen Höhe an der Stelle. */
export function beside({ a, b, half }: Part, x: number, z: number): { d: number; x: number; z: number; y: number; half: number } {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / (dx * dx + dz * dz || 1), 0, 1);
  const [px, pz] = [a.x + dx * t, a.z + dz * t];
  return { d: Math.hypot(px - x, pz - z), x: px, z: pz, y: a.y + (b.y - a.y) * t, half };
}

/** Macht den fertigen Boden an diesen Orten und bis 20 m ringsum lesbar. */
export type Open = (places: readonly { x: number; z: number }[]) => Promise<void>;

/**
 * Sucht aus den Stücken der Karte heraus, was Bridges braucht. Erst sieht es alle Stücke (scout), dann sagt wanted,
 * was bleibt: So muss nie die ganze Karte im Speicher liegen.
 */
export class BridgeScout {
  /** Enden von Brücken und Punkte von Autobahnen: Was dort anschließt, zählt mit. */
  private readonly landings = new Set<string>();
  private readonly motorways = new Set<string>();
  private readonly heavy = new Bins<Box>(500);

  scout(things: readonly Thing[]): void {
    for (const thing of things) {
      if (!isWay(thing)) continue;
      const { tags, line } = thing;
      if (yes(tags['bridge'])) {
        for (const point of [line[0]!, line.at(-1)!]) this.landings.add(name(point));
        if (isHeavy(tags)) this.heavy.put(boxOf(line), boxOf(line));
      } else if (/^motorway/.test(tags['highway'] ?? '')) for (const point of line) this.motorways.add(name(point));
    }
  }

  wanted(thing: Thing): boolean {
    if (!isWay(thing)) return isBridgeArea(thing);
    const { tags, line } = thing;
    if (yes(tags['bridge']) || isHeavy(tags)) return true;
    const names = line.map(name);
    if (names.some((point) => this.landings.has(point))) return true;
    if (widthOf(tags) < 5) return false;
    // Straßen an Auffahrten und unter schweren Brücken
    const box = boxOf(line);
    return names.some((point) => this.motorways.has(point)) || [...this.heavy.within(box)].some((other) => touches(other, box, 1));
  }
}

/** Brücken, Dämme und Zufahrten der ganzen Tour mit ihren Höhen. things = was BridgeScout haben will. */
export class Bridges {
  readonly spans: Span[];
  /** Dämme, in Zellen von 30 m. */
  readonly dams = new Bins<Part>(30);
  /** Punkte von Wegen, die über dem Boden liegen. */
  private raised: ReadonlySet<string> = new Set();

  constructor(private readonly things: readonly Thing[], private readonly path: PathIndex, terrain: Terrain) {
    const routes = things.filter(isWay);
    // Zufahrten gehören dazu: Muss eine Brücke höher liegen, steigt der Weg davor mit an.
    const landings = new Set(routes.filter(({ tags }) => yes(tags['bridge'])).flatMap(({ line }) => [name(line[0]!), name(line.at(-1)!)]));
    const joints = new Map<string, Joint>();
    this.spans = routes.filter(({ tags, line }) => yes(tags['bridge']) || isHeavy(tags) || line.some((point) => landings.has(name(point)))).map(({ tags, line }) => {
      const own: Joint[] = [];
      const put = (x: number, z: number, key: string, inner: boolean): void => {
        let joint = joints.get(key);
        if (!joint) joints.set(key, (joint = { x, z, y: 0, base: 0, bridge: true, heavy: false, fixed: false, least: -Infinity, need: null, top: null, inner, next: [], half: 0 }));
        if (!yes(tags['bridge'])) joint.bridge = false;
        if (isHeavy(tags)) joint.heavy = true;
        joint.half = Math.max(joint.half, widthOf(tags) / 2 || 2.3);
        joint.inner = inner;
        const last = own.at(-1);
        if (last && last !== joint) {
          if (!last.next.includes(joint)) last.next.push(joint);
          if (!joint.next.includes(last)) joint.next.push(last);
        }
        own.push(joint);
      };
      for (let i = 0; i < line.length; i++) {
        if (i > 0) {
          const [a, b] = [line[i - 1]!, line[i]!];
          const count = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6);
          for (let k = 1; k < count; k++) put(a[0] + ((b[0] - a[0]) * k) / count, a[1] + ((b[1] - a[1]) * k) / count, `${name(a)}>${name(b)}/${k}`, true);
        }
        put(line[i]![0], line[i]![1], name(line[i]!), false);
      }
      return { tags, joints: own, box: boxOf(line) };
    });
    const all = [...joints.values()];
    for (const joint of all) {
      joint.base = terrain.groundAt(joint.x, joint.z);
      // Weit neben der Tour ist der Boden unbekannt: Dort wird auch nichts gezeichnet.
      if (Number.isNaN(joint.base)) joint.base = 0;
      joint.y = joint.base;
    }
    this.lift(routes);
    this.ramp(all, routes);
    this.span(all);
    this.shape();
  }

  /** Schwere Brücken brauchen Durchfahrtshöhe über Tour und Straßen. */
  private lift(routes: readonly Thing[]): void {
    const { path } = this;
    const roads = new Bins<readonly [Point2, Point2]>(60);
    for (const { tags, line } of routes) {
      if (yes(tags['bridge']) || widthOf(tags) < 5) continue;
      for (let k = 1; k < line.length; k++) roads.put(boxOf([line[k - 1]!, line[k]!]), [line[k - 1]!, line[k]!]);
    }
    for (const { tags, joints } of this.spans) {
      if (!yes(tags['bridge'])) continue;
      const heavy = isHeavy(tags);
      for (let i = 1; i < joints.length; i++) {
        const [a, b] = [joints[i - 1]!, joints[i]!];
        const raise = (least: number): void => {
          for (const joint of [a, b]) joint.least = Math.max(joint.least, least);
        };
        const { best } = path.nearest(a.x, a.z, 14);
        if (best >= 0) {
          for (let k = Math.max(1, best - 8); k < Math.min(path.points.length, best + 8); k++) {
            const [p, q] = [path.points[k - 1]!, path.points[k]!];
            if (!q.bridge && crossing(a.x, a.z, b.x, b.z, p.x, p.z, q.x, q.z)) raise(q.y + (heavy ? 6 : 4.4));
          }
        }
        if (!heavy) continue;
        for (const [c, d] of roads.within([Math.min(a.x, b.x), Math.min(a.z, b.z), Math.max(a.x, b.x), Math.max(a.z, b.z)])) {
          if (crossing(a.x, a.z, b.x, b.z, c[0], c[1], d[0], d[1])) raise(a.base + 5.6);
        }
      }
    }
  }

  /** Rampen: von jeder nötigen Höhe mit begrenzter Steigung zurück zum Boden. */
  private ramp(all: readonly Joint[], routes: readonly Thing[]): void {
    const queue = all.filter(({ least }) => least > -Infinity);
    for (const joint of queue) joint.need = joint.least;
    for (let at = 0; at < queue.length; at++) {
      const joint = queue[at]!;
      for (const next of joint.next) {
        const need = joint.need! - Math.hypot(next.x - joint.x, next.z - joint.z) * (joint.heavy ? 0.02 : 0.07);
        if (need <= (next.need ?? next.base) + 0.01) continue;
        next.need = need;
        queue.push(next);
      }
    }
    // Wo eine Auffahrt in eine Straße mündet, liegt sie am Boden; von dort steigt sie mit höchstens 6 %.
    const streets = new Set(routes.filter(({ tags }) => !yes(tags['bridge']) && !isHeavy(tags) && widthOf(tags) >= 5).flatMap(({ line }) => line.map(name)));
    const open: Joint[] = [];
    for (const { tags, joints } of this.spans) {
      if (!/^motorway/.test(tags['highway'] ?? '') || yes(tags['bridge'])) continue;
      for (const joint of joints) {
        if (joint.bridge || joint.inner || joint.least > -Infinity || !streets.has(name([joint.x, joint.z]))) continue;
        joint.top = joint.base;
        open.push(joint);
      }
    }
    for (let at = 0; at < open.length; at++) {
      const joint = open[at]!;
      for (const next of joint.next) {
        const top = joint.top! + Math.hypot(next.x - joint.x, next.z - joint.z) * 0.06;
        if (top >= (next.top ?? Infinity) - 0.01) continue;
        next.top = top;
        open.push(next);
      }
    }
    for (const joint of all) {
      if (joint.need !== null && joint.top !== null) joint.need = Math.max(joint.least, Math.min(joint.need, Math.max(joint.top, joint.base)));
      joint.y = Math.max(joint.base, joint.need ?? -Infinity);
    }
  }

  /** Leichte Brücken spannen gerade zwischen ihren Enden; neben der Tour laufen sie auf deren Höhe. */
  private span(all: readonly Joint[]): void {
    const { path } = this;
    const free: { joint: Joint; next: Joint[]; weights: number[]; total: number }[] = [];
    for (const joint of all) {
      if (!joint.bridge) joint.fixed = true;
      else {
        const near = path.nearest(joint.x, joint.z, 26, true);
        if (near.best >= 0 && !joint.heavy && joint.least === -Infinity) [joint.y, joint.fixed] = [path.points[near.best]!.y, true];
        else if (joint.least > -Infinity || joint.heavy) joint.fixed = joint.need !== null;
        else if (joint.next.length < 2) joint.fixed = true;
      }
      if (joint.fixed) continue;
      const { next } = joint;
      const weights = next.map((other) => 1 / Math.max(0.5, Math.hypot(other.x - joint.x, other.z - joint.z)));
      free.push({ joint, next, weights, total: weights.reduce((sum, weight) => sum + weight, 0) });
    }
    for (let pass = 0; pass < 500; pass++) {
      let moved = 0;
      for (const { joint, next, weights, total } of free) {
        let sum = 0;
        for (let i = 0; i < next.length; i++) sum += next[i]!.y * weights[i]!;
        const y = sum / total;
        moved = Math.max(moved, Math.abs(y - joint.y));
        joint.y = y;
      }
      if (moved < 0.0005) break;
    }
  }

  private shape(): void {
    for (const { joints } of this.spans) {
      for (let i = 1; i < joints.length; i++) {
        const [a, b] = [joints[i - 1]!, joints[i]!];
        if ((a.bridge && b.bridge) || Math.max(a.y - a.base, b.y - b.base) < 0.05) continue;
        this.dams.put([a.x, a.z, a.x, a.z], { a, b, half: Math.max(a.half, b.half) });
      }
    }
    this.raised = new Set(this.spans.filter(({ joints }) => joints.some(({ y, base }) => y > base + 0.3)).flatMap(({ joints }) => joints.map(({ x, z }) => name([x, z]))));
  }

  /** Straßen am Boden in einem Rechteck, in Zellen von 30 m: Böschungen der Dämme enden neben ihnen, sonst läge die Fahrbahn schräg am Hang. */
  levelIn(things: readonly Thing[], box: Box): Bins<Part> {
    const { raised } = this;
    const level = new Bins<Part>(30);
    for (const thing of things) {
      const { tags, line } = thing;
      if (!isWay(thing) || yes(tags['bridge']) || isHeavy(tags) || widthOf(tags) < 5) continue;
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1]!, line[i]!];
        if (!touches(boxOf([a, b]), box, 70) || (raised.has(name(a)) && raised.has(name(b)))) continue;
        const count = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 6));
        const at = (k: number): Part['a'] => ({ x: a[0] + ((b[0] - a[0]) * k) / count, y: 0, z: a[1] + ((b[1] - a[1]) * k) / count });
        for (let k = 1; k <= count; k++) {
          const from = at(k - 1);
          level.put([from.x, from.z, from.x, from.z], { a: from, b: at(k), half: widthOf(tags) / 2 });
        }
      }
    }
    return level;
  }

  /** Alles, was an einem Ort in den Zellen ringsum steht. */
  static around(bins: Bins<Part>, x: number, z: number): Part[] {
    const found: Part[] = [];
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) for (const part of bins.at(x + dx * 30, z + dz * 30)) found.push(part);
    return found;
  }

  /** Die Platte reicht an jedem Ende 6,5 m auf den festen Boden, entlang der Zufahrt: weiter als die Schräge eines Bodendreiecks. */
  private onto(own: readonly Joint[]): { x: number; y: number; z: number }[] {
    const { path } = this;
    const reach = (end: Joint, inner: Joint): { x: number; y: number; z: number }[] => {
      if (end.bridge && end.next.some((next) => next !== inner && next.bridge)) return [];
      const [ux, uz] = [end.x - inner.x, end.z - inner.z];
      const size = Math.hypot(ux, uz) || 1;
      let best = { x: ux / size, z: uz / size, y: 0 };
      let ahead = 0.3;
      for (const next of end.next) {
        if (next === inner) continue;
        const far = Math.hypot(next.x - end.x, next.z - end.z) || 1;
        const same = ((next.x - end.x) * ux + (next.z - end.z) * uz) / far / size;
        if (same > ahead) [best, ahead] = [{ x: (next.x - end.x) / far, z: (next.z - end.z) / far, y: (next.y - end.y) / far }, same];
      }
      const tip = { x: end.x + best.x * 6.5, y: end.y + best.y * 6.5, z: end.z + best.z * 6.5 };
      // Neben der Tour auf deren Höhe, sonst schöbe sich das Ende über ihr Band.
      const { best: at } = path.nearest(tip.x, tip.z, 8);
      if (at >= 0 && Math.abs(path.points[at]!.y - tip.y) < 0.5) tip.y = path.points[at]!.y - 0.02;
      return [tip];
    };
    if (own.length < 2) return [];
    return [...reach(own[0]!, own[1]!), ...own, ...reach(own.at(-1)!, own.at(-2)!)];
  }

  /**
   * Platten zum Zeichnen und die Stücke schwerer Wege, die am Boden liegen. shapedAt = fertiger Boden, NaN außerhalb;
   * open macht ihn vorher an den gefragten Orten lesbar.
   */
  async decks(shapedAt: (x: number, z: number) => number, open: Open): Promise<{ decks: Deck[]; painted: { tags: Tags; line: Point2[] }[]; fills: Fill[] }> {
    const decks: Deck[] = [];
    const painted: { tags: Tags; line: Point2[] }[] = [];
    const known = ({ x, z }: { x: number; z: number }): boolean => !Number.isNaN(shapedAt(x, z));
    const flat = (points: readonly { x: number; y: number; z: number }[]): Point3[] => points.map(({ x, y, z }) => [round(x), round(y), round(z)]);
    /** Nur was im Gebauten liegt: Eine Autobahn läuft in der Karte viel weiter. */
    const pieces = <P extends { x: number; z: number }>(points: readonly P[]): P[][] => {
      const parts: P[][] = [];
      let last: P[] | null = null;
      for (const point of points) {
        if (!known(point)) last = null;
        else if (last) last.push(point);
        else parts.push((last = [point]));
      }
      return parts.filter(({ length }) => length > 1);
    };
    for (const { tags, joints } of this.spans) {
      const rail = !tags['highway'];
      const kind = rail ? 'gleis' : tags['highway']!;
      const bridge = yes(tags['bridge']) ? this.onto(joints) : null;
      await open(bridge ?? joints);
      if (bridge) {
        const width = rail ? 4.6 : widthOf(tags) + (usualWidth(tags) >= 5 ? 1.2 : 0.6);
        for (const part of pieces(bridge)) decks.push({ kind, width, line: flat(part) });
        continue;
      }
      if (!isHeavy(tags) && joints.every(({ y, base }) => y < base + 0.3)) continue;
      // Schwere Wege, die am Boden verzeichnet sind, hier aber über dem Gelände liegen (die Tour hat den Damm weggenommen): auch Brücke
      for (const own of pieces(joints)) {
        const high = own.map(({ x, y, z }) => y > shapedAt(x, z) + 0.7);
        for (let from = 0; from < own.length - 1; ) {
          const lifted = high[from]! || high[from + 1]!;
          let to = from + 1;
          while (to < own.length - 1 && (high[to]! || high[to + 1]!) === lifted) to++;
          const part = own.slice(from, to + 1);
          if (lifted) decks.push({ kind, width: rail ? 4.6 : widthOf(tags) + 1.2, line: flat(part) });
          else if (isHeavy(tags)) painted.push({ tags, line: part.map(({ x, z }): Point2 => [round(x), round(z)]) });
          from = to;
        }
      }
    }
    // Die Tour selbst auf Brücken: eigenes Band, falls sie neben dem Weg der Karte läuft
    const { points } = this.path;
    for (let i = 0; i < points.length; i++) {
      if (!points[i]!.bridge || points[i - 1]?.bridge) continue;
      let end = i;
      while (points[end + 1]?.bridge) end++;
      decks.push({ kind: 'tour', way: points[(i + end) >> 1]!.way, width: 3.4, line: flat(points.slice(Math.max(0, i - 2), end + 3).filter((_, k, all) => k % 2 === 0 || k === all.length - 1)) });
    }
    return { decks, painted, fills: await this.fill(decks, shapedAt, open) };
  }

  /**
   * Fahrbahn, Radweg und Gehweg derselben Brücke stehen in der Karte einzeln: Die Spalten dazwischen werden geschlossen.
   * Bis 3 m immer; breitere, und die zwischen Gleisen oder Autobahnen, nur wo die Karte eine gemeinsame Brücke zeigt.
   */
  private async fill(decks: readonly Deck[], shapedAt: (x: number, z: number) => number, open: Open): Promise<Fill[]> {
    const shared = new Bins<Point2[][]>(100);
    for (const { line, holes = [] } of this.things.filter(isBridgeArea)) shared.put(boxOf(line), [line, ...holes].map(ringOf));
    const segments = new Bins<{ deck: number; a: Point3; b: Point3 }>(20);
    decks.forEach(({ line, width }, deck) => {
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1]!, line[i]!];
        const wide = width / 2;
        segments.put([Math.min(a[0], b[0]) - wide, Math.min(a[2], b[2]) - wide, Math.max(a[0], b[0]) + wide, Math.max(a[2], b[2]) + wide], { deck, a, b });
      }
    });
    const heavy = ({ kind }: Deck): boolean => kind === 'gleis' || kind.startsWith('motorway');
    /** Andere Platte an einer Stelle auf etwa gleicher Höhe; die erste in der Reihenfolge der Platten. */
    const topAt = (one: number, x: number, y: number, z: number): { two: number; top: number } | null => {
      let found: { two: number; top: number } | null = null;
      for (const { deck, a, b } of segments.at(x, z)) {
        if (deck === one || (found && found.two <= deck)) continue;
        const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
        const t = ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1);
        if (t < -0.02 || t > 1.02 || Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z) > decks[deck]!.width / 2) continue;
        const top = a[1] + (b[1] - a[1]) * t;
        if (Math.abs(top - y) < 1.2) found = { two: deck, top };
      }
      return found;
    };
    const fills: Fill[] = [];
    const cm = ([x, y, z]: Point3): Point3 => [round(x), round(y), round(z)];
    for (const [one, deck] of decks.entries()) {
      // Auch zwischen den Stützpunkten: Ein langes Stück kann durch einen Block laufen, in dem keiner liegt.
      await open(deck.line.flatMap(([x, , z], i) => {
        const [px, , pz] = deck.line[i - 1] ?? [x, 0, z];
        const count = Math.max(1, Math.ceil(Math.hypot(x - px, z - pz) / 20));
        return Array.from({ length: count }, (_, k) => ({ x: px + ((x - px) * (k + 1)) / count, z: pz + ((z - pz) * (k + 1)) / count }));
      }));
      const half = deck.width / 2;
      for (const side of [-1, 1]) {
        let last = null as { from: Point3; to: Point3 } | null;
        for (let i = 1; i < deck.line.length; i++) {
          const [a, b] = [deck.line[i - 1]!, deck.line[i]!];
          const size = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
          const [nx, nz] = [(-(b[2] - a[2]) / size) * side, ((b[0] - a[0]) / size) * side];
          const count = Math.max(1, Math.ceil(size / 2));
          for (let k = i === 1 ? 0 : 1; k <= count; k++) {
            const t = k / count;
            const [x, y, z] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
            let hit: { two: number; top: number; gap: number; px: number; pz: number } | null = null;
            for (let gap = 0.05; gap <= 14 && !hit; gap += 0.2) {
              const [px, pz] = [x + nx * (half + gap), z + nz * (half + gap)];
              const found = topAt(one, px, y, pz);
              if (found) hit = { ...found, gap, px, pz };
            }
            let next: { from: Point3; to: Point3 } | null = null;
            if (hit && hit.two > one && hit.gap > 0.1) {
              const [mx, mz] = [x + nx * (half + hit.gap / 2), z + nz * (half + hit.gap / 2)];
              const joined = shared.at(mx, mz).some((rings) => inside(rings, mx, mz));
              if ((joined || (hit.gap <= 3 && !heavy(deck) && !heavy(decks[hit.two]!))) && shapedAt(mx, mz) < Math.min(y, hit.top)) {
                next = { from: [x + nx * (half - 0.2), y, z + nz * (half - 0.2)], to: [hit.px + nx * 0.2, hit.top, hit.pz + nz * 0.2] };
              }
            }
            if (next && last) fills.push([cm(last.from), cm(last.to), cm(next.to), cm(next.from)]);
            last = next;
          }
        }
      }
    }
    return fills;
  }
}

/** Widerlager: feste Enden und Platten der Brücken nahe einem Block. */
export function abutments(bridges: Bridges, path: PathIndex, box: Box): Bins<{ part: Part; bridge: boolean }> {
  const near = new Bins<{ part: Part; bridge: boolean }>(16);
  const reach = 14;
  const put = (a: Part['a'], b: Part['a'], half: number, bridge: boolean): void => {
    const own: Box = [Math.min(a.x, b.x) - reach, Math.min(a.z, b.z) - reach, Math.max(a.x, b.x) + reach, Math.max(a.z, b.z) + reach];
    if (own[0] > box[2] || own[2] < box[0] || own[1] > box[3] || own[3] < box[1]) return;
    near.put(own, { part: { a, b, half }, bridge });
  };
  const isLanding = (joint: Joint): boolean => joint.next.some(({ bridge }) => bridge);
  for (const { tags, joints, box: own } of bridges.spans) {
    if (own[0] - 30 > box[2] || own[2] + 30 < box[0] || own[1] - 30 > box[3] || own[3] + 30 < box[1]) continue;
    for (let i = 1; i < joints.length; i++) {
      const [a, b] = [joints[i - 1]!, joints[i]!];
      const half = Math.max(a.half, b.half);
      if (yes(tags['bridge'])) {
        put(a, b, half, true);
        // Brücken, an die laut Karte kein Weg anschließt
        for (const [end, inner] of [[a, b], [b, a]] as const) {
          if (end.next.length !== 1) continue;
          const size = Math.hypot(end.x - inner.x, end.z - inner.z) || 1;
          put(end, { x: end.x + ((end.x - inner.x) / size) * 5, y: end.y, z: end.z + ((end.z - inner.z) / size) * 5 }, end.half, false);
        }
        // Nur die ersten Meter der Zufahrt, dahinter formt schon der Damm.
      } else if ([a, b].some((joint) => isLanding(joint) || joint.next.some(isLanding))) put(a, b, half, false);
    }
  }
  const { points, nearBridge } = path;
  for (let i = 1; i < points.length; i++) {
    if (!nearBridge[i]) continue;
    const [a, b] = [points[i - 1]!, points[i]!];
    if (Math.abs(a.x - (box[0] + box[2]) / 2) > (box[2] - box[0]) / 2 + 20 || Math.abs(a.z - (box[1] + box[3]) / 2) > (box[3] - box[1]) / 2 + 20) continue;
    put(a, b, 1.7, a.bridge && b.bridge);
  }
  return near;
}

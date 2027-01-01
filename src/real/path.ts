import type { TrackData } from '../ride/route';
import { MAX_GRADE } from '../ride/gpx';
import { Track } from '../ride/route';
import { limitSlope } from '../ride/smoothing';
import { isObstacle, keepClear } from './clear';
import { Bins, boxOf, cellKey, clamp, gauss, inside, smooth } from './geometry';
import { widthOf, yes } from './osm';
import type { PathData, Point2, Tags, Thing } from './types';

const STEP = 2;
/** So weit neben dem Weg darf das GPS liegen, m. */
const STRAY = 25;
const DRIVE = ['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'road', 'secondary_link', 'tertiary_link'];
/** So kräftig werden die Höhen der gezeichneten Fahrbahn geglättet, m. Physik und Anzeige behalten die der Datei. */
const CALM = 40;
/** Weiter auseinander, und die Karte passt nicht zur Tour, m (95 von 100 Punkten müssen näher liegen). */
const LOST = 30;

interface Sample {
  x: number;
  z: number;
  /** Eigenschaften des Wegs, der an diesem Punkt endet. */
  tags: Tags;
}

/** Punkt der befahrenen Linie. */
export interface PathPoint {
  x: number;
  y: number;
  z: number;
  bridge: boolean;
  /** Laut Karte im Tunnel. Ob dort wirklich einer steht, entscheidet das Gelände (Terrain.dig). */
  tunnel?: boolean;
  way: string;
}

export interface MatchResult {
  points: PathPoint[];
  step: number;
  /** Linienmeter je gespeichertem Streckenpunkt. */
  along: Float64Array;
  jumps: number;
  offsets: [middle: number, most: number];
  heightGap: number;
}

interface Segment {
  a: Point2;
  b: Point2;
  size: number;
  tags: Tags;
  from: number;
  to: number;
}
interface Candidate {
  segment: Segment | null;
  t: number;
  x: number;
  z: number;
  cost: number;
}
interface State {
  candidate: Candidate;
  cost: number;
  before: State | null;
  /** Knoten zwischen dem vorigen Ort und diesem; null = kein Weg gefunden, es geht geradeaus. */
  link: { node: number; tags: Tags | null }[] | null;
}

/** Stützpunkte der Tour, etwa alle 12 m, und ob eine Strecke in ihre Nähe kommt (Rasterzellen der Größe cell, zwei ringsum). */
function supportOf({ xs, zs }: Pick<TrackData, 'xs' | 'zs'>, cell = 50): { seen: Point2[]; close: (a: Point2, b: Point2) => boolean } {
  const seen: Point2[] = [];
  for (let i = 0; i < xs.length; i++) if (i === 0 || i === xs.length - 1 || Math.hypot(xs[i]! - seen.at(-1)![0], zs[i]! - seen.at(-1)![1]) > 12) seen.push([xs[i]!, zs[i]!]);
  const cells = new Set<number>();
  for (const [x, z] of seen) for (let dx = -2; dx <= 2; dx++) for (let dz = -2; dz <= 2; dz++) cells.add(cellKey(Math.floor(x / cell) + dx, Math.floor(z / cell) + dz));
  const close = (a: Point2, b: Point2): boolean => {
    const box = boxOf([a, b]);
    for (let c = Math.floor(box[0] / cell); c <= Math.floor(box[2] / cell); c++) for (let r = Math.floor(box[1] / cell); r <= Math.floor(box[3] / cell); r++) if (cells.has(cellKey(c, r))) return true;
    return false;
  };
  return { seen, close };
}

/** Wege, auf denen die Tour liegen könnte. Mehr von der Karte braucht buildPath nicht. */
export function nearTrack(track: Pick<TrackData, 'xs' | 'zs'>): (thing: Thing) => boolean {
  const { close } = supportOf(track);
  return ({ tags, line }) => tags['highway'] !== undefined && line.some((point, i) => i > 0 && close(line[i - 1]!, point));
}

/** Häuser und Mauern, an denen die Tour dicht vorbeiführen könnte. Auch sie braucht buildPath. */
export function besideTrack(track: Pick<TrackData, 'xs' | 'zs'>): (thing: Thing) => boolean {
  const { close } = supportOf(track, 16);
  return (thing) => isObstacle(thing) && thing.line.some((point, i) => i > 0 && close(thing.line[i - 1]!, point));
}

/** Legt die Tour auf die Wege der Karte (Viterbi): die Folge von Orten, die nah am GPS liegt und zusammenhängt. */
function match(track: Pick<TrackData, 'xs' | 'zs'>, things: readonly Thing[]): { line: Sample[]; jumps: number } {
  // Nur Wege in der Nähe der Tour kommen ins Netz.
  const { seen, close } = supportOf(track);
  const ids = new Map<string, number>();
  const places: Point2[] = [];
  const nodes: { to: number; size: number; segment: Segment }[][] = [];
  const node = (point: Point2): number => {
    const key = `${point[0].toFixed(2)} ${point[1].toFixed(2)}`;
    let id = ids.get(key);
    if (id === undefined) {
      ids.set(key, (id = places.length));
      places.push(point);
      nodes.push([]);
    }
    return id;
  };
  const bins = new Bins<Segment>(50);
  for (const { tags, line } of things) {
    if (!widthOf(tags) || tags['area'] === 'yes' || ['motorway', 'motorway_link', 'steps'].includes(tags['highway']!)) continue;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (size < 0.01 || !close(a, b)) continue;
      const segment: Segment = { a, b, size, tags, from: node(a), to: node(b) };
      bins.put(boxOf([a, b]), segment);
      nodes[segment.from]!.push({ to: segment.to, size, segment });
      nodes[segment.to]!.push({ to: segment.from, size, segment });
    }
  }

  const candidatesAt = ([x, z]: Point2): Candidate[] => {
    const found: Candidate[] = [];
    for (const segment of bins.within([x - STRAY, z - STRAY, x + STRAY, z + STRAY])) {
      const { a, b, size, tags } = segment;
      const t = clamp(((x - a[0]) * (b[0] - a[0]) + (z - a[1]) * (b[1] - a[1])) / size ** 2, 0, 1);
      const [px, pz] = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      const away = Math.hypot(px - x, pz - z);
      if (away > STRAY) continue;
      // Im Zweifel oben: Unter einer Straße liegt manchmal noch ein Tunnel.
      const { highway, service, tunnel } = tags;
      found.push({ segment, t, x: px, z: pz, cost: (away / 6) ** 2 + (highway === 'footway' || highway === 'path' ? 0.7 : service ? 0.4 : 0) + (yes(tunnel) ? 1 : 0) });
    }
    found.sort((p, q) => p.cost - q.cost);
    return [...found.slice(0, 12), { segment: null, t: 0, x, z, cost: 14 }];
  };
  /** Kürzeste Wege im Netz ab einer Stelle. */
  type Reached = Map<number, { long: number; before: { node: number; segment: Segment } | null }>;
  const spread = ({ segment, t }: Candidate, most: number): Reached => {
    const best: Reached = new Map();
    const queue: [number, number][] = [];
    const offer = (to: number, long: number, before: { node: number; segment: Segment } | null): void => {
      if (long > most || long >= (best.get(to)?.long ?? Infinity)) return;
      best.set(to, { long, before });
      queue.push([long, to]);
    };
    offer(segment!.from, t * segment!.size, null);
    offer(segment!.to, (1 - t) * segment!.size, null);
    while (queue.length > 0) {
      let next = 0;
      for (let i = 1; i < queue.length; i++) if (queue[i]![0] < queue[next]![0]) next = i;
      const [long, at] = queue[next]!;
      queue[next] = queue.at(-1)!;
      queue.pop();
      if (long > best.get(at)!.long) continue;
      for (const { to, size, segment: along } of nodes[at]!) offer(to, long + size, { node: at, segment: along });
    }
    return best;
  };

  let row: State[] = candidatesAt(seen[0]!).map((candidate) => ({ candidate, cost: candidate.cost, before: null, link: [] }));
  for (let index = 1; index < seen.length; index++) {
    const direct = Math.hypot(seen[index]![0] - seen[index - 1]![0], seen[index]![1] - seen[index - 1]![1]);
    const reached = row.map(({ candidate }) => (candidate.segment ? spread(candidate, direct * 2 + 60) : null));
    row = candidatesAt(seen[index]!).map((candidate) => {
      let best: { cost: number; from: number; node: number | null; free: boolean } | null = null;
      const offer = (cost: number, from: number, node: number | null, free: boolean): void => {
        if (!best || cost < best.cost) best = { cost, from, node, free };
      };
      for (const [at, state] of row.entries()) {
        const from = state.candidate;
        offer(state.cost + 6 + Math.abs(Math.hypot(candidate.x - from.x, candidate.z - from.z) - direct) / 6, at, null, true);
        const { segment } = candidate;
        if (!from.segment || !segment) continue;
        if (from.segment === segment) offer(state.cost + Math.abs(Math.abs(candidate.t - from.t) * segment.size - direct) / 6, at, null, false);
        for (const [end, rest] of [[segment.from, candidate.t], [segment.to, 1 - candidate.t]] as const) {
          const hit = reached[at]!.get(end);
          if (hit) offer(state.cost + Math.abs(hit.long + rest * segment.size - direct) / 6, at, end, false);
        }
      }
      const { cost, from, node: end, free } = best! as { cost: number; from: number; node: number | null; free: boolean };
      // Gleich auflösen: Die Karten der kürzesten Wege aufzuheben, füllte bei langen Touren den Speicher.
      const link: NonNullable<State['link']> = [];
      for (let at = end; at !== null; ) {
        const { before }: { before: { node: number; segment: Segment } | null } = reached[from]!.get(at)!;
        link.unshift({ node: at, tags: before?.segment.tags ?? null });
        at = before?.node ?? null;
      }
      return { candidate, cost: cost + candidate.cost, before: row[from]!, link: free ? null : link };
    });
  }

  const states: State[] = [];
  for (let state: State | null = row.reduce((p, q) => (q.cost < p.cost ? q : p)); state; state = state.before) states.push(state);
  states.reverse();
  const line: Sample[] = [];
  let jumps = 0;
  const add = (x: number, z: number, tags: Tags): void => {
    const last = line.at(-1);
    if (!last || Math.hypot(x - last.x, z - last.z) > 0.05) line.push({ x, z, tags });
  };
  for (const { candidate, link } of states) {
    if (link === null) jumps++;
    for (const { node: at, tags } of link ?? []) add(...places[at]!, tags ?? line.at(-1)?.tags ?? {});
    add(candidate.x, candidate.z, candidate.segment?.tags ?? {});
  }
  // Kleine Haken (hin und zurück auf demselben Weg) fallen weg: Dort hat nur das GPS gewackelt.
  for (let i = 1; i < line.length - 1; ) {
    const [a, b, c] = [line[i - 1]!, line[i]!, line[i + 1]!];
    const [ux, uz, vx, vz] = [b.x - a.x, b.z - a.z, c.x - b.x, c.z - b.z];
    const [one, two] = [Math.hypot(ux, uz), Math.hypot(vx, vz)];
    if ((ux * vx + uz * vz) / (one * two) < -0.8 && Math.min(one, two) < STRAY) {
      line.splice(i, 1);
      if (Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.z - line[i - 1]!.z) < 0.05 && i < line.length - 1) line.splice(i, 1);
      i = Math.max(1, i - 1);
    } else i++;
  }
  return { line, jumps };
}

/** Gleichmäßig abgetastet, etwa alle step m. Runden enden vor dem Startpunkt, offene Linien mit dem letzten Punkt. */
function resample(points: readonly Sample[], step: number, loop: boolean): { samples: Sample[]; step: number } {
  const all = loop ? [...points, points[0]!] : points;
  const sizes = all.map((point, i) => (i === 0 ? 0 : Math.hypot(point.x - all[i - 1]!.x, point.z - all[i - 1]!.z)));
  const total = sizes.reduce((sum, size) => sum + size, 0);
  const count = Math.max(2, Math.round(total / step));
  const samples: Sample[] = [];
  let [i, start] = [1, 0];
  for (let k = 0; k < (loop ? count : count + 1); k++) {
    const at = (k / count) * total;
    while (i < all.length - 1 && start + sizes[i]! < at) start += sizes[i++]!;
    const [a, b] = [all[i - 1]!, all[i]!];
    const t = clamp((at - start) / (sizes[i]! || 1), 0, 1);
    samples.push({ x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t, tags: b.tags });
  }
  return { samples, step: total / count };
}

/** Weiche Linie ohne Falten, auf Straßen rechts der Mitte, mit Abstand zu Häusern und Mauern. */
function soften(line: readonly Sample[], loop: boolean, obstacles: readonly Thing[]): { samples: Sample[]; step: number } {
  const smoothed = (samples: readonly Sample[], sigma: number): Sample[] => {
    const xs = gauss(samples.map(({ x }) => x), sigma, loop);
    const zs = gauss(samples.map(({ z }) => z), sigma, loop);
    return samples.map((sample, i) => ({ ...sample, x: xs[i]!, z: zs[i]! }));
  };
  let { samples } = resample(line, STEP, loop);
  const lane = gauss(samples.map(({ tags }) => (DRIVE.includes(tags['highway'] ?? '') ? Math.max(0, widthOf(tags) / 2 - 1.3) : 0)), 5, loop);
  samples = smoothed(samples, 2.2);
  const count = samples.length;
  samples = samples.map((sample, i) => {
    const [a, b] = loop ? [samples[(i + count - 1) % count]!, samples[(i + 1) % count]!] : [samples[Math.max(0, i - 1)]!, samples[Math.min(count - 1, i + 1)]!];
    const [dx, dz] = [b.x - a.x, b.z - a.z];
    const size = Math.hypot(dx, dz) || 1;
    return { ...sample, x: sample.x - (dz / size) * lane[i]!, z: sample.z + (dx / size) * lane[i]! };
  });
  samples = resample(samples, 1, loop).samples;
  for (let pass = 0; pass < 2; pass++) samples = resample(smoothed(samples, 3.2), 1, loop).samples;
  if (obstacles.length > 0) samples = keepClear(samples, obstacles, loop);
  const result = resample(samples, STEP, loop);
  if (loop) result.samples.push(result.samples[0]!);
  return result;
}

/** Linienmeter je Streckenpunkt: der Reihe nach das nächste Stück der Linie, danach geglättet und immer vorwärts. */
function align({ xs, zs }: Pick<TrackData, 'xs' | 'zs'>, samples: readonly Sample[], step: number): { along: Float64Array; offsets: number[] } {
  const count = xs.length - 1;
  const total = (samples.length - 1) * step;
  const raw = new Float64Array(count + 1);
  const offsets: number[] = [];
  let at = 0;
  for (let k = 0; k <= count; k++) {
    let [best, where, away] = [Infinity, at, Infinity];
    for (const [back, ahead] of [[10, 45], [40, 160]] as const) {
      for (let i = Math.max(0, at - back); i < Math.min(samples.length, at + ahead); i++) {
        const distance = Math.hypot(samples[i]!.x - xs[k]!, samples[i]!.z - zs[k]!);
        const cost = distance + Math.abs(i - at) * 0.05;
        if (cost < best) [best, where, away] = [cost, i, distance];
      }
      if (away < LOST) break;
    }
    at = where;
    raw[k] = at * step;
    offsets.push(away);
  }
  // Nur die Abweichung vom gleichmäßigen Verlauf wird geglättet; Start und Ziel bleiben fest.
  raw[0] = 0;
  raw[count] = total;
  const rest = gauss(raw.map((value, k) => value - (k / count) * total), 6);
  const [first, last] = [rest[0]!, rest[count]!];
  const along = rest.map((value, k) => value - first - (last - first) * (k / count) + (k / count) * total);
  const least = (total / count) * 0.25;
  for (let k = 1; k <= count; k++) along[k] = Math.max(along[k]!, along[k - 1]! + least);
  const scale = total / along[count]!;
  return { along: along.map((value) => value * scale), offsets };
}

/** Kommt die Tour zweimal vorbei, gilt dort eine Höhe: Der Boden kann nur eine haben. Die Fahrbahn gleicht sich davor und danach an. */
function settleHeights(points: PathPoint[], step: number): number {
  const bins = new Bins<number>(16);
  points.forEach(({ x, z }, i) => bins.put([x, z, x, z], i));
  const apart = 60 / step;
  let most = 0;
  for (let pass = 0; pass < 3; pass++) {
    const wanted = points.map((point, i): number => {
      let [sum, weight] = [0, 0];
      for (const other of bins.within([point.x - 10, point.z - 10, point.x + 10, point.z + 10])) {
        const two = points[other]!;
        const between = Math.abs(other - i);
        if (Math.min(between, points.length - 1 - between) < apart || two.bridge !== point.bridge) continue;
        const away = Math.hypot(two.x - point.x, two.z - point.z);
        if (away > 10) continue;
        const share = 1 - away / 10;
        sum += two.y * share;
        weight += share;
      }
      return weight > 0 ? (sum / weight - point.y) / 2 : 0;
    });
    if (wanted.every((value) => Math.abs(value) < 0.01)) break;
    // Läuft über rund 80 m aus; wo ein Wert feststeht, gilt er ganz.
    const known = Float64Array.from(wanted, (value) => (value === 0 ? 0 : 1));
    const [top, bottom] = [gauss(wanted, 40 / step), gauss(known, 40 / step)];
    for (const [i, point] of points.entries()) {
      const by = known[i] ? wanted[i]! : bottom[i]! > 1e-6 ? (top[i]! / bottom[i]!) * Math.min(1, bottom[i]! * 2) : 0;
      point.y += by;
    }
    const calm = gauss(points.map(({ y }) => y), 6 / step);
    points.forEach((point, i) => (point.y = calm[i]!));
    most = Math.max(most, ...wanted.map(Math.abs));
  }
  return most;
}

/** So hoch liegt eine Brücke der Tour mindestens über ihrem eigenen Weg darunter, m, und so steil steigt sie höchstens dorthin. */
const [ABOVE, RAMP] = [4.6, 0.07] as const;

/** Kreuzt sich die Tour auf einer Brücke selbst, kennt das GPS den Höhenunterschied oft nicht: Dann steigt die Brücke mit ihren Rampen. */
function liftBridges(points: PathPoint[], step: number): void {
  const bins = new Bins<number>(16);
  points.forEach(({ x, z, bridge }, i) => bridge || bins.put([x, z, x, z], i));
  const extra = new Float64Array(points.length);
  for (let from = 0; from < points.length; from++) {
    if (!points[from]!.bridge) continue;
    let to = from;
    while (points[to + 1]?.bridge) to++;
    let missing = 0;
    for (let i = from; i <= to; i++) {
      const { x, y, z } = points[i]!;
      for (const other of bins.within([x - 3, z - 3, x + 3, z + 3])) {
        if (other >= from - 20 / step && other <= to + 20 / step) continue;
        const under = points[other]!;
        if (Math.hypot(under.x - x, under.z - z) < 3) missing = Math.max(missing, under.y + ABOVE - y);
      }
    }
    if (missing > 0) {
      const ramp = Math.ceil((missing * 1.5) / RAMP / step);
      for (let i = Math.max(0, from - ramp); i <= Math.min(points.length - 1, to + ramp); i++) extra[i] = Math.max(extra[i]!, missing * (1 - smooth(0, ramp, Math.max(from - i, i - to, 0))));
    }
    from = to;
  }
  points.forEach((point, i) => (point.y += extra[i]!));
}

/**
 * Kräftig geglättete Höhen der Fahrbahn, sigma in Schritten: Anstiege bleiben spürbar, Unruhe der Datei verschwindet. Drängt
 * sich ein langes Stück GPS auf ein kurzes Stück Weg, würden seine Höhen sonst zur Welle. Enden laufen in ihrer Richtung weiter.
 */
function calmed(raw: readonly number[], sigma: number, loop: boolean, steepest: number): Float64Array {
  const count = raw.length;
  const pad = Math.ceil(sigma * 3);
  const last = count - 1;
  const wide = Array.from({ length: count + pad * 2 }, (_, k) => {
    const i = k - pad;
    if (loop) return raw[((i % last) + last) % last]!;
    return i < 0 ? 2 * raw[0]! - raw[Math.min(last, -i)]! : i > last ? 2 * raw[last]! - raw[Math.max(0, 2 * last - i)]! : raw[i]!;
  });
  return gauss(limitSlope(wide, steepest), sigma).slice(pad, pad + count);
}

/** obstacles = Häuser und Mauern neben der Tour (besideTrack). */
export function buildPath(track: TrackData, things: readonly Thing[], obstacles: readonly Thing[] = []): MatchResult {
  const course = new Track(track);
  const { loop } = track;
  const free: Sample[] = track.xs.map((x, i) => ({ x, z: track.zs[i]!, tags: {} }));
  const lay = (line: Sample[]) => {
    // Auf Runden gehören Anfang und Ende zusammen; liegen sie weit auseinander, schließt ein gerades Stück die Lücke.
    const open = loop && line.length > 3 && Math.hypot(line[0]!.x - line.at(-1)!.x, line[0]!.z - line.at(-1)!.z) < 0.05 ? line.slice(0, -1) : line;
    const soft = soften(open, loop, obstacles);
    return { ...soft, ...align(track, soft.samples, soft.step) };
  };
  let { line, jumps } = match(track, things);
  let laid = line.length > 2 ? lay(line) : null;
  const most = (values: readonly number[], share: number): number => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * share))]!;
  const stretch = laid ? ((laid.samples.length - 1) * laid.step) / track.length : 0;
  if (!laid || most(laid.offsets, 0.95) > LOST || stretch < 0.8 || stretch > 1.25) {
    // Die Karte passt nicht: Dann gilt der aufgezeichnete Verlauf.
    [line, jumps] = [free, track.xs.length];
    laid = lay(line);
  }
  const { samples, step, along, offsets } = laid;
  const spacing = track.length / (track.xs.length - 1);
  let k = 0;
  /** Streckenmeter je Punkt. */
  const places: number[] = [];
  const points = samples.map(({ x, z, tags }, i): PathPoint => {
    const at = i * step;
    while (k < along.length - 2 && along[k + 1]! < at) k++;
    const t = clamp((at - along[k]!) / (along[k + 1]! - along[k]! || 1), 0, 1);
    places.push(Math.min(track.length, (k + t) * spacing));
    return { x, z, y: course.heightAt(places.at(-1)!), bridge: yes(tags['bridge']), tunnel: yes(tags['tunnel']) && tags['tunnel'] !== 'building_passage', way: tags['highway'] ?? 'frei' };
  });
  if (loop) points.at(-1)!.y = points[0]!.y;
  const before = points.map(({ y }) => y);
  const calm = calmed(before, CALM / step, loop, MAX_GRADE * step);
  // Wo viele Meter der Tour auf wenigen der Karte liegen (Umweg, Schlenker, Pause), drängen sich ihre Höhen: dort noch ruhiger.
  const rate = gauss(points.map((_, i) => ((places[Math.min(points.length - 1, i + 1)]! - places[Math.max(0, i - 1)]!) / 2 / step)), (CALM * 2) / step, loop);
  const calmer = calmed(before, (CALM * 3) / step, loop, MAX_GRADE * step);
  calm.forEach((y, i) => (points[i]!.y = y + (calmer[i]! - y) * smooth(1.25, 1.8, rate[i]!)));
  settleHeights(points, step);
  liftBridges(points, step);
  if (loop) {
    const seam = (points[0]!.y + points.at(-1)!.y) / 2;
    const reach = Math.min(30, points.length >> 1);
    const [first, last] = [seam - points[0]!.y, seam - points.at(-1)!.y];
    for (let i = 0; i < reach; i++) {
      points[i]!.y += first * (1 - i / reach);
      points[points.length - 1 - i]!.y += last * (1 - i / reach);
    }
  }
  const heightGap = points.reduce((sum, { y }, i) => Math.max(sum, Math.abs(y - before[i]!)), 0);
  return { points, step, along, jumps, offsets: [most(offsets, 0.5), most(offsets, 0.95)], heightGap };
}

/** covered: je Punkt 1 = im Tunnel. */
export const toPathData = ({ points, step, along }: MatchResult, covered: Uint8Array): PathData => ({
  step,
  xs: Float64Array.from(points, ({ x }) => x),
  ys: Float64Array.from(points, ({ y }) => y),
  zs: Float64Array.from(points, ({ z }) => z),
  bridge: Uint8Array.from(points, ({ bridge }, i) => (bridge ? 1 : covered[i] ? 2 : 0)),
  along,
});

/** Schnelle Suche nach der nächsten Stelle der Tour. */
export class PathIndex {
  private readonly bins = new Map<number, number[]>();
  /** Jeder zwölfte Punkt genügt für grobe Abstände. */
  private readonly rough = new Bins<number>(256);
  /** Liegt höchstens acht Punkte weiter eine Brücke? */
  readonly nearBridge: Uint8Array;
  /** Die Linie von oben. */
  readonly line: readonly Point2[];

  private readonly xs: Float64Array;
  private readonly zs: Float64Array;
  private readonly over: Uint8Array;

  constructor(readonly points: readonly PathPoint[]) {
    this.line = points.map(({ x, z }): Point2 => [x, z]);
    this.xs = Float64Array.from(points, ({ x }) => x);
    this.zs = Float64Array.from(points, ({ z }) => z);
    this.over = Uint8Array.from(points, ({ bridge }) => (bridge ? 1 : 0));
    points.forEach(({ x, z }, i) => {
      const key = cellKey(Math.floor(x / 40), Math.floor(z / 40));
      const list = this.bins.get(key);
      if (list) list.push(i);
      else this.bins.set(key, [i]);
      if (i % 12 === 0 || i === points.length - 1) this.rough.put([x, z, x, z], i);
    });
    this.nearBridge = Uint8Array.from(points, (_, i) => {
      for (let k = Math.max(0, i - 8); k < Math.min(points.length, i + 8); k++) if (points[k]!.bridge) return 1;
      return 0;
    });
  }

  /** Punkte in der Rasterzelle von 40 m. */
  bin(column: number, row: number): readonly number[] {
    return this.bins.get(cellKey(column, row)) ?? NONE;
  }

  /** Punkte der Linie in dieser Fläche. Tunnel (covered) zählen nicht, Brücken nur mit bridges. */
  through(rings: readonly (readonly Point2[])[], covered: Uint8Array, bridges = false): number[] {
    const found: number[] = [];
    const box = boxOf(rings[0]!);
    for (let c = Math.floor(box[0] / 40); c <= Math.floor(box[2] / 40); c++) {
      for (let r = Math.floor(box[1] / 40); r <= Math.floor(box[3] / 40); r++) {
        for (const i of this.bin(c, r)) {
          const [x, z] = this.line[i]!;
          if (x > box[0] && x < box[2] && z > box[1] && z < box[3] && (bridges || !this.over[i]) && !covered[i] && inside(rings, x, z)) found.push(i);
        }
      }
    }
    return found;
  }

  /** Nächster Punkt näher als most; bridge = nur auf Brücken (true) oder nur am Boden (false). best -1 = keiner. */
  nearest(x: number, z: number, most: number, bridge: boolean | null = null): { best: number; away: number } {
    const { xs, zs, over } = this;
    let best = -1;
    let away = most * most;
    const wanted = bridge === null ? -1 : bridge ? 1 : 0;
    const [x0, x1, z0, z1] = [Math.floor((x - most) / 40), Math.floor((x + most) / 40), Math.floor((z - most) / 40), Math.floor((z + most) / 40)];
    for (let column = x0; column <= x1; column++) {
      for (let row = z0; row <= z1; row++) {
        const bin = this.bins.get(cellKey(column, row));
        if (!bin) continue;
        for (let k = 0; k < bin.length; k++) {
          const i = bin[k]!;
          const d = (xs[i]! - x) ** 2 + (zs[i]! - z) ** 2;
          if (d < away && (wanted < 0 || over[i] === wanted)) {
            best = i;
            away = d;
          }
        }
      }
    }
    return { best, away: Math.sqrt(away) };
  }

  /** Höhe der Fahrbahn neben einem Ort, zwischen den Punkten gemittelt: Vom nächsten Punkt genommen, wäre der Boden eine Treppe. */
  heightNear(x: number, z: number, best: number): number {
    const { xs, zs, points } = this;
    const own = points[best]!;
    let [least, height] = [Infinity, own.y];
    for (const other of [best - 1, best + 1]) {
      const next = points[other];
      if (!next || next.bridge !== own.bridge) continue;
      const [dx, dz] = [xs[other]! - xs[best]!, zs[other]! - zs[best]!];
      const t = clamp(((x - xs[best]!) * dx + (z - zs[best]!) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      const away = (xs[best]! + dx * t - x) ** 2 + (zs[best]! + dz * t - z) ** 2;
      if (away < least) [least, height] = [away, own.y + (next.y - own.y) * t];
    }
    return height;
  }

  /** Grober Abstand zur Tour für alle Orte in einem Rechteck; weiter als most zählt als unendlich. */
  roughIn(box: readonly [number, number, number, number], most: number): (x: number, z: number) => number {
    const near = Float64Array.from([...this.rough.within([box[0] - most, box[1] - most, box[2] + most, box[3] + most])].flatMap((i) => [this.xs[i]!, this.zs[i]!]));
    return (x, z) => {
      let away = Infinity;
      for (let i = 0; i < near.length; i += 2) {
        const d = (near[i]! - x) ** 2 + (near[i + 1]! - z) ** 2;
        if (d < away) away = d;
      }
      return Math.sqrt(away);
    };
  }
}

const NONE: readonly number[] = [];

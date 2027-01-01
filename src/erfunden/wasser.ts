import type { Track } from '../ride/route';
import { noise, smoothstep } from '../scene/random';
import { streamBend } from './gelaende';

/** Wasser neben der Straße: Uferlinie, Spiegel und Breite. */
export interface Lake {
  from: number;
  to: number;
  face: -1 | 1;
  level: number;
  /** Abstand des fernen Ufers von der Straße, m. */
  width: number;
}

/** Bach oder Fluss, den die Straße auf einer Brücke kreuzt. */
export interface Stream {
  at: number;
  level: number;
}

/** Abstand des nahen Ufers von der Straßenmitte, m. */
const SHORE = 30;
/** Über einem Spiegel steigt und fällt die Straße höchstens so weit, sonst wird daraus ein zweiter See. */
const RISE = 5;
const SHORTEST = 110;
/** Steiler ist es kein Flusstal mehr: Dann bleibt nur das unterste Wasser, keine Treppe aus Seen. */
const VALLEY = 0.015;
/** Land zwischen zwei Seen mit verschiedenem Spiegel, m. */
const GAP = 140;
/** So weit neben der Straße endet ein Bach, m. */
export const STREAM_REACH = 150;
/** Wasserspiegel unter der Fahrbahn der Brücke, m. */
const BELOW_BRIDGE = 2.2;
/** Steiler als das stünde das Wasser an einem Ende der Brücke auf der Straße. */
const BRIDGE_GRADE = 0.07;
/** Rund um Start und Ziel stehen Tor und Zuschauer, m. */
const QUIET = 130;
const BUCKET = 240;
/** So weit längs der Straße formt ein Gewässer das Land, m. */
const SPREAD = 200;

/** Gewässer entlang einer Strecke mit echter Umgebung. Lage in Streckenmetern und Abstand, wie alles an diesen Strecken. */
export class Waters {
  readonly lakes: Lake[] = [];
  readonly streams: Stream[] = [];
  private readonly buckets = new Map<number, { lakes: Lake[]; streams: Stream[] }>();

  constructor(private readonly track: Track) {
    const { surroundings } = track.data;
    if (!surroundings) return;
    for (const spot of surroundings.spots) if (spot.kind === 'bruecke') this.addStream(spot.along);
    for (const [face, sections] of [[-1, track.leftSections], [1, track.sections]] as const) {
      for (const [index, { kind, from }] of sections.entries()) if (kind === 'ufer') this.addLakes(from, sections[index + 1]?.from ?? track.length, face);
    }
    for (const lake of this.lakes) for (const bucket of this.bucketsOf(lake.from, lake.to)) bucket.lakes.push(lake);
    for (const stream of this.streams) for (const bucket of this.bucketsOf(stream.at, stream.at)) bucket.streams.push(stream);
  }

  get none(): boolean {
    return this.lakes.length === 0 && this.streams.length === 0;
  }

  /** Was an diesem Streckenmeter in der Nähe liegt. */
  around(along: number): { lakes: readonly Lake[]; streams: readonly Stream[] } | null {
    return this.buckets.size === 0 ? null : (this.buckets.get(Math.floor(this.lap(along) / BUCKET)) ?? null);
  }

  /** Brücke näher als reach. */
  bridgeNear(along: number, reach: number): boolean {
    const at = this.lap(along);
    return this.around(along)?.streams.some((stream) => Math.abs(stream.at - at) < reach) ?? false;
  }

  /**
   * Formt trockenes Land zu Ufer und Grund. along = nächster Punkt der Straße, here = Punkt der Straße mit demselben x.
   * Weiter draußen zählt here, denn along springt dort in Kurven.
   */
  shape(dry: number, along: number, here: number, side: number, road: number): { height: number; wet: number; level: number } {
    let [height, wet, level] = [dry, 0, -Infinity];
    const near = this.around(here);
    if (!near) return { height, wet, level };
    const at = this.lap(here);
    for (const lake of near.lakes) {
      if (Math.sign(side) !== lake.face) continue;
      const inside = insideOf(lake, at, road);
      if (inside < -SPREAD) continue;
      // Rundum liegt das Ufer über dem Wasser, sonst schwebte der Rand der Wasserfläche frei. Flach ist es, damit man den See sieht.
      const bank = smoothstep(-60, -25, inside) * smoothstep(5, 12, road);
      height += (Math.max(height, lake.level + 1.1) - height) * bank;
      const flat = smoothstep(-130, -18, inside) * smoothstep(6, 24, road);
      height += (Math.min(height, lake.level + 1.3) - height) * flat;
      const deep = smoothstep(-9, 14, inside);
      height += (Math.min(height, lake.level - 2.4) - height) * deep;
      if (deep > wet) [wet, level] = [deep, lake.level];
    }
    for (const stream of near.streams) {
      const off = Math.abs(this.across(stream, along, here, side, road));
      if (off > 90 || road > STREAM_REACH + 40) continue;
      const valley = (1 - smoothstep(10, 75, off)) * (1 - smoothstep(STREAM_REACH - 40, STREAM_REACH + 40, road)) * smoothstep(6, 26, road);
      height += (Math.min(height, stream.level + 1.3 + Math.max(0, off - 12) * 0.22) - height) * valley;
      const bank = (1 - smoothstep(20, 40, off)) * smoothstep(5, 12, road) * (1 - smoothstep(STREAM_REACH + 5, STREAM_REACH + 35, road));
      height += (Math.max(height, stream.level + 1.1) - height) * bank;
      const bed = (1 - smoothstep(4, 10.5, off)) * (1 - smoothstep(STREAM_REACH - 30, STREAM_REACH - 5, road));
      height += (stream.level - 1.2 - height) * bed;
      if (bed > wet) [wet, level] = [bed, stream.level];
    }
    return { height, wet, level };
  }

  /** Abstand zur Bachmitte, in Fahrtrichtung positiv. Unter der Brücke läuft der Bach quer zur Straße, weiter draußen quer zur Hauptrichtung. */
  across(stream: Stream, along: number, here: number, side: number, road: number): number {
    return this.lap(along) + (here - along) * smoothstep(20, 60, road) - stream.at - streamBend(side);
  }

  private lap(along: number): number {
    const { loop, length } = this.track;
    return loop ? along - Math.floor(along / length) * length : along;
  }

  private *bucketsOf(from: number, to: number): Generator<{ lakes: Lake[]; streams: Stream[] }> {
    for (let key = Math.floor((from - SPREAD) / BUCKET); key <= Math.floor((to + SPREAD) / BUCKET); key++) {
      let bucket = this.buckets.get(key);
      if (!bucket) this.buckets.set(key, (bucket = { lakes: [], streams: [] }));
      yield bucket;
    }
  }

  private addStream(along: number): void {
    // Die Kilometertafel soll nicht im Bach stehen.
    const beyond = along - Math.round(along / 1000) * 1000;
    const at = Math.abs(beyond) < 20 ? along + (beyond < 0 ? -20 : 20) - beyond : along;
    if (at < QUIET || at > this.track.length - QUIET || (this.streams.at(-1)?.at ?? -Infinity) > at - GAP) return;
    if ([-15, 0, 15].some((off) => Math.abs(this.track.gradeAt(at + off)) > BRIDGE_GRADE)) return;
    this.streams.push({ at, level: this.track.heightAt(at) - BELOW_BRIDGE });
  }

  /** Teilt ein Ufer dort, wo die Straße zu weit steigt oder ein Bach kreuzt. */
  private addLakes(start: number, end: number, face: -1 | 1): void {
    const { track } = this;
    const last = Math.min(end, track.length - QUIET);
    const found: Lake[] = [];
    for (let from = Math.max(start, QUIET); from < last - SHORTEST; ) {
      let to = from;
      let [low, high] = [Infinity, -Infinity];
      const bridge = this.streams.find(({ at }) => at > from - GAP && at < last + GAP);
      if (bridge && bridge.at - GAP < from + SHORTEST) {
        from = bridge.at + GAP;
        continue;
      }
      const stop = bridge ? Math.min(last, bridge.at - GAP) : last;
      while (to < stop) {
        const height = track.heightAt(to);
        if (Math.max(high, height) - Math.min(low, height) > RISE) break;
        [low, high] = [Math.min(low, height), Math.max(high, height)];
        to += 10;
      }
      to = Math.min(to, stop);
      if (to - from >= SHORTEST) found.push({ from, to, face, level: low - 2, width: Math.min(150, Math.max(75, SHORE + (to - from) * 0.3)) });
      from = to + GAP;
    }
    const levels = found.map(({ level }) => level);
    const lowest = Math.min(...levels);
    const river = Math.max(...levels) - lowest < (end - start) * VALLEY;
    this.lakes.push(...found.filter(({ level }) => river || level - lowest < 3));
  }
}

/** Meter hinter der Uferlinie, an Land negativ. */
function insideOf({ from, to, width }: Lake, at: number, road: number): number {
  const far = width * (0.82 + 0.36 * noise(at * 0.013, from * 0.01)) - road;
  const end = Math.min(at - from, to - at);
  // Runde Ecken am fernen Ufer
  const round = Math.min(50, width - SHORE);
  const outer = end < round && far < round ? round - Math.hypot(round - end, round - far) : Math.min(end, far);
  return Math.min(outer, road - SHORE);
}

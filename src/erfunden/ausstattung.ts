import type { Route } from '../ride/route';
import { Track } from '../ride/route';
import { spanAt, type SectionKind, type SectionSpan } from '../ride/sections';
import type { Bau, House } from '../real/types';
import { createRandom } from '../scene/random';
import { FJELL_SPANS } from './bewuchs';
import { BRIDGE_AT } from './fjell';
import { firstFrom, placesOf, type Arm, type Home } from './orte';

/*
 * Was an einer erfundenen Strecke steht: Häuser, Zäune, Tiere, Tafeln. Alles nach Streckenmetern einer Runde und Abstand zur
 * Straße, rechts positiv. Hängt nur an der Strecke, nie am Zufall des Augenblicks: Ein Block sieht immer gleich aus.
 */

/** Haus an der Strecke; style und levels wie in House. */
export interface Haus extends Omit<Home, 'kind'> {
  style: House['style'];
  levels: number;
  /** Höhe je Stockwerk, m. */
  high: number;
  type: string;
}
/** Ding an der Strecke. turn = Blickrichtung zur Fahrtrichtung, 0 = voraus, im Uhrzeigersinn, rad. clear = so weit wächst kein Baum, m. */
export interface Ding { along: number; side: number; art: Exclude<Bau['art'], 'zaun'>; turn: number; clear: number; size?: number; text?: string }
/** Zaun parallel zur Straße. */
export interface Zaun { along: number; to: number; side: number; white: boolean }

export interface Ausstattung {
  /** Landschaft links und rechts, ab Streckenmeter. */
  left: readonly SectionSpan[];
  right: readonly SectionSpan[];
  /** Alle Listen sind nach along geordnet. */
  homes: readonly Haus[];
  dinge: readonly Ding[];
  zaeune: readonly Zaun[];
  /** Laternen: Streckenmeter und Seite. */
  lampen: readonly { along: number; side: number }[];
  arms: readonly Arm[];
}

const FACE = Math.PI / 2;
/** Blick zur Straße. */
const toRoad = (side: number): number => (side > 0 ? -FACE : FACE);
const LAMP = 5;
/** So viele Zuschauer stehen am Start. */
const CROWD = 18;

export const kindAt = (spans: readonly SectionSpan[], along: number): SectionKind => spans[spanAt(spans, along)]!.kind;

class Sammler {
  readonly homes: Haus[] = [];
  readonly dinge: Ding[] = [];
  readonly zaeune: Zaun[] = [];
  readonly lampen: { along: number; side: number }[] = [];
  readonly random = createRandom(4242);

  put(art: Ding['art'], along: number, side: number, clear: number, more: Partial<Ding> = {}): void {
    this.dinge.push({ art, along, side, clear, turn: toRoad(side), ...more });
  }

  /** front = Abstand der Vorderkante von der Straßenmitte. */
  home(along: number, face: number, front: number, width: number, depth: number, more: Partial<Haus> = {}): void {
    const pick = this.random();
    this.homes.push({ along, side: face * (front + depth / 2), turn: toRoad(face), width, depth, pick, style: 'wohnbau', levels: pick < 0.45 ? 1 : 2, high: 2.8, type: 'house', ...more });
  }

  barn(along: number, face: number, front: number): void {
    this.home(along, face, front, 15, 9, { style: 'schuppen', levels: 1, high: 5 });
  }

  church(along: number, face: number, front: number): void {
    this.home(along, face, front, 9, 17, { style: 'kirche', levels: 1, high: 7.5, type: 'church' });
    this.homes.push({ ...this.homes.at(-1)!, along: along + 7.4, side: face * (front + 3), width: 5.4, depth: 5.4, levels: 3, high: 4.8, type: 'turm' });
  }

  /** Tor, Zuschauer und Fahnen. */
  gate(along: number, title: string, from: number): void {
    this.put('tor', along, 0, 0, { turn: 0, text: title });
    for (let i = 0; i < CROWD; i++) {
      const place = from + 3 + (i / CROWD) * 56 + this.random() * 1.6;
      this.put('mensch', place, (i % 3 === 0 ? -1 : 1) * (6.6 + this.random() * 1.6), 0.5, { size: 0.92 + this.random() * 0.14 });
    }
    for (const [i, at] of [18, 26, 34, 42].entries()) for (const face of [-1, 1]) this.put('fahne', from + at + (face > 0 ? 4 : 0), face * 5.6, 0.8, { size: i });
  }

  bales(along: number, side: number, count: number): void {
    for (let i = 0; i < count; i++) this.put('ballen', along + i * 14 + this.random() * 6, side + Math.sign(side) * this.random() * 14, 1.5, { turn: this.random() * 3 });
  }

  herd(art: 'schaf' | 'kuh', along: number, face: number, count: number, long: number): void {
    for (let i = 0; i < count; i++) this.put(art, along + this.random() * long, face * (12 + this.random() * 20), 1.2, { turn: this.random() * 6.28, size: 0.9 + this.random() * 0.2 });
  }

  rocks(from: number, to: number, every: number): void {
    for (let at = from; at < to; at += every * (0.5 + this.random())) {
      const near = this.random();
      this.put('fels', at, (this.random() < 0.5 ? -1 : 1) * (7 + near * near * 90), 1, { turn: this.random() * 6, size: 0.4 + this.random() ** 3 * (1 + near * 3) });
    }
  }
}

const cache = new WeakMap<Route, Ausstattung>();
export function ausstattungOf(course: Route): Ausstattung {
  let found = cache.get(course);
  if (!found) cache.set(course, (found = course instanceof Track ? strecke(course) : fjell(course)));
  return found;
}

function ordered(all: Sammler, left: readonly SectionSpan[], right: readonly SectionSpan[], arms: readonly Arm[]): Ausstattung {
  for (const list of [all.homes, all.dinge, all.zaeune, all.lampen]) list.sort((a: { along: number }, b: { along: number }) => a.along - b.along);
  return { left, right, homes: all.homes, dinge: all.dinge, zaeune: all.zaeune, lampen: all.lampen, arms };
}

function fjell(course: Route): Ausstattung {
  const all = new Sammler();
  all.gate(12, course.name, 0);
  for (const [along, side, width, depth, levels] of [
    [84, 18, 8, 7, 1], [112, -21, 9, 7, 1], [150, 20, 10, 7, 2], [182, -18, 8, 7, 1], [262, 19, 9, 7, 1], [302, -20, 10, 7, 2], [342, 19, 9, 7, 2], [742, -40, 9, 7, 1], [1420, 24, 7, 6, 1], [2415, 22, 9, 7, 1],
    [3480, -24, 8, 6, 1], [4120, -22, 9, 7, 1], [4604, 22, 9, 7, 1], [4990, -22, 9, 7, 2], [5060, 20, 8, 7, 1], [5110, -20, 9, 7, 1],
  ] as const) all.home(along, Math.sign(side), Math.abs(side) - depth / 2, width, depth, { levels });
  for (const [along, side] of [[384, 24], [700, -46], [4560, 25]] as const) all.barn(along, Math.sign(side), Math.abs(side) - 4.5);
  all.church(222, -1, 17);
  for (const [along, to, side, white] of [[70, 205, -7, true], [244, 330, -7, true], [70, 330, 7, true], [462, 676, -8.6, false], [764, 916, -8.6, false], [462, 916, 8.6, false], [4640, 4900, 8.6, false]] as const) all.zaeune.push({ along, to, side, white });
  for (let along = 70, i = 0; along < 345; along += 38, i++) all.lampen.push({ along, side: i % 2 ? LAMP : -LAMP });
  for (const [along, side, count] of [[520, 24, 4], [812, -24, 3], [4700, 26, 3]] as const) all.bales(along, side, count);
  all.herd('schaf', 600, 1, 8, 75);
  all.herd('schaf', 600, -1, 8, 75);
  all.herd('schaf', 4790, 1, 10, 90);
  for (const [along, side] of [[1130, 9.5], [1345, -10], [1610, 9.5], [3020, 9.5]] as const) all.put('stamm', along, side, 4);
  for (const [along, text] of [[985, 'Bergwald'], [2290, 'Hochfläche 65 m'], [4150, 'Seeufer']] as const) all.put('tafel', along, 5.6, 1.5, { turn: Math.PI, text });
  for (const [along, side] of [[1960, -95], [2110, -130], [2270, -100], [2440, -125], [2600, -95]] as const) all.put('windrad', along, side, 6, { turn: 2.4 });
  for (const [along, side, up, size] of [[900, 330, 130, 0], [2900, -260, 95, 1], [4500, 300, 120, 2]] as const) all.put('ballon', along, side, 0, { size, turn: up });
  all.rocks(1820, 2720, 5);
  all.rocks(930, 1800, 24);
  all.rocks(2720, 3300, 16);
  all.put('steg', BRIDGE_AT - 35, 30, 3);
  for (let km = 1; km < course.length / 1000; km++) all.put('tafel', km * 1000, 5.2, 1.2, { turn: Math.PI, text: `${km} km` });
  return ordered(all, FJELL_SPANS, FJELL_SPANS, []);
}

function strecke(track: Track): Ausstattung {
  const all = new Sammler();
  const { length, loop, sections: right, leftSections: left, data: { surroundings } } = track;
  const places = placesOf(track);
  const { random } = all;
  for (const { along, side, turn, width, depth, kind, pick } of places?.homes ?? []) {
    const base = { along, side, turn, width, depth, pick };
    if (kind === 3) {
      all.homes.push({ ...base, style: 'kirche', levels: 1, high: 7.5, type: 'church' });
      // Der Turm steht an der Straßenseite im Schiff.
      all.homes.push({ ...base, style: 'kirche', side: Math.sign(side) * (Math.abs(side) - Math.min(width, depth) / 2 + 2), width: 5.4, depth: 5.4, levels: 3, high: 4.8, type: 'turm' });
    } else if (kind === 2) all.homes.push({ ...base, style: 'schuppen', levels: 1, high: 5, type: 'barn' });
    else if (kind === 4) all.homes.push({ ...base, style: 'halle', levels: 1, high: 6.5, type: 'industrial' });
    else all.homes.push({ ...base, style: 'wohnbau', levels: kind === 5 ? 3 : pick < 0.4 ? 1 : 2, high: 2.8, type: 'house' });
  }
  const mapped = all.homes.map(({ along }) => ({ along })).sort((a, b) => a.along - b.along);
  /** Wo die Karte Häuser kennt, wird keines dazuerfunden. */
  const free = (along: number): boolean => {
    if (!places) return true;
    const by = places.known(along) ? 200 : 30;
    const next = mapped[firstFrom(mapped, along - by)];
    return !next || next.along > along + by;
  };
  const quiet = (along: number): boolean => along < 75 || along > length - 45;
  const add = (along: number, put: () => void): void => { if (!quiet(along) && free(along)) put(); };

  for (const [face, spans] of [[1, right], [-1, left]] as const) {
    for (const [index, { kind, from }] of spans.entries()) {
      const to = spans[index + 1]?.from ?? length;
      const long = to - from;
      // Ohne echte Umgebung gilt ein Abschnitt für beide Seiten: Manches steht dann nur auf einer.
      const main = surroundings !== undefined || (index % 2 === 0) === (face === 1);
      const fence = (white: boolean, side: number, start = 25, end = 25): void => { if (long > 90) all.zaeune.push({ along: Math.max(from + start, 72), to: Math.min(to - end, length - 45), side: face * side, white }); };
      switch (kind) {
        case 'dorf':
        case 'weiler': {
          const church = kind === 'dorf' && main && long > 300 && !surroundings ? from + long * 0.55 : NaN;
          for (let at = from + 40 + random() * 12; at < to - 18; at += (kind === 'dorf' ? 23 : 34) + random() * 9) {
            const front = 10.5 + random() * 4;
            if (Math.abs(at - church) < 26 || random() < 0.12) continue;
            const [width, depth] = [8 + random() * 4, 6.5 + random() * 2];
            add(at, () => all.home(at, face, front, width, depth));
          }
          if (church) add(church, () => all.church(church, face, 14));
          if (!surroundings) fence(true, 7.2, 60, 30);
          for (let at = from + (face > 0 ? 24 : 62); at < to - 10; at += 76) if (!quiet(at)) all.lampen.push({ along: at, side: face * LAMP });
          break;
        }
        case 'felder':
          if (main) fence(false, 8.6);
          all.bales(from + 90, face * 20, 3);
          if (long > 700) all.bales(from + 520, face * 22, 4);
          if (main) add(from + long * 0.45, () => all.barn(from + long * 0.45, face, 32));
          break;
        case 'tal':
        case 'weiden':
          fence(false, 8.6);
          all.herd(kind === 'tal' || index % 2 ? 'kuh' : 'schaf', from + 80, face, 8, Math.min(120, long * 0.5));
          if (long > 500) all.herd('schaf', from + 380, face, 7, 90);
          if (main) for (const [part, width] of [[0.3, 10], [0.36, 0]] as const) add(from + long * part, () => (width ? all.home(from + long * part, face, 15, width, 7.5) : all.barn(from + long * part, face, 20)));
          break;
        case 'blumen':
          if (main) fence(true, 7.6);
          if (main) add(from + long * 0.5, () => all.home(from + long * 0.5, face, 14, 10, 7.5));
          break;
        case 'windpark':
          if (main) for (let at = from + 90, i = 0; at < to - 40; at += 190, i++) all.put('windrad', at, face * (i % 2 ? 135 : 92), 6, { turn: 2.4 });
          break;
        case 'bergwald':
        case 'kiefern':
        case 'eichen':
        case 'birken':
        case 'herbst':
          if (main) for (let at = from + 140; at < to - 40; at += 460) all.put('stamm', at, face * 9.8, 4);
          all.rocks(from, to, kind === 'bergwald' || kind === 'kiefern' ? 30 : 80);
          break;
        case 'geroell':
        case 'pass':
          all.rocks(from, to, 6);
          break;
        default:
      }
    }
  }
  // Einzelne Häuser und Kirchen, die die Karte nur als Ort kennt
  for (const { kind, along, side } of surroundings?.spots ?? []) {
    if (kind === 'bruecke' || places?.known(along) || quiet(along)) continue;
    const face = Math.sign(side) || 1;
    if (kind === 'kirche') all.church(along, face, Math.max(14, Math.abs(side) - 9));
    else if (!['dorf', 'weiler'].includes(kindAt(face < 0 ? left : right, along))) all.home(along, face, Math.max(14, Math.abs(side) - 4), 10, 7.5);
  }
  all.gate(12, track.name, 0);
  if (!loop) all.gate(length, 'Ziel', length - 62);
  for (let km = 1; km * 1000 < length - 60; km++) all.put('tafel', km * 1000, 5.2, 1.2, { turn: Math.PI, text: `${km} km` });
  for (let at = 900, i = 0; at < length; at += 1700, i++) all.put('ballon', at, i % 2 ? -270 : 300, 0, { size: i % 3, turn: 105 + (i % 3) * 14 });
  return ordered(all, left, right, places?.arms ?? []);
}

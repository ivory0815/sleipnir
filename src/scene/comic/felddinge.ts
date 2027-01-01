import { Bins, hash } from '../../real/geometry';
import { BLOCK, type Bau, type Point2, type Point3, type TreeKind } from '../../real/types';
import type { Quality } from '../quality';
import { isGras, isWeg, type Flaeche } from './flur';
import { isTier, type Tier } from './leben';

/*
 * Erfundenes auf Feldern, Wiesen und in Orten: was dort stehen, grasen oder fliegen könnte. Alles hängt nur vom Ort ab, damit
 * dieselbe Strecke immer gleich aussieht, und bleibt im eigenen Block, samt Schatten.
 */

/** Ein Tier oder der Traktor, noch ohne Höhe und Neigung. */
export interface Wesen { art: Tier; x: number; z: number; turn: number; weg: number; pick: number; size?: number; /** Höhe über dem Boden, m. */ up?: number }
export interface Fund { bauten: Bau[]; wesen: Wesen[]; baeume: [x: number, z: number, kind: TreeKind, size: number][] }

/** Eine Stelle der Tour, an der gesucht wird. */
export interface Stelle { nummer: number; x: number; z: number; dirX: number; dirZ: number }
export interface Ort {
  bx: number;
  bz: number;
  /** Etwa alle ABSTAND m, auch aus den Nachbarblöcken. */
  stellen: readonly Stelle[];
  flaeche(x: number, z: number): Flaeche;
  heightAt(x: number, z: number): number;
  /** Abstand zur Fahrlinie, höchstens most. */
  clear(x: number, z: number, most: number): number;
  /** Steht im Umkreis schon etwas: Haus, Baum, Mast? */
  taken(x: number, z: number, by: number): boolean;
  stufe: Quality;
  /** Halbe Fahrbahn, 0 = unbekannt, m. */
  half: number;
}

/** So oft wird am Weg etwas gesucht, m Linie. Zwei Stellen hintereinander dürfen leer ausgehen. */
export const ABSTAND = 96;
/** Rand im Block für Schatten und Ausleger, m. */
const RAND = 7;
/** Raster für Dinge weiter draußen, m, und wie weit draußen. */
const [WEITE, INNEN, AUSSEN] = [84, 48, 250] as const;
/** Raster für Enten, m. */
const TEICH = 44;

type Boden = 'berg' | 'wiese' | 'koppel' | 'feld' | 'stoppeln' | 'acker' | 'wald' | 'park' | 'hof';
const BODEN: Readonly<Record<string, Boden | undefined>> = {
  '': 'wiese', wiese: 'wiese', koppel: 'koppel', mais: 'feld', kartoffeln: 'feld', geroell: 'berg', schnee: 'berg', klee: 'wiese', heide: 'wiese', rasen: 'park', park: 'park', garten: 'park', wald: 'wald', busch: 'wald',
  stoppeln: 'stoppeln', acker: 'acker', brache: 'acker', weizen: 'feld', gerste: 'feld', raps: 'feld', rueben: 'feld', mohn: 'feld', phacelia: 'feld', hof: 'hof', platz: 'hof',
};

/** r = freier Umkreis, flat = erlaubter Höhenunterschied darin, out = Abstand zum Weg, je m. */
interface Vorhaben { r: number; flat: number; out: readonly [number, number]; put(w: Werkstatt, x: number, z: number, turn: number, salt: number): void }

/** Bleiben in der Luft, auf dem Wasser oder auf einer eigens geprüften Bahn. */
const FREI: ReadonlySet<Tier> = new Set<Tier>(['schwarm', 'greif', 'falter', 'ente', 'traktor']);

class Werkstatt implements Fund {
  readonly bauten: Bau[] = [];
  readonly wesen: Wesen[] = [];
  readonly baeume: Fund['baeume'] = [];
  private readonly own = new Bins<readonly [x: number, z: number, r: number]>(32);

  constructor(readonly ort: Ort) {}

  inside(x: number, z: number, by: number): boolean {
    const { bx, bz } = this.ort;
    return x - by > bx * BLOCK && x + by < (bx + 1) * BLOCK && z - by > bz * BLOCK && z + by < (bz + 1) * BLOCK;
  }

  /** Ringsum frei, eben und dieselbe Art Boden? */
  fits(x: number, z: number, r: number, flat: number, same: (name: Flaeche) => boolean): boolean {
    const { ort } = this;
    if (!this.inside(x, z, r + RAND) || !same(ort.flaeche(x, z)) || ort.clear(x, z, r + 3) < r + 2.6 || ort.taken(x, z, r)) return false;
    if ([...this.own.within([x - r, z - r, x + r, z + r])].some(([u, v, by]) => Math.hypot(u - x, v - z) < r + by)) return false;
    const middle = ort.heightAt(x, z);
    for (let i = 0; i < 12; i++) {
      const [u, v] = [x + Math.cos(i * 0.5236) * r, z + Math.sin(i * 0.5236) * r];
      if (!same(ort.flaeche(u, v)) || !same(ort.flaeche((u + x) / 2, (v + z) / 2)) || Math.abs(ort.heightAt(u, v) - middle) > flat) return false;
    }
    return true;
  }

  claim(x: number, z: number, r: number): void {
    this.own.put([x - r, z - r, x + r, z + r], [x, z, r]);
  }

  ding(art: Bau['art'], x: number, z: number, turn: number, size?: number, line?: Point3[]): void {
    this.bauten.push({ art, x, y: this.ort.heightAt(x, z), z, turn, ...(size !== undefined && { size }), ...(line && { line }) });
  }

  tier(art: Tier, x: number, z: number, turn: number, weg: number, pick: number, more: Partial<Wesen> = {}): void {
    let [best, heading] = [weg, turn];
    if (!FREI.has(art)) {
      // Führt der Weg auf die Straße, ins Wasser oder über eine Kuppe, geht es in eine andere Richtung oder weniger weit.
      best = 0;
      for (const by of [0, 0.5, -0.5, 1, -1, 1.5, -1.5]) {
        const long = this.lauf(x, z, turn + by, weg, art === 'voegel');
        if (long > best) [best, heading] = [long, turn + by];
        if (best >= weg * 0.8) break;
      }
    }
    this.wesen.push({ art, x, z, turn: heading, weg: best, pick, ...more });
  }

  /** So weit kommt ein Tier in dieser Richtung, m. */
  private lauf(x: number, z: number, turn: number, weg: number, flies: boolean): number {
    const { ort } = this;
    const [fx, fz] = [Math.sin(turn), Math.cos(turn)];
    const base = ort.heightAt(x, z);
    const rises: number[] = [0];
    let long = 0;
    for (let at = 1; at <= Math.ceil(weg); at++) {
      const [u, v] = [x + fx * at, z + fz * at];
      if (!this.inside(u, v, 0.5) || ort.clear(u, v, ort.half + 3) < ort.half + 2.6 || (!flies && ['haus', 'wasser'].includes(ort.flaeche(u, v)))) break;
      rises.push(ort.heightAt(u, v) - base);
      // Es läuft auf einer Geraden zwischen Anfang und Ende.
      if (flies || rises.every((rise, i) => Math.abs(rise - (rises[at]! * i) / at) < 0.25)) long = at;
    }
    return Math.min(long, weg);
  }

  /** Mehrere Tiere im Umkreis r, jedes mit eigenem Platz. */
  herde(art: Tier, x: number, z: number, r: number, count: number, weg: number, salt: number, look: number | null = null): void {
    const placed: Point2[] = [];
    for (let i = 0; placed.length < count && i < count * 4; i++) {
      const [angle, far] = [hash(salt + i * 3, i) * 6.28, Math.sqrt(hash(i, salt + i * 7)) * (r - weg - 0.5)];
      const [u, v] = [x + Math.cos(angle) * far, z + Math.sin(angle) * far];
      if (placed.some(([a, b]) => Math.hypot(a - u, b - v) < 1.9)) continue;
      placed.push([u, v]);
      // Zur Mitte hin laufen sie, dann bleibt die Herde beisammen.
      const turn = Math.atan2(x - u, z - v) + (hash(i, salt) - 0.5) * 2.4;
      this.tier(art, u, v, turn, weg, look === null ? hash(i * 5, salt + 1) : (look + hash(i * 5, salt + 1) * 0.24) % 1, { size: 0.88 + hash(salt, i * 9) * 0.24 });
    }
  }
}

const around = (count: number, each: (i: number, angle: number) => void): void => { for (let i = 0; i < count; i++) each(i, (i / count) * Math.PI * 2); };

const VORHABEN = {
  kuehe: { r: 13, flat: 2.2, out: [18, 42], put: (w, x, z, _, salt) => w.herde('kuh', x, z, 13, 5 + Math.floor(hash(salt, 2) * 4), 3.5, salt) },
  schafe: { r: 11, flat: 2.4, out: [15, 38], put: (w, x, z, _, salt) => w.herde('schaf', x, z, 11, 7 + Math.floor(hash(salt, 2) * 6), 2.2, salt) },
  /** Koppel mit Zaun ringsum. */
  pferde: { r: 14, flat: 1.8, out: [18, 40], put(w, x, z, _, salt) {
    w.herde('pferd', x, z, 11, 2 + Math.floor(hash(salt, 2) * 3), 4, salt);
    const line: Point3[] = [];
    around(24, (_i, angle) => { const [u, v] = [x + Math.cos(angle) * 13.4, z + Math.sin(angle) * 13.4]; line.push([u, w.ort.heightAt(u, v), v]); });
    w.ding('zaun', x, z, 0, 0, [...line, line[0]!]);
  } },
  storch: { r: 4, flat: 0.8, out: [8, 24], put: (w, x, z, _, salt) => w.herde('storch', x, z, 4, 1 + Math.floor(hash(salt, 2) * 2.4), 1.6, salt) },
  kraehen: { r: 5, flat: 1, out: [7, 18], put: (w, x, z, turn, salt) => { for (let i = 0; i < 9; i++) w.tier('voegel', x + (hash(i, salt) - 0.5) * 8, z + (hash(salt, i * 3) - 0.5) * 8, turn + Math.PI + (hash(i * 7, salt) - 0.5) * 1.6, 12 + hash(i, salt * 3) * 12, (hash(salt, 9) < 0.5 ? 0 : 0.26) + hash(i * 11, salt) * 0.23); } },
  tauben: { r: 2.6, flat: 0.5, out: [4, 14], put: (w, x, z, turn, salt) => { for (let i = 0; i < 6; i++) w.tier('voegel', x + (hash(i, salt) - 0.5) * 4, z + (hash(salt, i * 3) - 0.5) * 4, turn + Math.PI + (hash(i * 7, salt) - 0.5) * 2, 8 + hash(i, salt * 3) * 6, 0.51 + hash(i * 11, salt) * 0.23, { size: 0.8 }); } },
  hase: { r: 3, flat: 0.6, out: [6, 15], put: (w, x, z, turn, salt) => { for (let i = 0; i < 1 + hash(salt, 2) * 2; i++) w.tier('hase', x + i * 1.7, z + (hash(i, salt) - 0.5) * 3, turn + Math.PI + (hash(salt, i) - 0.5) * 1.3, 16 + hash(i, salt) * 8, hash(salt * 3, i)); } },
  rehe: { r: 5, flat: 1.2, out: [22, 60], put: (w, x, z, turn, salt) => { for (let i = 0; i < 2 + hash(salt, 2) * 3; i++) w.tier('reh', x + (hash(i, salt) - 0.5) * 8, z + (hash(salt, i * 3) - 0.5) * 8, turn + Math.PI + (hash(i * 7, salt) - 0.5) * 0.6, 20 + hash(i, salt) * 6, hash(salt * 5, i)); } },
  hochsitz: { r: 2.4, flat: 0.9, out: [11, 48], put: (w, x, z, turn) => w.ding('hochsitz', x, z, turn) },
  vogelscheuche: { r: 1.6, flat: 0.8, out: [6, 17], put: (w, x, z, turn) => w.ding('vogelscheuche', x, z, turn) },
  strohballen: { r: 9, flat: 2, out: [13, 42], put(w, x, z, _, salt) {
    const turn = hash(salt, 4) * 3;
    for (let i = 0; i < 6; i++) { const [u, v] = [x + ((i % 3) - 1) * 6.4 + (hash(i, salt) - 0.5) * 3, z + (i < 3 ? -4 : 4) + (hash(salt, i) - 0.5) * 3]; w.ding('ballen', u, v, turn + (hash(i, salt * 3) - 0.5) * 0.5); }
  } },
  strohstapel: { r: 3.6, flat: 0.7, out: [11, 40], put: (w, x, z, _, salt) => w.ding('strohstapel', x, z, hash(salt, 1) * 6) },
  heuschober: { r: 5, flat: 1, out: [14, 44], put: (w, x, z, turn, salt) => w.ding('heuschober', x, z, turn + (hash(salt, 1) - 0.5) * 0.9) },
  holzstapel: { r: 3.4, flat: 0.8, out: [7, 18], put: (w, x, z, turn, salt) => w.ding(hash(salt, 1) < 0.5 ? 'stamm' : 'scheite', x, z, turn) },
  bank: { r: 1.5, flat: 0.35, out: [3, 9], put: (w, x, z, turn, salt) => w.ding(hash(salt, 1) < 0.65 ? 'bank' : 'tisch', x, z, turn) },
  kuebel: { r: 0.9, flat: 0.3, out: [4, 14], put: (w, x, z, turn) => w.ding('kuebel', x, z, turn) },
  /** Feldgehölz: vorn Büsche, in der Mitte Bäume. */
  gehoelz: { r: 9.5, flat: 4, out: [20, 60], put(w, x, z, _, salt) {
    for (let i = 0; i < 15; i++) {
      const [angle, far] = [i * 2.4, Math.sqrt(i / 15) * 8.5];
      w.baeume.push([x + Math.cos(angle) * far * 1.05, z + Math.sin(angle) * far, i > 9 ? 'bush' : hash(i, salt) < 0.6 ? 'oak' : 'birch', i > 9 ? 0.9 + hash(salt, i) * 0.5 : 1.15 + hash(salt, i) * 0.65]);
    }
  } },
  /** Ein großer alter Baum, oft mit Bank darunter. */
  baum: { r: 6, flat: 1.8, out: [10, 45], put(w, x, z, turn, salt) {
    w.baeume.push([x, z, 'oak', 2.1 + hash(salt, 1) * 0.7]);
    if (hash(salt, 2) < 0.6) w.ding('bank', x + Math.sin(turn) * 2.2, z + Math.cos(turn) * 2.2, turn);
  } },
  hund: { r: 5, flat: 0.9, out: [5, 17], put: (w, x, z, _, salt) => w.herde('hund', x, z, 5, 1 + Math.floor(hash(salt, 2) * 1.6), 3.4, salt) },
  katze: { r: 2.6, flat: 0.6, out: [4, 14], put: (w, x, z, _, salt) => w.herde('katze', x, z, 2.6, 1 + Math.floor(hash(salt, 2) * 1.5), 1.3, salt) },
  huehner: { r: 4.2, flat: 0.8, out: [6, 19], put: (w, x, z, _, salt) => w.herde('huhn', x, z, 4.2, 5 + Math.floor(hash(salt, 2) * 4), 1.1, salt) },
  /** Bahnen über das Feld, quer zum Blick. */
  traktor: { r: 5, flat: 1, out: [16, 60], put: (w, x, z, turn, salt) => bahn(w, x, z, turn, salt) },
} as const satisfies Record<string, Vorhaben>;
type Name = keyof typeof VORHABEN;

/** Lässt den Traktor so weit fahren, wie das Feld reicht und der Boden mitspielt. */
function bahn(w: Werkstatt, x: number, z: number, turn: number, salt: number): boolean {
  const { ort } = w;
  const heading = turn + Math.PI / 2;
  const [fx, fz] = [Math.sin(heading), Math.cos(heading)];
  const here = ort.flaeche(x, z);
  let long = 0;
  for (let next = 6; next <= 110; next += 6) {
    const [u, v] = [x + fx * next, z + fz * next];
    if (!w.fits(u, v, 3.2, 1.6, (name) => name === here)) break;
    long = next;
  }
  // Der Traktor fährt auf einer Geraden: Dazwischen darf der Boden kaum abweichen.
  const [from, slope] = [ort.heightAt(x, z), (at: number): number => (ort.heightAt(x + fx * at, z + fz * at) - ort.heightAt(x, z)) / at];
  while (long >= 24 && Array.from({ length: 8 }, (_, i) => ((i + 1) / 9) * long).some((at) => Math.abs(ort.heightAt(x + fx * at, z + fz * at) - from - slope(long) * at) > 0.3)) long -= 6;
  if (long < 24) return false;
  w.tier('traktor', x, z, heading, long, hash(salt, 3));
  for (let at = 0; at <= long; at += 6) w.claim(x + fx * at, z + fz * at, 3);
  return true;
}

/** Was es wo gibt, nah am Weg und weiter draußen. */
const NAH: Readonly<Record<Boden, readonly Name[]>> = {
  berg: ['schafe', 'kraehen', 'hase', 'rehe'],
  koppel: ['pferde', 'kuehe', 'schafe'],
  wiese: ['kuehe', 'baum', 'schafe', 'storch', 'heuschober', 'pferde', 'hase', 'gehoelz', 'kraehen', 'hochsitz'],
  feld: ['vogelscheuche', 'hochsitz', 'hase', 'baum', 'kraehen'],
  stoppeln: ['strohballen', 'storch', 'strohstapel', 'kraehen', 'traktor', 'hase'],
  acker: ['traktor', 'kraehen', 'storch', 'vogelscheuche', 'hase'],
  wald: ['holzstapel', 'rehe', 'hochsitz'],
  park: ['hund', 'tauben', 'bank', 'katze', 'baum', 'huehner'],
  hof: ['kuebel', 'katze', 'huehner', 'hund', 'tauben'],
};
const FERN: Readonly<Partial<Record<Boden, readonly Name[]>>> = {
  koppel: ['pferde', 'kuehe', 'schafe'],
  wiese: ['gehoelz', 'kuehe', 'baum', 'schafe', 'heuschober', 'pferde', 'gehoelz', 'hochsitz', 'baum'],
  feld: ['hochsitz', 'gehoelz', 'baum'],
  stoppeln: ['strohballen', 'traktor', 'strohstapel', 'strohballen', 'gehoelz'],
  acker: ['traktor', 'gehoelz', 'heuschober', 'baum'],
};

/** Mischt eine Liste je Durchgang neu: Alles kommt gleich oft, aber nie in erkennbarer Folge. */
export function reihe<T>(list: readonly T[], turn: number, salt: number): T {
  const [lap, at] = [Math.floor(turn / list.length), ((turn % list.length) + list.length) % list.length];
  const order = list.map((item, i) => [hash(lap * 31 + salt, i * 7 + 3), item] as const).sort((a, b) => a[0] - b[0]);
  return order[at]![1];
}

/** Grenzt Wald in der Nähe an? Liefert die Richtung dorthin. */
function waldrand({ flaeche }: Ort, x: number, z: number): number | null {
  for (let i = 0; i < 12; i++) if (BODEN[flaeche(x + Math.sin(i * 0.5236) * 20, z + Math.cos(i * 0.5236) * 20)] === 'wald') return i * 0.5236;
  return null;
}

function versuch(w: Werkstatt, name: Name, x: number, z: number, turn: number, salt: number): boolean {
  const plan: Vorhaben = VORHABEN[name];
  const boden = BODEN[w.ort.flaeche(x, z)];
  // Wer am Wald entlangfährt, sieht Rehe davor, nicht zwischen den Bäumen.
  if (!boden || !w.fits(x, z, plan.r, plan.flat, (own) => BODEN[own] === boden)) return false;
  // Hochsitze passen fast überall hin: Sonst stünde alle paar Meter einer.
  if (name === 'hochsitz' && hash(salt, 77) > 0.3) return false;
  if (name === 'traktor') return bahn(w, x, z, turn, salt);
  plan.put(w, x, z, turn, salt);
  w.claim(x, z, plan.r);
  return true;
}

/** Stellt auf, was in diesem Block Platz findet. weidend = Tiere, die schon einen Ort haben. */
export function stelleAuf(ort: Ort, weidend: readonly Bau[] = []): Fund {
  const w = new Werkstatt(ort);
  for (const { art, x, z, turn, size = 1 } of weidend) {
    if (isTier(art)) w.tier(art, x, z, turn, art === 'kuh' ? 3 : 2, hash(x, z), { size });
    w.claim(x, z, 2);
  }
  const { bx, bz, stellen, clear, flaeche, stufe } = ort;
  for (const { nummer, x, z, dirX, dirZ } of stellen) {
    // Auf jeder Seite sucht nur der Block, in dem sie liegt. Bei jeder zweiten Stelle ist es die andere.
    const first = hash(nummer, 11) < 0.5 ? 1 : -1;
    search: for (let i = 0; i < 26; i++) {
      const side = i % 2 ? -first : first;
      const [ahead, out] = [(hash(nummer * 5, i) - 0.5) * 70, hash(i, nummer * 7)];
      for (let k = 0; k < 3; k++) {
        const spot = (by: number): Point2 => [x + dirX * ahead - dirZ * side * by, z + dirZ * ahead + dirX * side * by];
        // Welcher Boden dort liegt, sagt, was in Frage kommt.
        const boden = BODEN[flaeche(...spot(ort.half + 6 + out * 14))];
        if (!boden) break;
        const list = NAH[boden];
        const name = reihe(list, nummer + k * 3, 17);
        const [low, high] = VORHABEN[name].out;
        const [u, v] = spot(ort.half + low + out * (high - low));
        if (!w.inside(u, v, RAND)) continue;
        if (versuch(w, name, u, v, Math.atan2(dirZ * side, -dirX * side), nummer * 97 + i)) break search;
      }
    }
    // Am Himmel: abwechselnd ein Schwarm und ein kreisender Greifvogel
    if (nummer % 4 === 1 && w.inside(x, z, 0)) {
      const [side, far] = [hash(nummer, 21) < 0.5 ? -1 : 1, 25 + hash(nummer, 22) * 45];
      const [cx, cz] = [x - dirZ * side * far, z + dirX * side * far];
      if (nummer % 8 === 1) w.tier('greif', cx, cz, 0, 16 + hash(nummer, 23) * 12, hash(nummer, 24), { up: 26 + hash(nummer, 25) * 14 });
      else for (let i = 0; i < 18; i++) {
        // Keil: Die Reihen stehen hinter dem ersten, etwas unordentlich.
        const [row, wing] = [Math.ceil(i / 2), i % 2 ? 1 : -1];
        w.tier('schwarm', cx + row * wing * 1.5 + hash(i, nummer) * 1.4, cz - row * 1.7 + hash(nummer, i) * 1.4, 0, 38, 0.27 * (nummer % 3) + 0.001, { up: 17 + hash(nummer, 25) * 9 + hash(i, 3) * 1.6 });
      }
    }
  }
  const [x0, z0] = [bx * BLOCK, bz * BLOCK];
  // Weiter draußen, in einem Raster
  for (let c = Math.ceil(x0 / WEITE); c * WEITE < x0 + BLOCK; c++) for (let r = Math.ceil(z0 / WEITE); r * WEITE < z0 + BLOCK; r++) {
    const salt = c * 131 + r * 17;
    if (hash(c * 3, r * 5) > 0.62) continue;
    for (let i = 0; i < 3; i++) {
      const [x, z] = [(c + hash(c, r * 3 + i)) * WEITE, (r + hash(c * 7 + i, r)) * WEITE];
      const far = clear(x, z, AUSSEN);
      if (far < INNEN || far >= AUSSEN || !w.inside(x, z, RAND)) continue;
      const wald = waldrand(ort, x, z);
      const list = FERN[BODEN[flaeche(x, z)] ?? 'hof'];
      if (!list) continue;
      if (wald !== null && far < 120 && versuch(w, 'rehe', x, z, wald + Math.PI, salt)) break;
      if (versuch(w, reihe(list, c * 5 + r * 3 + i, 29), x, z, hash(salt, 8) * 6.28, salt)) break;
    }
  }
  // Enten, wo ringsum Wasser ist
  for (let c = Math.ceil(x0 / TEICH); c * TEICH < x0 + BLOCK; c++) for (let r = Math.ceil(z0 / TEICH); r * TEICH < z0 + BLOCK; r++) {
    const [x, z] = [(c + hash(c, r * 9) * 0.8) * TEICH, (r + hash(c * 9, r) * 0.8) * TEICH];
    if (hash(c * 5, r * 11) > 0.35 || !w.inside(x, z, 8) || clear(x, z, 130) >= 130) continue;
    if (![0, 1, 2, 3, 4, 5, 6, 7].every((i) => flaeche(x + Math.cos(i * 0.785) * 6.5, z + Math.sin(i * 0.785) * 6.5) === 'wasser') || flaeche(x, z) !== 'wasser') continue;
    for (let i = 0; i < 2 + Math.floor(hash(c, r) * 4); i++) w.tier('ente', x + (hash(i, c * 3 + r) - 0.5) * 7, z + (hash(c + r * 3, i) - 0.5) * 7, 0, 0.9 + hash(i, r) * 1.4, hash(i * 3, c + r));
  }
  if (stufe === 'hoch') {
    // Schmetterlinge am Wegrand
    for (const { nummer, x, z, dirX, dirZ } of stellen) for (let i = 0; i < 7; i++) {
      const [ahead, side] = [(i / 7 - 0.5) * ABSTAND + hash(i, nummer) * 9, (i % 2 ? -1 : 1) * (ort.half + 3.4 + hash(nummer, i) * 5)];
      const [u, v] = [x + dirX * ahead - dirZ * side, z + dirZ * ahead + dirX * side];
      const name = flaeche(u, v);
      if (w.inside(u, v, 0) && isGras(name) && !isWeg(name) && clear(u, v, 4) > 2.9) w.tier('falter', u, v, 0, 0.9, hash(i * 3, nummer));
    }
  }
  return w;
}

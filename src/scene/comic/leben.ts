import { BackSide, FrontSide, ShaderMaterial } from 'three';
import { klumpen } from './baeume';
import { kiste, rohr, type Place } from './bauten';
import { KIND, Netz, netzOf, rgb, tone, type NetzData, type P3, type Rgb } from './netz';
import { SHADE } from './sonne';
import { FOG, HAZE, LIGHT, shared, vec3 } from './stil';

/*
 * Alles, was lebt und sich bewegt: Tiere und der Traktor auf dem Feld. Gerechnet wird nur im Shader, aus Uhrzeit, Ort und
 * Abstand zum Fahrer: Die Fahrt kostet es keine Rechenzeit, und jede Bewegung ist an jeder Stelle dieselbe.
 */

/** Wie sich etwas bewegt (lebenMaterial). */
const GANG = { weiden: 0, scheu: 1, aufflug: 2, kreisen: 3, schwarm: 4, schwimmen: 5, falter: 6, fahren: 7, laufen: 8, picken: 9 } as const;
/** Körperteile, die sich eigens drehen. */
const TEIL = { rumpf: 0, kopf: 1, beinA: 2, beinB: 3, links: 4, rechts: 5, schatten: 6, schwanz: 7, rad: 8 } as const;

/** Ein Teil in eigenen Maßen: x nach rechts, y hoch, z voraus, dazu der Drehpunkt. */
interface Stueck { netz: Netz; teil: number; up: number; front: number }
interface Gestalt { gang: number; teile: Stueck[]; /** Schatten am Boden: halbe Länge und Breite, m. */ boden: readonly [number, number] | null }

const own: Place = (side, up, front) => [side, up, front];
const [WHITE, DARK, WOOL, RED, HORN] = [0xfffaf0, 0x35466e, 0xfffaf0, 0xf0503f, 0xf0d9a8].map(rgb) as [Rgb, Rgb, Rgb, Rgb, Rgb];
const COWS = [0xfffaf0, 0xc9824e, 0xfffaf0, 0x9c5f3a].map(rgb);
const HORSES = [0xa8633a, 0x6f4632, 0xf3e6d2, 0xd99a55].map(rgb);
const DOGS = [0xd99a55, 0xfffaf0, 0x7a5a48, 0x4c5a7c].map(rgb);
const CATS = [0xf2a24a, 0x5c6b8c, 0xfffaf0, 0x7a5a48].map(rgb);
const HENS = [0xfffaf0, 0xc9713e, 0x8a5a3c, 0xfffaf0].map(rgb);
const TRACTORS = [0xe8503f, 0x3fa65a, 0x3f7fd8, 0xffb52e].map(rgb);
const WINGS = [0xffd23f, 0xffffff, 0xff8f5c, 0x8fb4ff].map(rgb);

class Koerper {
  readonly teile: Stueck[] = [];

  teil(teil: number, up: number, front: number): Netz {
    const netz = new Netz();
    this.teile.push({ netz, teil, up, front });
    return netz;
  }
}
const ball = (net: Netz, at: P3, size: P3, color: Rgb, detail: 0 | 1 = 1): void => klumpen(net, at, size, detail, color, undefined, 1, 0, 0, KIND.glatt);

/** Vier Beine; die über Kreuz gehen zusammen. */
function beine(body: Koerper, s: number, high: number, wide: number, long: number, thick: number, color: Rgb, hoof: Rgb = tone(color, 0.6)): void {
  for (const side of [-1, 1]) for (const front of [-1, 1]) {
    const net = body.teil(side * front > 0 ? TEIL.beinA : TEIL.beinB, high * s, front * long * s);
    rohr(net, [side * wide * s, 0.05 * s, front * long * s], [side * wide * s, high * s, front * long * s], thick * 0.8 * s, thick * 1.2 * s, 4, color);
    rohr(net, [side * wide * s, 0, front * long * s], [side * wide * s, 0.09 * s, front * long * s], thick * s, thick * s, 4, hoof);
  }
}

/** Flache Schwinge aus zwei Dreiecken, von oben und unten zu sehen. */
function schwinge(net: Netz, side: number, up: number, span: number, deep: number, color: Rgb, tip: Rgb): void {
  const at = (s: number, f: number): P3 => [side * s, up, f];
  for (const n of [[0, 1, 0], [0, -1, 0]] as const) {
    net.triangle(at(0, deep), at(0, -deep), at(span * 0.6, deep * 0.55), n, color);
    net.triangle(at(0, -deep), at(span * 0.6, -deep * 0.7), at(span * 0.6, deep * 0.55), n, color);
    net.triangle(at(span * 0.6, deep * 0.55), at(span * 0.6, -deep * 0.7), at(span, -deep * 0.5), n, tip);
  }
}

function vogel(body: Koerper, s: number, color: Rgb, wing: Rgb, tip: Rgb, bill: Rgb, up = 0): void {
  const rumpf = body.teil(TEIL.rumpf, 0, 0);
  ball(rumpf, [0, up, 0], [0.13 * s, 0.12 * s, 0.26 * s], color, 0);
  rumpf.triangle([-0.1 * s, up, -0.18 * s], [0.1 * s, up, -0.18 * s], [0, up + 0.02, -0.46 * s], [0, 1, 0], tip);
  rumpf.triangle([-0.1 * s, up, -0.18 * s], [0.1 * s, up, -0.18 * s], [0, up + 0.01, -0.46 * s], [0, -1, 0], tip);
  const kopf = body.teil(TEIL.kopf, up, 0.14 * s);
  ball(kopf, [0, up + 0.12 * s, 0.25 * s], [0.085 * s, 0.085 * s, 0.095 * s], color, 0);
  rohr(kopf, [0, up + 0.11 * s, 0.31 * s], [0, up + 0.08 * s, 0.44 * s], 0.03 * s, 0.004, 3, bill);
  for (const side of [1, -1]) schwinge(body.teil(side > 0 ? TEIL.rechts : TEIL.links, up + 0.05 * s, 0), side, up + 0.05 * s, 0.62 * s, 0.16 * s, wing, tip);
}

/** Baut ein Wesen. look = welche der Farben, 0 bis 3. */
const BAUPLAN = {
  kuh(body: Koerper, look: number) {
    const [s, coat] = [1.55, COWS[look]!];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    for (const front of [-0.24, 0.22]) ball(rumpf, [0, 0.64 * s, front * s], [0.25 * s, 0.24 * s, 0.32 * s], coat);
    if (coat === COWS[0]) for (const [side, up, front] of [[0.17, 0.72, 0.18], [-0.18, 0.7, -0.22], [0.16, 0.62, -0.32], [-0.14, 0.74, 0.3]] as const) ball(rumpf, [side * s, up * s, front * s], [0.12 * s, 0.13 * s, 0.17 * s], look ? rgb(0x7a4a34) : DARK, 0);
    ball(rumpf, [0, 0.44 * s, -0.24 * s], [0.1 * s, 0.09 * s, 0.11 * s], rgb(0xffc2b8), 0);
    beine(body, s, 0.5, 0.15, 0.34, 0.05, tone(coat, 0.93), DARK);
    const kopf = body.teil(TEIL.kopf, 0.74 * s, 0.44 * s);
    rohr(kopf, [0, 0.72 * s, 0.4 * s], [0, 0.95 * s, 0.68 * s], 0.13 * s, 0.09 * s, 6, coat);
    ball(kopf, [0, 0.98 * s, 0.74 * s], [0.1 * s, 0.11 * s, 0.15 * s], coat);
    ball(kopf, [0, 0.93 * s, 0.87 * s], [0.08 * s, 0.07 * s, 0.07 * s], rgb(0xffc2b8), 0);
    for (const side of [-1, 1]) {
      rohr(kopf, [side * 0.07 * s, 1.06 * s, 0.7 * s], [side * 0.14 * s, 1.16 * s, 0.72 * s], 0.022 * s, 0.006, 4, HORN);
      ball(kopf, [side * 0.15 * s, 1.01 * s, 0.68 * s], [0.07 * s, 0.03 * s, 0.035 * s], tone(coat, 0.85), 0);
    }
    const tail = body.teil(TEIL.schwanz, 0.8 * s, -0.5 * s);
    rohr(tail, [0, 0.8 * s, -0.52 * s], [0, 0.34 * s, -0.6 * s], 0.018 * s, 0.014 * s, 3, coat);
    ball(tail, [0, 0.32 * s, -0.6 * s], [0.035 * s, 0.07 * s, 0.035 * s], DARK, 0);
    return { gang: GANG.weiden, boden: [1.05, 0.5] };
  },
  schaf(body: Koerper, look: number) {
    const [s, face] = [1.05, look % 2 ? rgb(0x4a4152) : rgb(0xf0d2b4)];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    for (const [up, front, r] of [[0.62, -0.2, 0.3], [0.64, 0.18, 0.3], [0.74, 0, 0.24]] as const) klumpen(rumpf, [0, up * s, front * s], [r * s, r * 0.95 * s, r * s], 1, WOOL, undefined, 1, 0, 0.14, KIND.glatt);
    beine(body, s, 0.42, 0.14, 0.24, 0.045, face, DARK);
    const kopf = body.teil(TEIL.kopf, 0.68 * s, 0.34 * s);
    rohr(kopf, [0, 0.68 * s, 0.32 * s], [0, 0.84 * s, 0.5 * s], 0.13 * s, 0.09 * s, 5, WOOL);
    ball(kopf, [0, 0.86 * s, 0.57 * s], [0.09 * s, 0.1 * s, 0.14 * s], face);
    klumpen(kopf, [0, 0.95 * s, 0.5 * s], [0.1 * s, 0.07 * s, 0.09 * s], 0, WOOL, undefined, 1, 0, 0, KIND.glatt);
    for (const side of [-1, 1]) ball(kopf, [side * 0.13 * s, 0.88 * s, 0.52 * s], [0.06 * s, 0.025 * s, 0.03 * s], face, 0);
    return { gang: GANG.weiden, boden: [0.55, 0.38] };
  },
  pferd(body: Koerper, look: number) {
    const [s, coat, mane] = [1.75, HORSES[look]!, look === 2 ? rgb(0xfffaf0) : rgb(0x4a342c)];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    for (const front of [-0.24, 0.2]) ball(rumpf, [0, 0.76 * s, front * s], [0.19 * s, 0.19 * s, 0.28 * s], coat);
    beine(body, s, 0.66, 0.11, 0.31, 0.042, coat, DARK);
    const kopf = body.teil(TEIL.kopf, 0.82 * s, 0.36 * s);
    rohr(kopf, [0, 0.8 * s, 0.3 * s], [0, 1.06 * s, 0.56 * s], 0.16 * s, 0.09 * s, 6, coat);
    ball(kopf, [0, 1.07 * s, 0.67 * s], [0.08 * s, 0.095 * s, 0.19 * s], coat);
    for (const at of [0, 0.35, 0.7, 1]) ball(kopf, [0, (0.95 + at * 0.21) * s, (0.3 + at * 0.23) * s], [0.035 * s, 0.09 * s, 0.07 * s], mane, 0);
    for (const side of [-1, 1]) rohr(kopf, [side * 0.045 * s, 1.13 * s, 0.57 * s], [side * 0.055 * s, 1.24 * s, 0.57 * s], 0.025 * s, 0.004, 3, coat);
    const tail = body.teil(TEIL.schwanz, 0.86 * s, -0.48 * s);
    rohr(tail, [0, 0.86 * s, -0.48 * s], [0, 0.4 * s, -0.6 * s], 0.045 * s, 0.03 * s, 4, mane, true);
    return { gang: GANG.weiden, boden: [1.05, 0.42] };
  },
  reh(body: Koerper, look: number) {
    const [s, coat] = [1.2, rgb(look % 2 ? 0xc98048 : 0xb87440)];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    for (const front of [-0.17, 0.15]) ball(rumpf, [0, 0.68 * s, front * s], [0.14 * s, 0.15 * s, 0.2 * s], coat);
    ball(rumpf, [0, 0.72 * s, -0.34 * s], [0.09 * s, 0.1 * s, 0.06 * s], WHITE, 0);
    beine(body, s, 0.6, 0.08, 0.22, 0.026, tone(coat, 0.9));
    const kopf = body.teil(TEIL.kopf, 0.74 * s, 0.26 * s);
    rohr(kopf, [0, 0.72 * s, 0.24 * s], [0, 1.04 * s, 0.4 * s], 0.085 * s, 0.05 * s, 5, coat);
    ball(kopf, [0, 1.07 * s, 0.47 * s], [0.055 * s, 0.065 * s, 0.12 * s], coat, 0);
    ball(kopf, [0, 1.05 * s, 0.58 * s], [0.025 * s, 0.025 * s, 0.025 * s], DARK, 0);
    for (const side of [-1, 1]) {
      ball(kopf, [side * 0.09 * s, 1.14 * s, 0.4 * s], [0.05 * s, 0.07 * s, 0.02 * s], coat, 0);
      if (look === 0) rohr(kopf, [side * 0.03 * s, 1.12 * s, 0.42 * s], [side * 0.09 * s, 1.32 * s, 0.38 * s], 0.014 * s, 0.006, 3, HORN);
    }
    return { gang: GANG.scheu, boden: [0.5, 0.26] };
  },
  hase(body: Koerper) {
    const [s, coat] = [0.62, rgb(0xb98a5e)];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    ball(rumpf, [0, 0.27 * s, -0.12 * s], [0.2 * s, 0.24 * s, 0.28 * s], coat);
    ball(rumpf, [0, 0.27 * s, -0.42 * s], [0.08 * s, 0.09 * s, 0.07 * s], WHITE, 0);
    for (const side of [-1, 1]) {
      rohr(body.teil(TEIL.beinA, 0.2 * s, -0.1 * s), [side * 0.14 * s, 0.02, 0.06 * s], [side * 0.14 * s, 0.2 * s, -0.16 * s], 0.05 * s, 0.09 * s, 4, coat);
      rohr(body.teil(TEIL.beinB, 0.25 * s, 0.14 * s), [side * 0.08 * s, 0, 0.18 * s], [side * 0.08 * s, 0.25 * s, 0.12 * s], 0.035 * s, 0.05 * s, 4, coat);
    }
    const kopf = body.teil(TEIL.kopf, 0.34 * s, 0.1 * s);
    ball(kopf, [0, 0.52 * s, 0.22 * s], [0.12 * s, 0.13 * s, 0.16 * s], coat);
    for (const side of [-1, 1]) rohr(kopf, [side * 0.05 * s, 0.6 * s, 0.16 * s], [side * 0.09 * s, 0.98 * s, 0.06 * s], 0.045 * s, 0.03 * s, 4, tone(coat, 0.92), true);
    return { gang: GANG.scheu, boden: [0.28, 0.17] };
  },
  storch(body: Koerper) {
    const s = 1.15;
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    ball(rumpf, [0, 0.78 * s, 0], [0.15 * s, 0.15 * s, 0.27 * s], WHITE);
    ball(rumpf, [0, 0.77 * s, -0.24 * s], [0.12 * s, 0.09 * s, 0.17 * s], DARK, 0);
    for (const side of [-1, 1]) rohr(body.teil(side > 0 ? TEIL.beinA : TEIL.beinB, 0.68 * s, 0), [side * 0.06 * s, 0, 0.02], [side * 0.06 * s, 0.7 * s, 0], 0.022 * s, 0.022 * s, 4, RED);
    const kopf = body.teil(TEIL.kopf, 0.84 * s, 0.18 * s);
    rohr(kopf, [0, 0.82 * s, 0.16 * s], [0, 1.18 * s, 0.32 * s], 0.075 * s, 0.045 * s, 5, WHITE);
    ball(kopf, [0, 1.21 * s, 0.35 * s], [0.065 * s, 0.065 * s, 0.085 * s], WHITE, 0);
    rohr(kopf, [0, 1.2 * s, 0.4 * s], [0, 1.12 * s, 0.7 * s], 0.026 * s, 0.006, 4, RED);
    return { gang: GANG.weiden, boden: [0.3, 0.2] };
  },
  hund(body: Koerper, look: number) {
    const [s, coat] = [0.74, DOGS[look]!];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    for (const front of [-0.18, 0.18]) ball(rumpf, [0, 0.56 * s, front * s], [0.16 * s, 0.17 * s, 0.24 * s], coat);
    beine(body, s, 0.46, 0.1, 0.27, 0.05, coat, coat);
    const kopf = body.teil(TEIL.kopf, 0.66 * s, 0.34 * s);
    ball(kopf, [0, 0.86 * s, 0.46 * s], [0.15 * s, 0.15 * s, 0.16 * s], coat);
    ball(kopf, [0, 0.8 * s, 0.63 * s], [0.08 * s, 0.07 * s, 0.11 * s], tone(coat, 1.12), 0);
    ball(kopf, [0, 0.84 * s, 0.73 * s], [0.03 * s, 0.03 * s, 0.03 * s], DARK, 0);
    for (const side of [-1, 1]) ball(kopf, [side * 0.15 * s, 0.86 * s, 0.42 * s], [0.04 * s, 0.12 * s, 0.07 * s], tone(coat, 0.75), 0);
    rohr(body.teil(TEIL.schwanz, 0.64 * s, -0.38 * s), [0, 0.64 * s, -0.38 * s], [0, 0.94 * s, -0.62 * s], 0.045 * s, 0.025 * s, 4, coat, true);
    return { gang: GANG.laufen, boden: [0.36, 0.17] };
  },
  katze(body: Koerper, look: number) {
    const [s, coat] = [0.56, CATS[look]!];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    for (const front of [-0.16, 0.16]) ball(rumpf, [0, 0.44 * s, front * s], [0.13 * s, 0.14 * s, 0.22 * s], coat);
    beine(body, s, 0.36, 0.08, 0.24, 0.04, coat, WHITE);
    const kopf = body.teil(TEIL.kopf, 0.5 * s, 0.3 * s);
    ball(kopf, [0, 0.66 * s, 0.4 * s], [0.14 * s, 0.13 * s, 0.13 * s], coat);
    for (const side of [-1, 1]) rohr(kopf, [side * 0.08 * s, 0.74 * s, 0.4 * s], [side * 0.1 * s, 0.9 * s, 0.4 * s], 0.05 * s, 0.004, 3, coat);
    rohr(body.teil(TEIL.schwanz, 0.5 * s, -0.34 * s), [0, 0.5 * s, -0.34 * s], [0, 1.0 * s, -0.5 * s], 0.035 * s, 0.03 * s, 4, coat, true);
    return { gang: GANG.weiden, boden: [0.25, 0.12] };
  },
  huhn(body: Koerper, look: number) {
    const [s, coat] = [0.52, HENS[look]!];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    ball(rumpf, [0, 0.42 * s, 0], [0.2 * s, 0.2 * s, 0.27 * s], coat);
    ball(rumpf, [0, 0.6 * s, -0.27 * s], [0.06 * s, 0.17 * s, 0.11 * s], tone(coat, 0.85), 0);
    for (const side of [-1, 1]) rohr(body.teil(side > 0 ? TEIL.beinA : TEIL.beinB, 0.26 * s, 0), [side * 0.08 * s, 0, 0.03 * s], [side * 0.08 * s, 0.28 * s, 0], 0.025 * s, 0.025 * s, 3, SUN);
    const kopf = body.teil(TEIL.kopf, 0.5 * s, 0.14 * s);
    ball(kopf, [0, 0.74 * s, 0.24 * s], [0.095 * s, 0.13 * s, 0.1 * s], coat, 0);
    ball(kopf, [0, 0.88 * s, 0.24 * s], [0.025 * s, 0.06 * s, 0.08 * s], RED, 0);
    rohr(kopf, [0, 0.74 * s, 0.32 * s], [0, 0.71 * s, 0.44 * s], 0.035 * s, 0.004, 3, SUN);
    return { gang: GANG.picken, boden: [0.17, 0.12] };
  },
  ente(body: Koerper, look: number) {
    const [s, drake] = [0.72, look % 2 === 0];
    const rumpf = body.teil(TEIL.rumpf, 0, 0);
    ball(rumpf, [0, 0.1 * s, 0], [0.19 * s, 0.17 * s, 0.34 * s], drake ? rgb(0xd8d4cc) : rgb(0xb08a62));
    ball(rumpf, [0, 0.18 * s, -0.33 * s], [0.08 * s, 0.07 * s, 0.12 * s], drake ? DARK : rgb(0x8f6b48), 0);
    rohr(rumpf, [0, 0.16 * s, 0.2 * s], [0, 0.42 * s, 0.28 * s], 0.09 * s, 0.07 * s, 5, drake ? rgb(0x2f8f5a) : rgb(0xa27b54));
    ball(rumpf, [0, 0.46 * s, 0.31 * s], [0.1 * s, 0.1 * s, 0.12 * s], drake ? rgb(0x2f9d62) : rgb(0xa27b54), 0);
    kiste(rumpf, own, [-0.05 * s, 0.05 * s], [0.4 * s, 0.44 * s], [0.4 * s, 0.56 * s], SUN);
    return { gang: GANG.schwimmen, boden: null };
  },
  /** Krähen, Möwen oder Tauben am Boden, die vor dem Rad auffliegen. */
  voegel(body: Koerper, look: number) {
    const coat = [rgb(0x3b4260), rgb(0xfffaf0), rgb(0x9fb0c9), rgb(0x3b4260)][look]!;
    vogel(body, 0.8, coat, tone(coat, 0.92), look === 1 ? rgb(0x8fa3bd) : tone(coat, 0.75), look === 1 ? SUN : DARK, 0.14);
    return { gang: GANG.aufflug, boden: [0.2, 0.1] };
  },
  schwarm(body: Koerper, look: number) {
    vogel(body, look % 2 ? 1.25 : 0.95, look % 2 ? rgb(0x8d8478) : rgb(0x46506e), look % 2 ? rgb(0x7d766e) : rgb(0x3b4260), rgb(0x2f3450), SUN);
    return { gang: GANG.schwarm, boden: null };
  },
  greif(body: Koerper) {
    vogel(body, 2.5, rgb(0xa8683c), rgb(0x9a5c36), rgb(0x4a342c), SUN);
    return { gang: GANG.kreisen, boden: null };
  },
  falter(body: Koerper, look: number) {
    const color = WINGS[look]!;
    rohr(body.teil(TEIL.rumpf, 0, 0), [0, 0, -0.05], [0, 0, 0.05], 0.008, 0.006, 3, DARK);
    for (const side of [1, -1]) {
      const net = body.teil(side > 0 ? TEIL.rechts : TEIL.links, 0, 0);
      for (const n of [[0, 1, 0], [0, -1, 0]] as const) {
        net.triangle([0, 0, 0.03], [side * 0.11, 0, 0.09], [side * 0.09, 0, -0.01], n, color);
        net.triangle([0, 0, -0.01], [side * 0.09, 0, -0.01], [side * 0.06, 0, -0.08], n, tone(color, 0.85));
      }
    }
    return { gang: GANG.falter, boden: null };
  },
  /** Traktor mit Grubber. */
  traktor(body: Koerper, look: number) {
    const paint = TRACTORS[look]!;
    const net = body.teil(TEIL.rumpf, 0, 0);
    kiste(net, own, [-0.42, 0.42], [0.85, 1.55], [0.1, 2.0], paint);
    kiste(net, own, [-0.45, 0.45], [0.6, 0.86], [-0.9, 2.05], DARK);
    kiste(net, own, [-0.3, 0.3], [0.95, 1.4], [2.0, 2.06], rgb(0xfff0b8));
    kiste(net, own, [-0.66, 0.66], [1.0, 1.55], [-1.05, 0.12], paint);
    kiste(net, own, [-0.6, 0.6], [1.55, 2.4], [-0.95, 0.05], rgb(0x9fd8f2));
    for (const side of [-0.6, 0.6]) for (const front of [-0.95, 0.05]) rohr(net, [side, 1.5, front], [side, 2.42, front], 0.045, 0.045, 4, DARK);
    kiste(net, own, [-0.75, 0.75], [2.4, 2.52], [-1.1, 0.2], paint);
    rohr(net, [0.3, 1.5, 1.4], [0.3, 2.25, 1.4], 0.05, 0.05, 5, DARK, true);
    for (const side of [-1, 1]) kiste(net, own, [side > 0 ? 0.62 : -1.02, side > 0 ? 1.02 : -0.62], [1.55, 1.65], [-1.2, 0.2], paint);
    kiste(net, own, [-1.5, 1.5], [0.55, 0.7], [-2.3, -2.1], RED);
    kiste(net, own, [-0.1, 0.1], [0.55, 0.7], [-2.2, -0.9], DARK);
    for (let i = 0; i < 7; i++) rohr(net, [-1.35 + i * 0.45, 0.6, -2.2], [-1.35 + i * 0.45, -0.05, -2.4], 0.04, 0.03, 4, DARK);
    for (const [r, front, side, wide] of [[0.78, -0.45, 0.84, 0.2], [0.48, 1.5, 0.66, 0.14]] as const) for (const face of [-1, 1]) {
      const rad = body.teil(TEIL.rad, r, front);
      rohr(rad, [face * side - wide, r, front], [face * side + wide, r, front], r, r, 12, rgb(0x3a3f55), true);
      rohr(rad, [face * (side + wide) - 0.02, r, front], [face * (side + wide) + 0.03, r, front], r * 0.55, r * 0.5, 6, SUN, true);
      rohr(rad, [-face * 0.03 + face * (side + wide), r, front], [face * (side + wide) + face * 0.06, r + r * 0.35, front], 0.07, 0.07, 4, DARK, true);
    }
    return { gang: GANG.fahren, boden: [2.2, 1.15] };
  },
} as const satisfies Record<string, (body: Koerper, look: number) => { gang: number; boden: readonly [number, number] | null }>;
const SUN = rgb(0xffb52e);

export type Tier = keyof typeof BAUPLAN;
export const isTier = (art: string): art is Tier => art in BAUPLAN;

const gebaut = new Map<string, Gestalt>();
function gestalt(art: Tier, look: number): Gestalt {
  const key = `${art} ${look}`;
  let found = gebaut.get(key);
  if (!found) {
    const body = new Koerper();
    const { gang, boden } = BAUPLAN[art](body, look);
    gebaut.set(key, (found = { gang, boden, teile: body.teile }));
  }
  return found;
}

/** Ein Wesen an seinem Ort. */
export interface Lebewesen {
  art: Tier;
  x: number;
  y: number;
  z: number;
  /** Blick- und Laufrichtung. */
  turn: number;
  /** So weit läuft es, oder Halbmesser seines Kreises, m. */
  weg: number;
  /** Fester Zufall 0..1: Farbe und Takt. */
  pick: number;
  size: number;
  /** Steigung des Bodens voraus und nach rechts. */
  along: number;
  across: number;
  /** Farbe des Bodens darunter, für den Schatten. */
  ground: Rgb;
}

/** Sammelt die Wesen eines Felds: ein Zeichenaufruf. ox, oz = Ecke des Blocks. */
export class Leben {
  private readonly roots: number[] = [];
  private readonly lokal: number[] = [];
  private readonly normals: number[] = [];
  private readonly colors: number[] = [];
  private readonly wesen: number[] = [];
  private readonly gelenk: number[] = [];
  private readonly index: number[] = [];
  private reach = 0;

  constructor(private readonly ox: number, private readonly oz: number) {}

  add({ art, x, y, z, turn, weg, pick, size, along, across, ground }: Lebewesen): void {
    const { gang, teile, boden } = gestalt(art, Math.floor(pick * 3.999));
    // Farbe und Takt sollen nicht zusammenhängen.
    const phase = (pick * 37.7) % 1;
    const vertex = (l: P3, n: P3, color: Rgb, joint: readonly [number, number, number, number]): void => {
      this.roots.push(x - this.ox, y, z - this.oz);
      this.lokal.push(...l);
      this.normals.push(n[0] * 127, n[1] * 127, n[2] * 127, 0);
      this.colors.push(color[0] * 255, color[1] * 255, color[2] * 255, 255);
      this.wesen.push(gang, phase, turn, weg);
      this.gelenk.push(...joint);
    };
    for (const { netz, teil, up, front } of teile) {
      const { positions, normals, colors, index } = netz.roh();
      const first = this.roots.length / 3;
      for (let i = 0; i < positions.length / 3; i++) vertex([positions[i * 3]! * size, positions[i * 3 + 1]! * size, positions[i * 3 + 2]! * size], [normals[i * 3]!, normals[i * 3 + 1]!, normals[i * 3 + 2]!], [colors[i * 4]!, colors[i * 4 + 1]!, colors[i * 4 + 2]!], [up * size, front * size, teil, along]);
      for (const at of index) this.index.push(first + at);
    }
    if (boden) {
      const first = this.roots.length / 3;
      const dark: Rgb = [ground[0] * SHADE[0], ground[1] * SHADE[1], ground[2] * SHADE[2]];
      for (let i = 0; i < 10; i++) vertex([Math.cos((i / 10) * Math.PI * 2) * boden[1] * size, 0, Math.sin((i / 10) * Math.PI * 2) * boden[0] * size], [0, 1, 0], dark, [across, 0, TEIL.schatten, along]);
      for (let i = 2; i < 10; i++) this.index.push(first, first + i, first + i - 1);
    }
    this.reach = Math.max(this.reach, weg + 14);
  }

  build(): NetzData | null {
    if (this.index.length === 0) return null;
    const data = netzOf([
      { name: 'position', size: 3, array: new Float32Array(this.roots) },
      { name: 'lokal', size: 3, array: new Float32Array(this.lokal) },
      { name: 'normal', size: 4, normalized: true, array: Int8Array.from(this.normals, Math.round) },
      { name: 'color', size: 4, normalized: true, array: Uint8Array.from(this.colors, (value) => Math.min(255, Math.round(value))) },
      { name: 'wesen', size: 4, array: new Float32Array(this.wesen) },
      { name: 'gelenk', size: 4, array: new Float32Array(this.gelenk) },
    ], this.index);
    // Die Umkugel kennt nur, wo sie stehen.
    return { ...data, radius: data.radius + this.reach };
  }
}

/** Weiter weg sind Tiere nicht mehr zu sehen; am Rand schrumpfen sie weg, m. Vögel in der Luft und der Traktor reichen weiter. */
const [SEEN, SEEN_FAR] = [230, 430] as const;
export const LEBEN_REACH = SEEN_FAR;

/** rand = Umriss auf Hoch: dasselbe Netz, aufgeblasen und nur von hinten. */
export function lebenMaterial(rand = false): ShaderMaterial {
  return new ShaderMaterial({
    uniforms: { sun: shared.sun, time: shared.time, rider: shared.rider }, side: rand ? BackSide : FrontSide,
    vertexShader: /* glsl */ `
      attribute vec3 lokal;
      attribute vec4 color;
      /** Gang, Takt, Richtung, Weg. */
      attribute vec4 wesen;
      /** Drehpunkt hoch und voraus, Teil, Steigung voraus. Beim Schatten vorn die Steigung nach rechts. */
      attribute vec4 gelenk;
      uniform float time;
      uniform vec3 rider;
      varying vec3 vN;
      varying vec3 vColor;
      varying float vAway;
      varying float vFlat;
      vec2 dreh(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(v.x * c - v.y * s, v.x * s + v.y * c); }
      /** Fenster von a bis b mit weichem Rand. */
      float fenster(float c, float a, float b) { return smoothstep(a, a + 0.02, c) * (1.0 - smoothstep(b - 0.02, b, c)); }
      void main() {
        int gang = int(wesen.x + 0.5), teil = int(gelenk.z + 0.5);
        float takt = wesen.y, weg = wesen.w, t = time + takt * 61.0;
        vec3 root = (modelMatrix * vec4(position, 1.0)).xyz;
        float near = distance(root.xz, rider.xz);
        vec3 l = lokal, n = normal, move = vec3(0.0);
        // s = Meter voraus, walk = geht gerade, up = Höhe über dem Boden
        float face = wesen.z, s = 0.0, walk = 0.0, up = 0.0, head = 0.0, flap = 0.0, open = 1.0, roll = 0.0;
        if (gang == ${GANG.weiden} || gang == ${GANG.laufen} || gang == ${GANG.picken}) {
          float period = gang == ${GANG.weiden} ? 24.0 + takt * 9.0 : gang == ${GANG.laufen} ? 9.0 + takt * 4.0 : 11.0 + takt * 5.0;
          float c = fract(t / period);
          // Ein Stück hin, stehen, umdrehen, zurück
          s = weg * (smoothstep(0.0, 0.22, c) - smoothstep(0.5, 0.72, c));
          walk = fenster(c, 0.0, 0.22) + fenster(c, 0.5, 0.72);
          face += 3.14159 * (smoothstep(0.44, 0.5, c) + smoothstep(0.94, 1.0, c));
          float rest = 1.0 - walk;
          if (gang == ${GANG.weiden}) {
            // Wer vorbeifährt, wird angesehen.
            float lift = max(smoothstep(0.35, 0.7, sin(t * 0.45 + takt * 20.0)), 1.0 - smoothstep(11.0, 19.0, near));
            head = rest * (1.0 - lift) * (1.95 + sin(t * 4.0) * 0.06) + walk * 0.35;
          } else head = gang == ${GANG.picken} ? rest * smoothstep(0.1, 0.5, sin(t * 3.1)) * 1.7 + walk * sin(t * 9.0) * 0.15 : sin(t * 1.3) * 0.12;
        } else if (gang == ${GANG.scheu}) {
          float flee = 1.0 - smoothstep(9.0, 32.0, near);
          s = weg * flee;
          walk = smoothstep(0.0, 0.05, flee) * (1.0 - smoothstep(0.95, 1.0, flee));
          up = abs(sin(s * 1.25)) * 0.42 * walk;
          float lift = max(smoothstep(0.2, 0.6, sin(t * 0.5 + takt * 20.0)), 1.0 - smoothstep(38.0, 48.0, near));
          head = (1.0 - lift) * 1.9;
        } else if (gang == ${GANG.aufflug}) {
          float flee = 1.0 - smoothstep(7.0, 25.0, near + takt * 5.0);
          s = weg * flee;
          up = flee * (3.0 + takt * 7.0);
          move.xz += flee * 2.0 * vec2(sin(t * 1.1), cos(t * 0.9));
          open = mix(0.16, 1.0, smoothstep(0.0, 0.08, flee));
          flap = sin(t * 15.0) * 0.8 * smoothstep(0.0, 0.08, flee);
          head = (1.0 - smoothstep(0.0, 0.05, flee)) * smoothstep(0.2, 0.6, sin(t * 2.3)) * 1.2;
        } else if (gang == ${GANG.kreisen} || gang == ${GANG.schwarm} || gang == ${GANG.schwimmen}) {
          float pace = gang == ${GANG.kreisen} ? 6.5 : gang == ${GANG.schwarm} ? 9.0 : 0.35;
          float a = t * pace / max(weg, 0.5);
          move = vec3(cos(a), 0.0, sin(a)) * weg;
          face = -a;
          up = gang == ${GANG.schwimmen} ? sin(t * 1.9) * 0.015 : sin(t * 0.4) * 1.6;
          roll = gang == ${GANG.schwimmen} ? 0.0 : -0.3;
          float own = fract(position.x * 7.3) * 6.28;
          flap = gang == ${GANG.kreisen} ? 0.14 + sin(t * 6.0) * 0.4 * smoothstep(0.6, 0.85, sin(t * 0.55)) : sin(t * 13.0 + own) * 0.7;
        } else if (gang == ${GANG.falter}) {
          move = vec3(sin(t * 0.9) * weg + sin(t * 2.3) * 0.4, 0.75 + sin(t * 1.7) * 0.35 + sin(t * 3.9) * 0.1, cos(t * 0.7) * weg + cos(t * 2.9) * 0.3);
          face = t * 0.8;
          flap = sin(t * 21.0) * 1.1;
        } else {
          // Traktor: Bahn hin, wenden, Bahn zurück
          float period = 2.0 * weg / 2.3 + 10.0, turn = 5.0 / period, c = fract(t / period);
          s = weg * (clamp(c / (0.5 - turn), 0.0, 1.0) - clamp((c - 0.5) / (0.5 - turn), 0.0, 1.0));
          face += 3.14159 * (smoothstep(0.5 - turn, 0.5, c) + smoothstep(1.0 - turn, 1.0, c));
          up = sin(t * 28.0) * 0.008;
        }
        if (teil == ${TEIL.kopf}) {
          l.yz = dreh(l.yz - gelenk.xy, head) + gelenk.xy;
          n.yz = dreh(n.yz, head);
        } else if (teil == ${TEIL.beinA} || teil == ${TEIL.beinB}) {
          float swing = sin(s * 2.6 / gelenk.x) * 0.55 * walk * (teil == ${TEIL.beinA} ? 1.0 : -1.0);
          l.yz = dreh(l.yz - gelenk.xy, swing) + gelenk.xy;
        } else if (teil == ${TEIL.links} || teil == ${TEIL.rechts}) {
          float a = teil == ${TEIL.rechts} ? flap : -flap;
          l.x *= open;
          l.xy = dreh(vec2(l.x, l.y - gelenk.x), a) + vec2(0.0, gelenk.x);
          n.xy = dreh(n.xy, a);
        } else if (teil == ${TEIL.schwanz}) l.x += (gelenk.y - l.z + (gelenk.x - l.y) * 0.6) * 0.8 * sin(t * (gang == ${GANG.laufen} ? 14.0 : 1.7));
        else if (teil == ${TEIL.rad}) {
          float a = -s / gelenk.x;
          l.yz = dreh(l.yz - gelenk.xy, a) + gelenk.xy;
          n.yz = dreh(n.yz, a);
        }
        l.xy = dreh(l.xy, roll);
        ${rand ? 'l += n * 0.016 * clamp(distance(root, cameraPosition) / 14.0, 0.5, 3.0);' : ''}
        float fs = sin(face), fc = cos(face), bs = sin(wesen.z), bc = cos(wesen.z);
        vec3 off = vec3(fc * l.x + fs * l.z, l.y + up, -fs * l.x + fc * l.z);
        vN = vec3(fc * n.x + fs * n.z, n.y, -fs * n.x + fc * n.z);
        vFlat = 0.0;
        if (teil == ${TEIL.schatten}) {
          // Liegt auf dem Hang und wird kleiner, wenn etwas auffliegt.
          off.xz *= 1.0 / (1.0 + up * 0.5);
          off.y = 0.035 + dot(off.xz, vec2(bs, bc)) * gelenk.w + dot(off.xz, vec2(bc, -bs)) * gelenk.x;
          vFlat = 1.0;
          ${rand ? 'off = vec3(0.0);' : ''}
        }
        float seen = gang == ${GANG.kreisen} || gang == ${GANG.schwarm} || gang == ${GANG.fahren} ? ${SEEN_FAR}.0 : ${SEEN}.0;
        off *= 1.0 - smoothstep(seen * 0.82, seen, distance(root, cameraPosition));
        vec3 p = root + move + vec3(bs, gelenk.w, bc) * s + off;
        vColor = color.rgb;
        vec4 eye = viewMatrix * vec4(p, 1.0);
        vAway = length(eye.xyz);
        gl_Position = projectionMatrix * eye;
      }`,
    fragmentShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vColor;
      varying float vAway;
      varying float vFlat;
      ${LIGHT}
      ${FOG}
      void main() {
        ${rand ? 'vec3 color = mix(vec3(0.16, 0.2, 0.36), vColor * vec3(0.26, 0.4, 0.5), 0.5);' : 'vec3 light = stufen(normalize(vN), 1.0, 0.0);\n        vec3 color = min(vColor * (vFlat > 0.5 ? vec3(1.0) : light), 1.0);'}
        gl_FragColor = vec4(mix(color, ${vec3(HAZE)}, dunst(vAway)), 1.0);
      }`,
  });
}

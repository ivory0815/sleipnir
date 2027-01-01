import type { SectionKind, SectionSpan } from '../ride/sections';
import type { TreeKind } from '../real/types';

/** Was in einem Abschnitt der erfundenen Landschaft wächst und liegt. */
export interface Bewuchs {
  /** Baumdichte 0 bis 1. Ab WALD steht Wald. */
  trees: number;
  species: Readonly<Partial<Record<TreeKind, number>>>;
  /** Anteil Felsbrocken und Geröll. */
  stones: number;
  /** Was die Felder tragen; ohne Angabe gibt es keine. null = Wiese dazwischen. Namen wie in malen.ts. */
  crops?: readonly (string | null)[];
  /** Boden abseits der Felder, sonst Wiese. */
  ground?: 'heide' | 'geroell';
  /** Schneeflecken. */
  snow?: true;
  /** Kleine Bäume: offene Höhe. */
  bare?: true;
}

/** Ab dieser Dichte liegt Waldboden. */
export const WALD = 0.4;

export const BEWUCHS: Readonly<Record<SectionKind, Bewuchs>> = {
  dorf: { trees: 0.16, species: { oak: 4, birch: 3, bush: 4 }, stones: 0 },
  felder: { trees: 0.05, species: { oak: 3, bush: 6 }, stones: 0, crops: ['weizen', 'acker', 'raps', 'rueben', 'gerste', 'stoppeln', 'weizen', 'klee'] },
  allee: { trees: 0.06, species: { birch: 4, bush: 4 }, stones: 0, crops: ['klee', 'gerste', null, 'rueben', 'raps', null, 'stoppeln'] },
  auwiese: { trees: 0.13, species: { birch: 6, oak: 2, bush: 6 }, stones: 0.05, crops: [null, 'klee', null, 'phacelia', null, null, 'stoppeln'] },
  windpark: { trees: 0.04, species: { bush: 5, pine: 2 }, stones: 0.05, crops: ['raps', null, 'weizen', 'acker', 'klee', 'gerste'] },
  birken: { trees: 0.62, species: { birch: 9, bush: 2, oak: 1 }, stones: 0.1 },
  weiler: { trees: 0.18, species: { oak: 6, birch: 1, bush: 4 }, stones: 0.05 },
  weiden: { trees: 0.08, species: { oak: 5, bush: 5 }, stones: 0.15, crops: [null, 'klee', null, 'weizen', null, 'acker', 'gerste'] },
  eichen: { trees: 0.5, species: { oak: 6, bush: 3, birch: 2 }, stones: 0.15 },
  blumen: { trees: 0.07, species: { oak: 4, bush: 4 }, stones: 0.05, crops: [null, 'phacelia', null, 'mohn', 'raps', 'klee'] },
  herbst: { trees: 0.6, species: { herbst: 9, birch: 1, bush: 2 }, stones: 0.15 },
  tal: { trees: 0.14, species: { pine: 4, birch: 3, bush: 4 }, stones: 0.15 },
  bergwald: { trees: 0.62, species: { pine: 10, bush: 1 }, stones: 0.3 },
  kiefern: { trees: 0.5, species: { pine: 9, birch: 1, bush: 2 }, stones: 0.4 },
  geroell: { trees: 0.06, species: { pine: 3, bush: 5 }, stones: 1, ground: 'heide', bare: true },
  pass: { trees: 0.02, species: { bush: 3, pine: 1 }, stones: 1, ground: 'geroell', snow: true, bare: true },
  ufer: { trees: 0.15, species: { birch: 5, bush: 6, oak: 1 }, stones: 0.1 },
};

/** Abschnitte der Fjellrunde: Dorf, Weiden, Bergwald, Hochfläche, Kiefern, Herbsthang, See, Blumenwiesen. */
export const FJELL_SPANS: readonly SectionSpan[] = [
  { kind: 'dorf', from: 0 }, { kind: 'weiden', from: 440 }, { kind: 'bergwald', from: 930 }, { kind: 'geroell', from: 1800 },
  { kind: 'kiefern', from: 2720 }, { kind: 'herbst', from: 3250 }, { kind: 'ufer', from: 3920 }, { kind: 'blumen', from: 4480 }, { kind: 'dorf', from: 4960 },
];

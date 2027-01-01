/** Abfolge der Landschaft entlang einer Strecke, ohne Three.js: 3D-Welt und Ton lesen dasselbe. */

export type ThemeName = 'flach' | 'huegel' | 'berg';
export type SectionKind =
  | 'dorf' | 'felder' | 'allee' | 'auwiese' | 'windpark' | 'birken'
  | 'weiler' | 'weiden' | 'eichen' | 'blumen' | 'herbst'
  | 'tal' | 'bergwald' | 'kiefern' | 'geroell' | 'pass'
  /** Nur mit echter Umgebung. */
  | 'ufer';

export interface SectionSpan {
  kind: SectionKind;
  from: number;
}

/** Wie sehr Vögel zu hören sind. */
const BIRDS: Readonly<Record<SectionKind, number>> = {
  dorf: 0.4, felder: 0.45, allee: 0.7, auwiese: 0.6, windpark: 0.3, birken: 0.9,
  weiler: 0.45, weiden: 0.45, eichen: 0.9, blumen: 0.55, herbst: 0.8,
  tal: 0.5, bergwald: 1, kiefern: 0.8, geroell: 0.25, pass: 0.1, ufer: 0.55,
};

const CYCLES: Readonly<Record<Exclude<ThemeName, 'berg'>, readonly SectionKind[]>> = {
  flach: ['dorf', 'felder', 'allee', 'auwiese', 'windpark', 'birken', 'felder', 'auwiese', 'allee'],
  huegel: ['weiler', 'weiden', 'eichen', 'blumen', 'herbst', 'weiden', 'eichen'],
};
/** Höhenstufen am Berg: bis zu diesem Anteil zwischen tiefstem und höchstem Punkt. */
const ZONES: readonly (readonly [until: number, kind: SectionKind])[] = [
  [0.1, 'tal'], [0.45, 'bergwald'], [0.68, 'kiefern'], [0.88, 'geroell'], [Infinity, 'pass'],
];
const SHORTEST = 450;

/** Fester Ablauf je Strecke. share liefert die Höhe zwischen tiefstem (0) und höchstem Punkt (1). */
export function planSections(theme: ThemeName, length: number, share: (along: number) => number): SectionSpan[] {
  const spans: SectionSpan[] = [];
  if (theme === 'berg') {
    for (let along = 0; along === 0 || along < length - SHORTEST; along += 50) {
      const height = share(along);
      const kind = ZONES.find(([until]) => height < until)![1];
      const last = spans.at(-1);
      if (last && (last.kind === kind || along - last.from < SHORTEST)) continue;
      spans.push({ kind, from: along });
    }
    return spans;
  }
  const cycle = CYCLES[theme];
  for (let along = 0, index = 0; index === 0 || along < length - SHORTEST; index++) {
    spans.push({ kind: cycle[index % cycle.length]!, from: along });
    // Das Dorf am Start ist kurz, sonst wechselnde Längen ohne Zufall.
    along += index === 0 ? 480 : 620 + ((index * 337) % 480);
  }
  return spans;
}

/** Index des Abschnitts an einem Streckenmeter. */
export function spanAt(spans: readonly { from: number }[], along: number): number {
  let low = 0;
  let high = spans.length;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (spans[middle]!.from <= along) low = middle;
    else high = middle;
  }
  return low;
}

/** Lautstärke der Vögel, über 120 m zum nächsten Abschnitt überblendet. */
export function birdsOf(spans: readonly SectionSpan[], along: number): number {
  const index = spanAt(spans, along);
  const here = BIRDS[spans[index]!.kind];
  const next = spans[index + 1];
  if (!next) return here;
  return here + (BIRDS[next.kind] - here) * Math.min(1, Math.max(0, (along - next.from + 120) / 120));
}

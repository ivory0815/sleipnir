import type { SectionKind, SectionSpan, ThemeName } from './sections';

/**
 * Echte Umgebung einer Tour, beim Import aus OpenStreetMap gelesen und mit der Strecke gespeichert.
 * Zugeordnet wird über Streckenmeter und Seite, denn die 3D-Straße hat nicht den echten Verlauf.
 */
export interface Surroundings {
  /** Ein Buchstabe (Cover) je Zelle von rund 50 m, in Fahrtrichtung links und rechts der Straße. */
  left: string;
  right: string;
  spots: Spot[];
  /** Zeitpunkt der letzten Abfrage. */
  loadedAt: number;
  /** Häuser und Abzweige. Fehlt bei Umgebungen, die vorher geladen wurden: Dort füllt die Welt Orte gleichmäßig auf. */
  plan?: Plan;
}

/** Was in der Karte einen festen Ort hat, nach Streckenmetern. Zahlenreihen, damit es klein bleibt: im dichten Ort rund 4 KB je km. */
export interface Plan {
  /** Je Zelle: 1 = Häuser und Abzweige sind abgefragt, ? = noch nicht. */
  cells: string;
  buildings: Building[];
  branches: Branch[];
}

/**
 * side = Abstand der Mitte von der Straße, rechts positiv. turn = Richtung der langen Seite zur Fahrtrichtung,
 * im Uhrzeigersinn, 0 bis 179 Grad. kind: 0 = Wohnhaus, 1 = Schuppen und Garage, 2 = Scheune, 3 = Kirche, 4 = Halle, 5 = großes Haus.
 */
export type Building = [along: number, side: number, turn: number, long: number, wide: number, kind: 0 | 1 | 2 | 3 | 4 | 5];

/** turn = Richtung des Abzweigs zur Fahrtrichtung in Grad, rechts positiv; wide in dm. */
export type Branch = [along: number, turn: number, wide: number, long: number];

/**
 * b = bebaut, f = Acker, g = Wiese, w = Wald, n = Nadelwald, l = Laubwald, v = Reben, h = Gebüsch und Heide,
 * r = Fels, s = Wasser, . = in der Karte steht nichts, ? = noch nicht abgefragt
 */
export type Cover = 'b' | 'f' | 'g' | 'w' | 'n' | 'l' | 'v' | 'h' | 'r' | 's' | '.' | '?';

export interface Spot {
  kind: 'kirche' | 'bruecke' | 'haus';
  along: number;
  /** Abstand zur Straße, rechts positiv; bei Brücken 0. */
  side: number;
}

/** Ort des Kartennullpunkts einer importierten Strecke. middle = Breite, mit der die Karte gestaucht ist. */
export interface Origin {
  lat: number;
  lon: number;
  middle: number;
}

const CELL = 50;
/** Kürzere Stücke gehen im Nachbarn auf: Felder und Übergänge brauchen Platz. */
const SHORTEST = 150;
/** Nach so vielen Metern wechselt langer Wald oder langes Grünland das Aussehen. */
const CHANGE = 1200;

export const cellCount = (length: number): number => Math.max(1, Math.round(length / CELL));

export function emptySurroundings(length: number): Surroundings {
  const open = '?'.repeat(cellCount(length));
  return { left: open, right: open, spots: [], loadedAt: 0 };
}

/** Landschaft und Orte sind überall bekannt. */
export const isComplete = ({ left }: Surroundings): boolean => !left.includes('?');
/** Dazu auch Häuser und Abzweige: Es gibt nichts mehr abzufragen. */
export const isCurrent = (surroundings: Surroundings): boolean => !openCells(surroundings).includes('?');

/** ? = In dieser Zelle fehlt noch etwas. */
export const openCells = ({ left, plan }: Surroundings): string => (plan ? [...left].map((letter, index) => (letter === '?' ? '?' : plan.cells[index])).join('') : '?'.repeat(left.length));

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Prüft Gespeichertes. null = unbrauchbar, die Strecke behält dann die erfundene Landschaft. */
export function checkSurroundings(value: unknown, length: number): Surroundings | null {
  if (typeof value !== 'object' || value === null) return null;
  const { left, right, spots, loadedAt } = value as Record<string, unknown>;
  const row = (text: unknown): text is string => typeof text === 'string' && text.length === cellCount(length) && /^[bfgwnlvhrs.?]+$/.test(text);
  if (!row(left) || !row(right) || !Array.isArray(spots) || spots.length > 20_000) return null;
  const checked: Spot[] = [];
  for (const spot of spots as unknown[]) {
    if (typeof spot !== 'object' || spot === null) return null;
    const { kind, along, side } = spot as Record<string, unknown>;
    if ((kind !== 'kirche' && kind !== 'bruecke' && kind !== 'haus') || !finite(along) || along < 0 || along > length || !finite(side) || Math.abs(side) > 500) return null;
    checked.push({ kind, along, side });
  }
  const plan = checkPlan((value as Record<string, unknown>)['plan'], length);
  return { left, right, spots: checked, loadedAt: finite(loadedAt) ? loadedAt : 0, ...(plan && { plan }) };
}

/** Ein kaputter Plan kostet nur Häuser und Abzweige, nicht die Umgebung. */
function checkPlan(value: unknown, length: number): Plan | null {
  if (typeof value !== 'object' || value === null) return null;
  const { cells, buildings, branches } = value as Record<string, unknown>;
  if (typeof cells !== 'string' || cells.length !== cellCount(length) || !/^[1?]+$/.test(cells)) return null;
  /** Zahlen in ihren Grenzen, nach Streckenmetern geordnet. */
  const rows = (list: unknown, limits: readonly (readonly [number, number])[]): number[][] | null => {
    if (!Array.isArray(list) || list.length > 100_000) return null;
    let last = 0;
    for (const row of list as unknown[]) {
      if (!Array.isArray(row) || row.length !== limits.length + 1 || !row.every(finite)) return null;
      const [along, ...rest] = row as number[];
      if (along! < last || along! > length || rest.some((number, index) => number < limits[index]![0] || number > limits[index]![1])) return null;
      last = along!;
    }
    return (list as number[][]).map((row) => [...row]);
  };
  const houses = rows(buildings, [[-250, 250], [0, 180], [1, 250], [1, 250], [0, 5]]);
  const roads = rows(branches, [[-180, 180], [20, 120], [1, 250]]);
  if (!houses || !roads || houses.some(([, , , , , kind]) => !Number.isInteger(kind))) return null;
  return { cells, buildings: houses as Building[], branches: roads as Branch[] };
}

export function checkOrigin(value: unknown): Origin | null {
  if (typeof value !== 'object' || value === null) return null;
  const { lat, lon, middle } = value as Record<string, unknown>;
  if (!finite(lat) || !finite(lon) || !finite(middle) || Math.abs(lat) > 90 || Math.abs(lon) > 180 || Math.abs(middle) > 90) return null;
  return { lat, lon, middle };
}

/** Umgebung für hin und zurück: Auf dem Rückweg sind die Seiten vertauscht. */
export function thereAndBack({ left, right, spots, loadedAt, plan }: Surroundings, length: number): Surroundings {
  const back = (row: string): string => [...row].reverse().join('');
  return {
    left: left + back(right),
    right: right + back(left),
    spots: [...spots, ...spots.map(({ kind, along, side }) => ({ kind, along: length * 2 - along, side: -side })).reverse()],
    loadedAt,
    ...(plan && {
      plan: {
        cells: plan.cells + back(plan.cells),
        // Die Richtung einer Hauswand bleibt gegenüber der umgedrehten Fahrtrichtung dieselbe, ein Abzweig zeigt andersherum.
        buildings: [...plan.buildings, ...plan.buildings.map(([along, side, ...rest]): Building => [length * 2 - along, -side, ...rest]).reverse()],
        branches: [...plan.branches, ...plan.branches.map(([along, turn, ...rest]): Branch => [length * 2 - along, turn > 0 ? turn - 180 : turn + 180, ...rest]).reverse()],
      },
    }),
  };
}

const WOODS: Readonly<Record<'w' | 'n' | 'l', readonly SectionKind[]>> = {
  w: ['birken', 'bergwald', 'eichen'], n: ['bergwald', 'kiefern'], l: ['eichen', 'birken'],
};
const GRASS: Readonly<Record<ThemeName, readonly SectionKind[]>> = {
  flach: ['auwiese', 'weiden'], huegel: ['weiden', 'auwiese'], berg: ['tal', 'weiden'],
};

/** Welche Landschaft der App zu dem passt, was in der Karte steht. invented = erfundene Landschaft an dieser Stelle. */
function kindOf(cover: Cover, theme: ThemeName, along: number, invented: SectionKind): SectionKind {
  const turn = <T>(kinds: readonly T[]): T => kinds[Math.floor(along / CHANGE) % kinds.length]!;
  switch (cover) {
    case 'b': return 'dorf';
    case 'f': return 'felder';
    case 'g': return turn(GRASS[theme]);
    case 'w': case 'n': case 'l': return turn(WOODS[cover]);
    case 'v': return 'blumen';
    case 'h': return theme === 'berg' ? 'geroell' : 'weiden';
    case 'r': return 'geroell';
    case 's': return 'ufer';
    case '.': return theme === 'berg' ? invented : theme === 'flach' ? 'felder' : 'weiden';
    case '?': return invented;
  }
}

/** Abschnitte einer Seite. */
export function planSide(row: string, theme: ThemeName, length: number, inventedAt: (along: number) => SectionKind): SectionSpan[] {
  const cell = length / row.length;
  const runs: { kind: SectionKind; cells: number }[] = [];
  for (const [index, letter] of [...row].entries()) {
    const along = (index + 0.5) * cell;
    const kind = kindOf(letter as Cover, theme, along, inventedAt(along));
    const last = runs.at(-1);
    if (last?.kind === kind) last.cells++;
    else runs.push({ kind, cells: 1 });
  }
  // Das kürzeste Stück zuerst: Es fällt an den längeren Nachbarn.
  const least = Math.round(SHORTEST / cell);
  while (runs.length > 1) {
    let at = 0;
    for (let index = 1; index < runs.length; index++) if (runs[index]!.cells < runs[at]!.cells) at = index;
    const { cells } = runs[at]!;
    if (cells >= least) break;
    const [before, after] = [runs[at - 1], runs[at + 1]];
    if (before && after && before.kind === after.kind) {
      before.cells += cells + after.cells;
      runs.splice(at, 2);
    } else {
      (before && (!after || before.cells >= after.cells) ? before : after!).cells += cells;
      runs.splice(at, 1);
    }
  }
  let from = 0;
  return runs.map(({ kind, cells }) => {
    const span = { kind, from };
    from += cells * cell;
    return span;
  });
}

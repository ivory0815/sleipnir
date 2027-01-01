import { Bins, boxOf, clamp, hash, inside, Raster, type Box } from '../../real/geometry';
import { BLOCK, type Block, type House, type Point2, type Stroke } from '../../real/types';

/*
 * Was wo liegt. Die Karte kennt Ackerland nur als große Fläche; hier wird es in Schläge mit eigener Frucht und Richtung
 * geteilt. Alles hängt nur vom Ort ab: Nachbarblöcke malen denselben Schlag, und jede Fahrt sieht gleich aus.
 */

/** Drehung aller Schläge gegen die Karte, rad. */
const TILT = 0.42;
const [COS, SIN] = [Math.cos(TILT), Math.sin(TILT)];
/** Tiefe einer Reihe von Schlägen, m, und Breiten der Schläge darin. */
const DEEP = 150;
const WIDE = [64, 90, 120, 150] as const;
/** Grasstreifen am Rand eines Schlags, m. Neben jeder dritten Reihe läuft ein Feldweg. */
const RAIN = 0.8;
const LANE = 2.6;
const LANES = 3;
const CROPS = ['weizen', 'mais', 'gerste', 'rueben', 'stoppeln', 'weizen', 'raps', 'acker', 'klee', 'kartoffeln', 'gerste', 'acker'] as const;

const turned = (u: number, v: number): Point2 => [u * COS - v * SIN, u * SIN + v * COS];
const rowEdge = (row: number): number => row * DEEP + (hash(row, 71) - 0.5) * 60;
const widthOf = (row: number): number => WIDE[Math.floor(hash(row, 5) * WIDE.length)]!;
const cutEdge = (row: number, column: number): number => (column + (hash(column, row * 3 + 1) - 0.5) * 0.5) * widthOf(row);

export interface Schlag { crop: string; angle: number; ring: Point2[]; /** Blühstreifen an einer Seite. */ strip: Point2[] | null }

function schlag(row: number, column: number): Schlag {
  const [v0, v1] = [rowEdge(row) + (row % LANES === 0 ? LANE : RAIN), rowEdge(row + 1) - ((row + 1) % LANES === 0 ? LANE : RAIN)];
  const [u0, u1] = [cutEdge(row, column) + RAIN, cutEdge(row, column + 1) - RAIN];
  // Nachbarn tragen selten dieselbe Frucht.
  const crop = CROPS[(((column * 5 + row * 7 + Math.floor(hash(row, column) * 3)) % CROPS.length) + CROPS.length) % CROPS.length]!;
  const ring = [turned(u0, v0), turned(u1, v0), turned(u1, v1), turned(u0, v1)];
  const strip = hash(column, row * 5 + 2) < 0.3 ? [turned(u0, v0), turned(u0 + 3.5, v0), turned(u0 + 3.5, v1), turned(u0, v1)] : null;
  return { crop, angle: TILT + (hash(row * 3, column) < 0.8 ? Math.PI / 2 : 0), ring, strip };
}

const placeOf = (x: number, z: number): { row: number; column: number; u: number; v: number } => {
  const [u, v] = [x * COS + z * SIN, -x * SIN + z * COS];
  let row = Math.floor(v / DEEP);
  while (v < rowEdge(row)) row--;
  while (v >= rowEdge(row + 1)) row++;
  let column = Math.floor(u / widthOf(row));
  while (u < cutEdge(row, column)) column--;
  while (u >= cutEdge(row, column + 1)) column++;
  return { row, column, u, v };
};

/** Frucht auf Ackerland an einem Ort; null = Rain, Feldweg oder Blühstreifen. */
export function fruchtAt(x: number, z: number): string | null {
  const { row, column } = placeOf(x, z);
  const { crop, ring, strip } = schlag(row, column);
  return inside([ring], x, z) && !(strip && inside([strip], x, z)) ? crop : null;
}

/** Schläge und Feldwege, die ein Rechteck berühren. */
export function schlaegeIn([x0, z0, x1, z1]: Box): { felder: Schlag[]; wege: Point2[][] } {
  const corners = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]] as const;
  const [us, vs] = [corners.map(([x, z]) => x * COS + z * SIN), corners.map(([x, z]) => -x * SIN + z * COS)];
  const [u0, u1, v0, v1] = [Math.min(...us), Math.max(...us), Math.min(...vs), Math.max(...vs)];
  const [felder, wege]: [Schlag[], Point2[][]] = [[], []];
  for (let row = Math.floor(v0 / DEEP) - 1; rowEdge(row) <= v1; row++) {
    if (rowEdge(row + 1) < v0) continue;
    if (row % LANES === 0) wege.push([turned(u0 - 5, rowEdge(row)), turned(u1 + 5, rowEdge(row))]);
    const wide = widthOf(row);
    for (let column = Math.floor(u0 / wide) - 1; cutEdge(row, column) <= u1; column++) if (cutEdge(row, column + 1) >= u0) felder.push(schlag(row, column));
  }
  return { felder, wege };
}

/** Richtung der längsten Kante: So laufen die Reihen auf Feldern mit eigenem Umriss. */
export function laengs(ring: readonly Point2[]): number {
  let [most, angle] = [0, 0];
  ring.forEach(([x, z], i) => {
    const [u, v] = ring[(i + 1) % ring.length]!;
    const long = Math.hypot(u - x, v - z);
    if (long > most) [most, angle] = [long, Math.atan2(v - z, u - x)];
  });
  return angle;
}

/** Näher an einem Haus ist Ort, m: Dort gibt es Gehwege. */
const SETTLED = 34;
/** So weit um ein Haus liegt Hof, wo die Karte sonst nichts kennt, m. */
export const YARD = 9;

/** Häuser nach Ort. */
export class Siedlung {
  private readonly bins = new Bins<Point2[]>(32);

  constructor(houses: Iterable<Pick<House, 'ring'>>) {
    for (const { ring } of houses) {
      const [x0, z0, x1, z1] = boxOf(ring);
      this.bins.put([x0 - SETTLED, z0 - SETTLED, x1 + SETTLED, z1 + SETTLED], ring);
    }
  }

  /** Steht hier im Umkreis ein Haus? */
  near(x: number, z: number, by = SETTLED): boolean {
    return this.bins.at(x, z).some((ring) => ring.some((a, i) => {
      const b = ring[(i + 1) % ring.length]!;
      const [dx, dz] = [b[0] - a[0], b[1] - a[1]];
      const t = clamp(((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1), 0, 1);
      return Math.hypot(a[0] + dx * t - x, a[1] + dz * t - z) < by;
    }));
  }

  /** Gehwege und Bordsteine nur im Ort: Straßen über Land verlieren sie, wo kein Haus steht. */
  strassen(strokes: readonly Stroke[]): Stroke[] {
    return strokes.flatMap((stroke) => {
      if (!stroke.walk) return [stroke];
      const parts: Stroke[] = [];
      for (let i = 1; i < stroke.line.length; i++) {
        const [a, b] = [stroke.line[i - 1]!, stroke.line[i]!];
        const count = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 25));
        for (let k = 0; k < count; k++) {
          const at = (t: number): Point2 => (t === 0 ? a : t === count ? b : [a[0] + ((b[0] - a[0]) * t) / count, a[1] + ((b[1] - a[1]) * t) / count]);
          const [p, q] = [at(k), at(k + 1)];
          const walk = this.near((p[0] + q[0]) / 2, (p[1] + q[1]) / 2);
          const last = parts.at(-1);
          if (last?.walk === walk) {
            // Zwischenpunkte fallen wieder weg: Knicke bleiben, wo die Karte sie hat.
            if (k > 0) last.line[last.line.length - 1] = q;
            else last.line.push(q);
          } else parts.push({ ...stroke, walk, line: [p, q] });
        }
      }
      return parts;
    });
  }
}

/** Oberflächen im Raster. 0 = Die Karte kennt nichts. */
const NAMES = ['', 'haus', 'wasser', 'hof', 'wiese', 'rasen', 'park', 'garten', 'koppel', 'wald', 'busch', 'heide', 'geroell', 'acker', 'weizen', 'gerste', 'raps', 'rueben', 'klee', 'stoppeln', 'phacelia', 'mohn', 'schnee', 'sand', 'platz', 'platzrot', 'parken', 'schotter', 'brache', 'asphalt', 'landstrasse', 'radweg', 'kiesweg', 'pflaster', 'platten', 'gleis'] as const;
export type Flaeche = (typeof NAMES)[number];
const CODE = new Map<string, number>(NAMES.map((name, i) => [name, i]));
const GRASSY: ReadonlySet<string> = new Set(['', 'wiese', 'rasen', 'park', 'garten', 'koppel', 'wald', 'busch', 'heide']);
const WAYS: ReadonlySet<string> = new Set(['asphalt', 'landstrasse', 'radweg', 'kiesweg', 'pflaster', 'platten', 'gleis']);
export const isWeg = (name: string): boolean => WAYS.has(name);
export const isGras = (name: string): boolean => GRASSY.has(name);

/** Was auf jedem Quadratmeter eines Blocks liegt, in der Reihenfolge des Malens. */
export class Flur {
  private readonly cells: Raster;

  /** schlaege = Ackerland ist in Schläge geteilt (echte Strecken). */
  constructor({ bx, bz, areas, waters, houses }: Pick<Block, 'bx' | 'bz' | 'areas' | 'waters' | 'houses'>, strokes: readonly Stroke[], private readonly schlaege: boolean) {
    const cells = (this.cells = new Raster(bx * BLOCK + 0.5, bz * BLOCK + 0.5, 1, BLOCK, BLOCK));
    const code = (kind: string): number => CODE.get(kind) ?? CODE.get('platz')!;
    for (const { ring } of houses) cells.stroke([...ring, ring[0]!], YARD, code('hof'));
    for (const { kind, rings } of areas) cells.fill(rings, code(kind));
    for (const { kind, width, line, walk } of strokes) {
      if (walk) cells.stroke(line, width / 2 + 3.2, code('platten'));
      cells.stroke(line, width / 2 + 0.3, code(kind));
    }
    for (const { rings } of waters) cells.fill(rings, code('wasser'));
    for (const { ring, holes, style } of houses) if (style !== 'dach') cells.fill([ring, ...holes], code('haus'));
  }

  /** Trägt in ein Bild mit einem Bit je Quadratmeter ein, wo Gras wächst, das die Karte nicht kennt. */
  begruenen(green: Uint8Array): void {
    const { cells } = this.cells;
    for (let at = 0; at < cells.length; at++) if (GRASSY.has(NAMES[cells[at]!]!)) green[at >> 3]! |= 1 << (at & 7);
  }

  /** Fläche an einem Ort; auf Ackerland die Frucht, am Rain Wiese. */
  at(x: number, z: number): Flaeche {
    const name = NAMES[this.cells.at(x, z)]!;
    return name === 'acker' && this.schlaege ? ((fruchtAt(x, z) as Flaeche | null) ?? 'wiese') : name;
  }
}

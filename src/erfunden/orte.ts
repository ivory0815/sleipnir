import type { CoursePoint } from '../ride/course';
import type { Track } from '../ride/route';
import type { Building, Plan } from '../ride/surroundings';
import { createRandom } from '../scene/random';
import { beside, ROAD_HALF, type StreckenGelaende } from './gelaende';

/**
 * Ortsplan einer Strecke mit echter Umgebung: Häuser und Abzweige aus der Karte, umgerechnet auf die 3D-Straße.
 * Die verläuft weicher als die echte. Was dadurch aneinanderstieße, rückt ein Stück oder fällt weg.
 */

/** Ein Haus auf der Strecke. along und side gelten für die Mitte seines Umrisses. */
export interface Home {
  along: number;
  side: number;
  /** Richtung der Front zur Fahrtrichtung, im Uhrzeigersinn, rad. */
  turn: number;
  /** Breite der Front und Tiefe dahinter, m. */
  width: number;
  depth: number;
  kind: Building[5];
  /** Fester Zufall 0..1 für Farben. */
  pick: number;
}

/** Abzweig: gerades Stück Straße, das im Gelände ausläuft. */
export interface Arm {
  along: number;
  /** -1 = links, 1 = rechts. */
  face: -1 | 1;
  /** Richtung zur Fahrtrichtung, im Uhrzeigersinn, rad. */
  turn: number;
  half: number;
  /** Ab dem Rand der Fahrbahn, m. */
  length: number;
  /** An Wasser und Gelände angepasst (reach). */
  measured: boolean;
}

export interface Places {
  homes: readonly Home[];
  arms: readonly Arm[];
  /** Sind an diesem Streckenmeter (ohne Runden) Häuser und Abzweige abgefragt? */
  known(along: number): boolean;
}

/** Vorderkante eines Hauses mindestens so weit von der Straßenmitte, m: hinter Laternen und Zaun. */
export const FRONT = 7.5;
/** Rund um Start und Ziel stehen Tor, Fahnen und Zuschauer, m. */
const QUIET = 70;
/** Luft zwischen zwei Häusern, m. */
const GAP = 0.6;
/** Hier wird bei Platzmangel gerückt: vor, zurück, nach hinten, m. */
const SHIFTS = [[0, 0], [3, 0], [-3, 0], [0, 3], [6, 0], [-6, 0], [0, 7]] as const;
const FLATTEST = (28 / 180) * Math.PI;
const LONGEST = 80;
/** Kürzer lohnt sich ein Abzweig nicht, m. */
const STUB = 18;

const clamp = (value: number, least: number, most: number): number => Math.min(most, Math.max(least, value));

/** Rechteck in der Ebene: Mitte, Achsen der Breite und der Tiefe, halbe Maße. */
export interface Footing {
  x: number;
  z: number;
  ux: number;
  uz: number;
  a: number;
  b: number;
}

/** Umriss eines Hauses, dessen Straßenpunkt point ist. */
export function footingOf(point: CoursePoint, { side, turn, width, depth }: Pick<Home, 'side' | 'turn' | 'width' | 'depth'>): Footing {
  const { x, z } = beside(point, side);
  // Die Breite liegt quer zur Front.
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  return { x, z, ux: point.dirX * sin + point.dirZ * cos, uz: point.dirZ * sin - point.dirX * cos, a: width / 2, b: depth / 2 };
}

export function cornersOf({ x, z, ux, uz, a, b }: Footing): { x: number; z: number }[] {
  return [[-a, -b], [a, -b], [a, b], [-a, b]].map(([u, v]) => ({ x: x + ux * u! - uz * v!, z: z + uz * u! + ux * v! }));
}

/** Kommen sich zwei Rechtecke näher als gap? */
export function touching(one: Footing, two: Footing, gap: number): boolean {
  const [dx, dz] = [two.x - one.x, two.z - one.z];
  for (const { ux, uz } of [one, two]) {
    for (const [px, pz] of [[ux, uz], [-uz, ux]] as const) {
      const reach = [one, two].reduce((sum, { ux: x, uz: z, a, b }) => sum + a * Math.abs(x * px + z * pz) + b * Math.abs(-z * px + x * pz), 0);
      if (Math.abs(dx * px + dz * pz) >= reach + gap) return false;
    }
  }
  return true;
}

/** Abstand eines Punkts zum Rechteck, innen 0. */
function outside({ x, z, ux, uz, a, b }: Footing, px: number, pz: number): number {
  const [dx, dz] = [px - x, pz - z];
  return Math.hypot(Math.max(0, Math.abs(dx * ux + dz * uz) - a), Math.max(0, Math.abs(dz * ux - dx * uz) - b));
}

/** Mittellinie eines Abzweigs: Punkt r Meter ab der Straßenmitte. start = dort beginnt er am Rand der Fahrbahn. */
export function armLine(point: CoursePoint, { turn }: Arm): { x: number; z: number; dirX: number; dirZ: number; start: number } {
  const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
  return { x: point.x, z: point.z, dirX: point.dirX * cos - point.dirZ * sin, dirZ: point.dirZ * cos + point.dirX * sin, start: ROAD_HALF / Math.abs(sin) };
}

/** Breite im Verhältnis zur üblichen: An der Einmündung öffnet sich der Trichter. off = Abstand zum Fahrbahnrand, m. */
export function flare(off: number): number {
  const t = clamp(off / 7, 0, 1);
  return 1.9 - 0.9 * t * t * (3 - 2 * t);
}

const cache = new WeakMap<Track, Places>();

/** null = Strecke ohne Häuser und Abzweige aus der Karte. */
export function placesOf(track: Track): Places | null {
  const { surroundings } = track.data;
  if (!surroundings?.plan) return null;
  let places = cache.get(track);
  if (!places) cache.set(track, (places = arrange(track, surroundings.plan)));
  return places;
}

function arrange(track: Track, plan: Plan): Places {
  const { length } = track;
  const { cells } = plan;
  const known = (along: number): boolean => cells[clamp(Math.floor((along / length) * cells.length), 0, cells.length - 1)] === '1';
  const arms = arrangeArms(track, plan);
  const buildings: Building[] = [...plan.buildings];
  // Kirchen abseits der abgefragten Häuser stehen nur als Ort in der Karte.
  for (const { kind, along, side } of track.data.surroundings!.spots) {
    if (kind !== 'kirche' || !known(along) || plan.buildings.some(([at, , , , , own]) => own === 3 && Math.abs(at - along) < 150)) continue;
    buildings.push([along, Math.sign(side) * Math.max(25, Math.abs(side)), 90, 26, 14, 3]);
  }
  return { homes: arrangeHomes(track, buildings, arms), arms, known };
}

function arrangeArms(track: Track, plan: Plan): Arm[] {
  const arms: { arm: Arm; line: ReturnType<typeof armLine> }[] = [];
  for (const [along, degrees, wide, long] of plan.branches) {
    if (along < QUIET || along > track.length - QUIET || degrees === 0) continue;
    const face = degrees < 0 ? -1 : 1;
    const turn = face * clamp((Math.abs(degrees) / 180) * Math.PI, FLATTEST, Math.PI - FLATTEST);
    const arm: Arm = { along, face, turn, half: clamp(wide / 20, 1.8, 3.4), length: Math.min(LONGEST, long), measured: false };
    const line = armLine(track.at(along), arm);
    // Zwei Abzweige, die aufeinander zulaufen: Der spätere endet vorher.
    for (const { arm: other, line: own } of arms.slice(-6)) {
      if (other.face !== face) continue;
      for (let r = line.start; r < line.start + arm.length; r += 3) {
        const [dx, dz] = [line.x + line.dirX * r - own.x, line.z + line.dirZ * r - own.z];
        const on = clamp(dx * own.dirX + dz * own.dirZ, own.start, own.start + other.length);
        if (Math.hypot(dx - own.dirX * on, dz - own.dirZ * on) < arm.half + other.half + 2) arm.length = Math.max(0, r - line.start - 3);
      }
    }
    if (arm.length >= STUB) arms.push({ arm, line });
  }
  return arms.map(({ arm }) => arm);
}

/** Kürzt einen Abzweig vor Wasser, vor steilem Hang und wo er der Straße wieder nahe käme. 0 = Hier passt keiner. */
export function reach(track: Track, terrain: StreckenGelaende, arm: Arm): number {
  if (arm.measured) return arm.length;
  arm.measured = true;
  if (terrain.waters.bridgeNear(arm.along, 30)) return (arm.length = 0);
  const { x, z, dirX, dirZ, start } = armLine(track.at(arm.along), arm);
  let last = terrain.at(x + dirX * start, z + dirZ * start);
  for (let r = 4; r <= arm.length + 4; r += 4) {
    const next = terrain.at(x + dirX * (start + r), z + dirZ * (start + r));
    if (next.wet > 0 || next.road < last.road + 0.4 || Math.abs(next.height - last.height) > 1.4) {
      arm.length = r - 8;
      break;
    }
    last = next;
  }
  return arm.length < STUB ? (arm.length = 0) : arm.length;
}

interface Shape {
  turn: number;
  width: number;
  depth: number;
}

/** Wie herum das Haus steht: Front an der langen oder an der kurzen Seite, zur Straße gedreht. toRoad = Richtung zur Straße. */
function shapeOf([, , degrees, long, wide, kind]: Building, toRoad: number): Shape {
  const axis = (degrees / 180) * Math.PI;
  const facing = (turn: number): number => Math.cos(turn - toRoad);
  const front = (turn: number): number => (facing(turn) < -1e-6 ? turn + Math.PI : turn);
  const [broad, gable] = [front(axis + Math.PI / 2), front(axis)];
  const [a, b] = [clamp(long, 4, kind === 4 ? 60 : 34), clamp(wide, 4, kind === 4 ? 30 : 18)];
  return facing(broad) >= facing(gable) - 0.3 ? { turn: broad, width: a, depth: b } : { turn: gable, width: b, depth: a };
}

function arrangeHomes(track: Track, buildings: readonly Building[], arms: readonly Arm[]): Home[] {
  const random = createRandom(4711);
  const wanted = buildings.flatMap((building) => {
    const [along, side, degrees, long, wide, kind] = building;
    const pick = random();
    if (along < QUIET - 20 || along > track.length - QUIET + 20) return [];
    const face = Math.sign(side) || 1;
    const across = (turn: number, a: number, b: number): number => (Math.abs(Math.cos(turn)) * a + Math.abs(Math.sin(turn)) * b) / 2;
    // Maßgeblich ist die Vorderkante: Sie sieht man, und das Modell ist oft kleiner als das echte Haus.
    const edge = Math.abs(side) - across((degrees / 180) * Math.PI, wide, long);
    const shape = shapeOf(building, (-face * Math.PI) / 2);
    // Garagen und Schuppen stören mehr, als sie zeigen.
    if (kind === 1) return [];
    const home: Home = { along, side: face * (Math.max(FRONT, edge) + across(shape.turn, shape.width, shape.depth)), ...shape, kind, pick };
    return [{ home, edge: edge + (kind === 3 ? -100 : 0) }];
  });

  /** Aufgestelltes in Kacheln: Nur Nachbarn können anstoßen. */
  const tiles = new Map<string, Footing[]>();
  const SIZE = 80;
  const around = ({ x, z }: Footing): Footing[] => [-1, 0, 1].flatMap((dx) => [-1, 0, 1].flatMap((dz) => tiles.get(`${Math.floor(x / SIZE) + dx} ${Math.floor(z / SIZE) + dz}`) ?? []));
  const lines = arms.map((arm) => ({ arm, line: armLine(track.at(arm.along), arm) }));
  const blocked = (home: Home, footing: Footing): boolean => {
    if (around(footing).some((other) => touching(footing, other, GAP))) return true;
    for (const { arm, line } of lines.slice(firstFrom(arms, home.along - 140))) {
      if (arm.along > home.along + 140) break;
      if (arm.face !== Math.sign(home.side)) continue;
      for (let r = 0; r <= arm.length; r += 2.5) {
        if (outside(footing, line.x + line.dirX * (line.start + r), line.z + line.dirZ * (line.start + r)) < arm.half * flare(r * Math.abs(Math.sin(arm.turn))) + 1.5) return true;
      }
    }
    return false;
  };
  const homes: Home[] = [];
  // Das Nächste an der Straße zuerst: Es behält seinen Platz.
  for (const { home } of wanted.sort((a, b) => a.edge - b.edge || a.home.along - b.home.along)) {
    for (const [on, back] of SHIFTS) {
      const moved: Home = { ...home, along: home.along + on, side: home.side + Math.sign(home.side) * back };
      const footing = footingOf(track.at(moved.along), moved);
      if (blocked(moved, footing)) continue;
      const key = `${Math.floor(footing.x / SIZE)} ${Math.floor(footing.z / SIZE)}`;
      const tile = tiles.get(key);
      if (tile) tile.push(footing);
      else tiles.set(key, [footing]);
      homes.push(moved);
      break;
    }
  }
  return homes.sort((a, b) => a.along - b.along);
}

/** Erster Eintrag ab along in einer nach Streckenmetern geordneten Liste. */
export function firstFrom(list: readonly { along: number }[], along: number): number {
  let [low, high] = [0, list.length];
  while (low < high) {
    const middle = (low + high) >> 1;
    if (list[middle]!.along < along) low = middle + 1;
    else high = middle;
  }
  return low;
}

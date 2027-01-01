import { area, Bins, boxOf, cellKey, clamp, clipRings, closed, cutLine, hash, inside, Raster, ringOf, round, touches, type Box } from './geometry';
import { furnish } from './furniture';
import { AROUND, enclose, houseOf, kindOf, outlineOf, shellsOf, Storeys } from './houses';
import { isRaised } from './clear';
import { isHeavy, isWay, widthOf, yes } from './osm';
import type { PathIndex } from './path';
import { FREE, opened, raisedRoof } from './passage';
import { placePois } from './poi';
import { cutsIn, heightIn, type Shape } from './shape';
import { Shores, type Terrain } from './terrain';
import { BLOCK, REACH, type Block, type Bore, type Deck, type Fill, type House, type Point2, type Point3, type Tags, type Thing, type TreeKind } from './types';

/** Bäume lösen sich früher auf als Häuser, m. */
const TREES = 440;
const SCATTERED = 330;
/** Zäune und Mauern nur nah an der Tour, m. */
const FENCED = 130;
/** Näher an der Tour wird geprüft, ob eine Mauer im Weg steht, m. */
const GATE = 4;
/** Leitlinien, m. */
const LINED = 85;
/** So weit um einen Block zählt mit, was in ihn hineinwirkt, m. */
export const AROUND_BLOCK = AROUND + 10;

const MAJOR = ['primary', 'secondary', 'tertiary', 'residential', 'unclassified', 'living_street', 'secondary_link', 'tertiary_link'];
const has = (value: string | undefined, ...list: readonly string[]): boolean => value !== undefined && list.includes(value);

/** Gemalt wird in dieser Reihenfolge. */
const AREAS: readonly (readonly [wanted: (tags: Tags) => boolean, kind: (tags: Tags) => string])[] = [
  [
    ({ landuse }) => has(landuse, 'residential', 'commercial', 'retail', 'industrial', 'construction', 'brownfield', 'garages', 'institutional', 'education', 'religious', 'railway', 'farmyard'),
    ({ landuse }) => ({ residential: 'hof', railway: 'schotter', brownfield: 'brache', construction: 'brache', farmyard: 'hof' })[landuse!] ?? 'platz',
  ],
  [({ landuse }) => landuse === 'farmland', () => 'acker'],
  [({ landuse, meadow }) => landuse === 'animal_keeping' || (landuse === 'meadow' && meadow === 'paddock'), () => 'koppel'],
  [
    ({ landuse, leisure, natural }) =>
      has(landuse, 'grass', 'meadow', 'allotments', 'cemetery', 'recreation_ground', 'village_green', 'plant_nursery', 'flowerbed', 'orchard', 'vineyard') || has(leisure, 'park', 'garden', 'golf_course') || has(natural, 'grassland', 'heath'),
    ({ landuse, leisure }) => (has(landuse, 'allotments', 'orchard', 'vineyard') ? 'garten' : leisure === 'park' ? 'park' : 'wiese'),
  ],
  [({ natural, landuse }) => has(natural, 'wood', 'scrub', 'shrubbery') || landuse === 'forest', ({ natural }) => (has(natural, 'scrub', 'shrubbery') ? 'busch' : 'wald')],
  [({ leisure, natural }) => has(leisure, 'playground', 'pitch') || natural === 'sand', ({ leisure }) => (leisure === 'pitch' ? 'platzrot' : 'sand')],
  [({ amenity }) => amenity === 'parking', () => 'parken'],
];
/** Was dort wächst, als Zahl im Raster. */
const SOFT: Readonly<Record<string, number>> = { wiese: 1, garten: 2, busch: 3, wald: 4, acker: 5, park: 6, koppel: 1 };

/** Stimmen je Wohngebiet: Häuser mit Rasen gegen Gründerzeit mit gepflasterten Höfen. */
export type Votes = Map<string, [green: number, grey: number]>;

/** Zählt für jedes Wohngebiet, was in einem geholten Stück der Karte darin steht. own = gehört das Haus zu diesem Stück? */
export function countVotes(things: readonly Thing[], own: (x: number, z: number) => boolean): [id: string, green: number, grey: number][] {
  const storeys = new Storeys(things);
  const homes = things.flatMap((thing) => {
    if (thing.tags['building'] === undefined || thing.tags['building'] === 'no') return [];
    const outline = outlineOf(thing);
    if (!outline || !own(...outline.ring[0]!)) return [];
    const { style } = kindOf(thing.tags, outline.ring, outline.size, storeys);
    return style === 'altbau' || style === 'wohnbau' ? [{ at: outline.ring[0]!, green: style === 'wohnbau' }] : [];
  });
  return things.filter(({ tags, line }) => tags['landuse'] === 'residential' && closed(line)).flatMap(({ id, line, holes = [] }) => {
    const [x0, z0, x1, z1] = boxOf(line);
    let [green, grey] = [0, 0];
    for (const { at: [x, z], green: lawn } of homes) {
      if (x < x0 || x > x1 || z < z0 || z > z1 || !inside([line, ...holes], x, z)) continue;
      if (lawn) green++;
      else grey++;
    }
    return green + grey > 0 ? [[id, green, grey] as [string, number, number]] : [];
  });
}

/** Wechselnde Längen ohne und mit. */
function runs(cells: Uint8Array): number[] {
  const list: number[] = [];
  let [value, since] = [0, 0];
  for (let at = 0; at < cells.length; at++) {
    if (cells[at] === value) continue;
    list.push(at - since);
    [value, since] = [cells[at]!, at];
  }
  list.push(cells.length - since);
  return list;
}

/** Leitlinien der größeren Straßen in einem Block, nah an der Tour. Gezählt ab dem Anfang der Linie, damit sie an Blockgrenzen weiterlaufen. */
function dashesIn(roads: readonly { tags: Tags; line: Point2[] }[], path: PathIndex, mine: (x: number, z: number) => boolean): Point2[][] {
  const list: Point2[][] = [];
  for (const { tags, line } of roads) {
    const { highway } = tags;
    if (yes(tags['bridge']) || (!has(highway, 'primary', 'secondary', 'tertiary', 'trunk') && !/^motorway/.test(highway ?? ''))) continue;
    const lanes = clamp(Number(tags['lanes']) || (tags['oneway'] === 'yes' ? 1 : 2), 1, 8);
    if (lanes < 2) continue;
    const width = widthOf(tags);
    const sizes = line.slice(1).map(([x, z], i) => Math.hypot(x - line[i]![0], z - line[i]![1]));
    const length = sizes.reduce((sum, size) => sum + size, 0);
    let [i, start] = [0, 0];
    // An den Enden liegen meist Kreuzungen.
    for (let from = 7; from + 3 < length - 7; from += 9) {
      while (i < sizes.length - 1 && from > start + sizes[i]!) start += sizes[i++]!;
      const [a, b] = [line[i]!, line[i + 1]!];
      const [dx, dz] = [(b[0] - a[0]) / (sizes[i] || 1), (b[1] - a[1]) / (sizes[i] || 1)];
      const [x, z] = [a[0] + dx * (from - start), a[1] + dz * (from - start)];
      if (!mine(x, z) || path.nearest(x, z, LINED).best < 0) continue;
      for (let lane = 1; lane < lanes; lane++) {
        const off = (lane / lanes - 0.5) * width;
        list.push([[x - dz * off, z + dx * off], [x - dz * off + dx * 3, z + dx * off + dz * 3]]);
      }
    }
  }
  return list;
}

/** Stücke eines Tunnels, die in diesem Block anfangen, je mit dem ersten Querschnitt des nächsten. */
function boresIn({ sections, portals, under }: Bore, mine: (x: number, z: number) => boolean): Bore[] {
  const list: Bore[] = [];
  const last = sections.length - 1;
  for (let i = 0; i < last; i++) {
    if (!mine(sections[i]![0], sections[i]![2])) continue;
    const from = i;
    while (i + 1 < last && mine(sections[i + 1]![0], sections[i + 1]![2])) i++;
    list.push({ sections: sections.slice(from, i + 2), portals: [portals[0] && from === 0, portals[1] && i + 1 === last], ...(under && { under }) });
  }
  return list;
}

/** Das Haus oder, wenn die Tour hindurchführt, seine Teile rings um die Durchfahrt. */
function withPassage(house: House, path: PathIndex, covered: Uint8Array): House[] {
  const pieces = opened(path, covered, house.ring, house.holes, house.lift > 0 ? house.floor + house.lift : house.foot, house.top + 2);
  if (!pieces) return [house];
  return pieces.map(({ ring, holes, from }) => {
    const box = enclose(ring);
    const flat = !box || Math.abs(area(ring)) / box.area < 0.8;
    const cm = (list: Point2[]): Point2[] => list.map(([x, z]) => [round(x), round(z)]);
    return {
      ...house, ring: cm(ring), holes: holes.map(cm), cut: true as const, box: box && (box.box.map((value) => round(value, 1000)) as unknown as NonNullable<House['box']>),
      ...(from !== null && { lift: round(from - house.floor), levels: Math.max(1, house.levels - 1) }),
      ...((flat || from !== null) && ['sattel', 'walm', 'zelt'].includes(house.roof) && { roof: 'flach' as const }),
    };
  });
}

/** Dinge der ganzen Tour, nach Ort greifbar und immer in derselben Reihenfolge. */
export class Placed<T> {
  private readonly bins = new Bins<number>(BLOCK);
  constructor(private readonly items: readonly T[], boxAt: (item: T) => Box) {
    items.forEach((item, at) => this.bins.put(boxAt(item), at));
  }

  near(box: Box): T[] {
    return [...this.bins.within(box)].sort((a, b) => a - b).map((at) => this.items[at]!);
  }
}

/** Was die ganze Tour betrifft und jeder Block mitliest. */
export interface Shared {
  terrain: Terrain;
  decks: Placed<Deck>;
  fills: Placed<Fill>;
  painted: Placed<{ tags: Tags; line: Point2[] }>;
  votes: Votes;
  /** Fertiger Boden im Block und in seinen Nachbarn; NaN, wo nichts gebaut ist. */
  heightAt(x: number, z: number): number;
}

/** Stellt alles zusammen, was in einem Block steht. things = Karte im Block und AROUND_BLOCK ringsum. */
export function fillBlock(shared: Shared, bx: number, bz: number, { heights, moved, tiles }: Shape, things: readonly Thing[]): Block {
  const { terrain, votes } = shared;
  const { path } = terrain;
  const { points } = path;
  const box: Box = [bx * BLOCK, bz * BLOCK, (bx + 1) * BLOCK, (bz + 1) * BLOCK];
  const grown = (by: number): Box => [box[0] - by, box[1] - by, box[2] + by, box[3] + by];
  const mine = (x: number, z: number): boolean => x >= box[0] && x < box[2] && z >= box[1] && z < box[3];
  const heightAt = (x: number, z: number): number => {
    if (mine(x, z)) return heightIn(heights, bx, bz, x, z);
    const height = shared.heightAt(x, z);
    return Number.isNaN(height) ? heightIn(heights, bx, bz, x, z) : height;
  };
  const rough = path.roughIn(grown(AROUND_BLOCK), REACH + 40);
  const shores = new Shores(terrain.waters, box);

  // --- Gebäude. Ein Haus gehört dem Block, in dem sein erster Punkt liegt.
  const raster = (): Raster => new Raster(box[0] + 0.5, box[1] + 0.5, 1, BLOCK, BLOCK);
  const solid = raster();
  const shells = shellsOf(things);
  const storeys = new Storeys(shells);
  const houses: Block['houses'] = [];
  for (const shell of shells) {
    const outline = outlineOf(shell);
    if (!outline || !outline.ring.some(([x, z]) => rough(x, z) <= REACH)) continue;
    if (!mine(...outline.ring[0]!) && !touches(boxOf(outline.ring), box)) continue;
    // Kennt die Karte den Weg nicht oder fehlt GPS, ginge die Tour mitten durch das Haus.
    if (path.through([outline.ring, ...outline.inner], terrain.covered).some((i) => points[i]!.way === 'frei')) continue;
    const near = path.nearest(...outline.ring[0]!, 300);
    const house = houseOf(shell.tags, outline, storeys, heightAt, (x, z) => shores.over(x, z)?.levelAt(x, z) ?? null, near.away);
    // Führt die Tour hindurch, bleibt ihr Weg frei. Jeder Rest gehört dem Block, in dem er steht.
    const parts = house.style === 'dach' ? [raisedRoof(house, path, terrain.covered)] : withPassage(house, path, terrain.covered);
    for (const part of parts) {
      if (!part.lift && part.style !== 'dach') solid.fill([part.ring, ...part.holes], 1);
      if (mine(...part.ring[0]!)) houses.push(part);
    }
  }

  // --- Flächen und Linien zum Malen
  const plants = raster();
  const areas: Block['areas'] = [];
  const paint = grown(4);
  for (const [wanted, kind] of AREAS) {
    const list = things
      .filter(({ tags, line }) => closed(line) && tags['building'] === undefined && wanted(tags) && touches(boxOf(line), paint))
      .map((thing) => ({ id: thing.id, kind: kind(thing.tags), size: Math.abs(area(thing.line)), rings: [thing.line, ...(thing.holes ?? [])].map(ringOf) }));
    // Große zuerst, Kleines liegt darauf.
    list.sort((a, b) => b.size - a.size || (a.id < b.id ? -1 : 1));
    for (const { id, kind: own, rings } of list) {
      const clipped = clipRings(rings, paint);
      if (!clipped) continue;
      plants.fill(clipped, SOFT[own] ?? 0);
      const [green, grey] = votes.get(id) ?? [0, 0];
      areas.push({ kind: own === 'hof' && green > grey ? 'rasen' : own, rings: clipped.map((ring) => ring.map(([x, z]): Point2 => [round(x, 10), round(z, 10)])) });
    }
  }
  for (const { tags, line } of things) {
    if (!tags['highway'] || tags['area'] !== 'yes' || !closed(line)) continue;
    const clipped = clipRings([ringOf(line)], paint);
    if (!clipped) continue;
    areas.push({ kind: 'platz', rings: clipped });
    plants.fill(clipped, 0);
  }
  const strokes: Block['strokes'] = [];
  const blocked = raster();
  blocked.cells.set(solid.cells);
  const painted = shared.painted.near(grown(60));
  const ways = [...things.filter((thing) => isWay(thing) && !isHeavy(thing.tags)), ...painted];
  for (const { tags, line } of ways) {
    if (yes(tags['bridge'])) continue;
    const { highway, surface } = tags;
    const rail = !highway;
    const wide = rail ? 3.4 : widthOf(tags);
    if (!touches(boxOf(line), box, wide / 2 + 8)) continue;
    const major = has(highway, ...MAJOR);
    const soft = has(surface, 'compacted', 'fine_gravel', 'gravel', 'ground', 'dirt', 'grass', 'unpaved', 'sand', 'earth', 'pebblestone') || (surface === undefined && has(highway, 'path', 'track'));
    const setts = has(surface, 'sett', 'cobblestone', 'unhewn_cobblestone', 'cobblestone:flattened');
    const slabs = has(surface, 'paving_stones', 'concrete:plates') || has(highway, 'footway', 'pedestrian', 'steps');
    const kind = rail ? 'gleis' : soft ? 'kiesweg' : setts ? 'pflaster' : highway === 'cycleway' ? 'radweg' : slabs ? 'platten' : 'asphalt';
    for (const part of cutLine(line, grown(wide / 2 + 8))) {
      blocked.stroke(part, wide / 2 + 0.9, 1);
      plants.stroke(part, wide / 2 + (major ? 3.2 : 0.3), 0);
      strokes.push({ kind, width: round(wide), line: part, walk: major });
    }
  }
  // Über einem Tunnel wächst und steht alles, als gäbe es ihn nicht. Nur am Portal bleibt es frei.
  for (let from = 0; from < points.length; from++) {
    if (terrain.covered[from]) continue;
    let to = from;
    while (to + 1 < points.length && !terrain.covered[to + 1]) to++;
    for (const part of cutLine(path.line.slice(from, to + 1), grown(6))) {
      blocked.stroke(part, 2.6, 1);
      plants.stroke(part, 1.9, 0);
    }
    from = to;
  }
  for (const { sections } of terrain.bores) {
    for (const [x, , z] of [sections[0]!, sections.at(-1)!]) {
      blocked.stroke([[x, z], [x, z]], 9, 1);
      plants.stroke([[x, z], [x, z]], 7, 0);
    }
  }
  const waters: Block['waters'] = [];
  for (const { rings, levelAt } of shores.waters) {
    const clipped = clipRings(rings, box);
    // Berührt sie den Block nur am Rand, bleibt ein Strich ohne Fläche.
    if (!clipped || Math.abs(area(clipped[0]!)) < 0.01) continue;
    const own = clipped.map((ring) => ring.map(([x, z]): Point2 => [round(x), round(z)]));
    const levels = own.map((ring) => ring.map(([x, z]) => round(levelAt(x, z))));
    const level = Math.min(...levels.flat());
    if (levels.every((list) => list.every((value) => value === level))) waters.push({ level, rings: own });
    else {
      // Fällt der Fluss, bekommen lange Ufer Zwischenpunkte: Dort folgt die Fläche seinem Spiegel.
      const fine = own.map((ring) => ring.flatMap(([x, z], i): Point2[] => {
        const [u, v] = ring[(i + 1) % ring.length]!;
        const parts = Math.max(1, Math.ceil(Math.hypot(u - x, v - z) / 32));
        return Array.from({ length: parts }, (_, k): Point2 => [round(x + ((u - x) * k) / parts), round(z + ((v - z) * k) / parts)]);
      }));
      waters.push({ level, rings: fine, levels: fine.map((ring) => ring.map(([x, z]) => round(levelAt(x, z)))) });
    }
    blocked.fill(clipped, 1);
    plants.fill(clipped, 0);
  }

  const bauten = placePois(things, { path, box, mine, heightAt: (x, z) => (mine(x, z) ? heightAt(x, z) : shared.heightAt(x, z)), blocked: (x, z) => blocked.at(x, z) !== 0 });
  // Dort wächst kein Baum hinein.
  for (const { art, x, z, size = 1 } of bauten) if (art !== 'leitung') blocked.stroke([[x, z], [x, z]], art === 'silo' ? size + 1.5 : art === 'strommast' || art === 'windrad' ? 4 : 2, 1);

  // --- Bäume
  const trees: Block['trees'] = [];
  const plant = (px: number, pz: number, kind: TreeKind, size: number, strict = true): void => {
    let [x, z] = [px, pz];
    if (!mine(x, z) || rough(x, z) > TREES || (strict && blocked.at(x, z)) || solid.at(x, z)) return;
    // Stämme dicht an der Tour rücken ein Stück ab: Dort fährt auch die Kamera.
    const near = path.nearest(x, z, 4.2);
    if (near.best >= 0 && !terrain.covered[near.best]) {
      if (strict || near.away < 0.8) return;
      const point = points[near.best]!;
      [x, z] = [point.x + ((x - point.x) * 4.3) / near.away, point.z + ((z - point.z) * 4.3) / near.away];
      if (solid.at(x, z) || path.nearest(x, z, 3.6).best >= 0) return;
    }
    trees.push([round(clamp(x, box[0], box[2] - 0.1), 10), round(clamp(z, box[1], box[3] - 0.1), 10), kind, round(size)]);
  };
  /** Wo die Karte einzelne Bäume kennt, wird nichts dazugedichtet. */
  const charted = new Set<number>();
  const chart = (x: number, z: number): void => {
    for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) charted.add(cellKey(Math.floor(x / 25) + dx, Math.floor(z / 25) + dz));
  };
  for (const { tags, line } of things) {
    if (tags['natural'] === 'tree') {
      const [x, z] = line[0]!;
      chart(x, z);
      plant(x, z, tags['leaf_type'] === 'needleleaved' ? 'pine' : hash(x, z) < 0.86 ? 'oak' : 'birch', 1.15 + hash(z, x) * 0.5, false);
    }
    const [every, first] = tags['natural'] === 'tree_row' ? [8, 4] : tags['barrier'] === 'hedge' ? [1.6, 0.7] : [0, 0];
    if (!every) continue;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      if (!touches(boxOf([a, b]), box, 30)) continue;
      const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = first; s < size; s += every) {
        const [x, z] = [a[0] + ((b[0] - a[0]) * s) / size, a[1] + ((b[1] - a[1]) * s) / size];
        chart(x, z);
        if (every > 2) plant(x, z, 'oak', 1.2 + hash(s, a[0]) * 0.4);
        else plant(x, z, 'bush', 0.62);
      }
    }
  }
  for (let r = Math.ceil(box[1] / 6); r * 6 < box[3]; r++) {
    for (let c = Math.ceil(box[0] / 6); c * 6 < box[2]; c++) {
      const [x, z] = [c * 6 + (hash(c * 6, r * 6) - 0.5) * 5, r * 6 + (hash(r * 6, c * 6) - 0.5) * 5];
      const kind = plants.at(x, z);
      if (kind === 0 || kind === SOFT['wiese'] || kind === SOFT['acker'] || rough(x, z) > SCATTERED) continue;
      const [chance, pick, size] = [hash(c * 18 + 1, r * 42), hash(c * 30, r * 18 + 2), hash(r * 6, c * 54)];
      if (kind === SOFT['wald'] && chance < 0.75) plant(x, z, pick < 0.6 ? 'oak' : pick < 0.85 ? 'birch' : 'bush', 0.95 + size * 0.6);
      if (kind === SOFT['busch'] && chance < 0.7) plant(x, z, pick < 0.75 ? 'bush' : 'birch', 0.8 + size * 0.5);
      if (kind === SOFT['park'] && chance < 0.28 && !charted.has(cellKey(Math.floor(x / 25), Math.floor(z / 25)))) plant(x, z, pick < 0.8 ? 'oak' : pick < 0.9 ? 'birch' : 'bush', 1.1 + size * 0.5);
      if (kind === SOFT['garten'] && chance < 0.2) plant(x, z, pick < 0.5 ? 'bush' : pick < 0.8 ? 'birch' : 'oak', 0.6 + size * 0.3);
    }
  }

  // --- Mauern und Zäune in Sichtweite der Tour
  const barriers: Block['barriers'] = [];
  /** Stünde ein Stück Mauer der halben Länge half hier im Weg der Tour? Unter einer Brücke darf es stehen. */
  const blocks = (x: number, z: number, half: number, high: number): boolean => {
    const { best, away } = path.nearest(x, z, GATE);
    return best >= 0 && !terrain.covered[best] && away < FREE + half && points[best]!.y < heightAt(x, z) + high;
  };
  for (const { tags, line } of things) {
    if (!has(tags['barrier'], 'wall', 'fence', 'retaining_wall', 'guard_rail') || !touches(boxOf(line), box)) continue;
    // Geländer und Mauern auf Brücken bringt die Brücke mit. Am Boden sperrten sie den Weg darunter.
    if (isRaised(tags)) continue;
    const rail = tags['barrier'] === 'fence' || tags['barrier'] === 'guard_rail';
    const high = clamp(parseFloat(tags['height'] ?? '') || (tags['barrier'] === 'guard_rail' ? 0.8 : 1.4), 0.5, 3);
    let open: Point3[] | null = null;
    for (let i = 1; i < line.length; i++) {
      const [a, b] = [line[i - 1]!, line[i]!];
      const [ux, uz] = [(b[0] - a[0]) / 2, (b[1] - a[1]) / 2];
      const size = Math.hypot(ux, uz) * 2;
      // Kreuzt sie die Tour, bleibt dort eine Lücke: kurze Stücke, damit sie nicht breiter wird als nötig.
      const close = path.nearest(a[0] + ux, a[1] + uz, size / 2 + GATE).best >= 0;
      const count = Math.max(1, Math.ceil(size / (close ? 0.8 : 6)));
      const at = (k: number): Point3 => {
        const [x, z] = [a[0] + ((b[0] - a[0]) * k) / count, a[1] + ((b[1] - a[1]) * k) / count];
        return [round(x), round(heightAt(x, z)), round(z)];
      };
      for (let k = 0; k < count; k++) {
        // Erst prüfen, dann die Höhe holen: Lange Mauern reichen weiter, als der Boden ausgepackt ist.
        const [x, z] = [a[0] + ((b[0] - a[0]) * (k + 0.5)) / count, a[1] + ((b[1] - a[1]) * (k + 0.5)) / count];
        if (!mine(x, z) || rough(x, z) > FENCED || (close && blocks(x, z, size / count / 2, high))) {
          open = null;
          continue;
        }
        const [p, q] = [at(k), at(k + 1)];
        if (open) open.push(q);
        else barriers.push({ kind: rail ? 'zaun' : 'mauer', high, line: (open = [p, q]) });
      }
    }
  }

  const grass = plants.cells;
  const field = SOFT['acker'];
  for (let at = 0; at < grass.length; at++) grass[at] = grass[at] !== 0 && grass[at] !== field && solid.cells[at] === 0 ? 1 : 0;
  const near = grown(20);
  const reaches = (line: readonly Point3[], by: number): boolean => touches(boxOf(line.map(([x, , z]): Point2 => [x, z])), near, by);
  const dashes = dashesIn([...things.filter((thing) => isWay(thing) && !/^motorway/.test(thing.tags['highway'] ?? '')), ...painted], path, mine);
  const decks = shared.decks.near(grown(60));
  /** Boden oder Platte einer Brücke, die hier nicht allzu weit darüber liegt. */
  const standAt = (x: number, z: number): number => {
    let height = heightAt(x, z);
    for (const { kind, width, line } of decks) {
      if (kind === 'tour') continue;
      for (let i = 1; i < line.length; i++) {
        const [a, b] = [line[i - 1]!, line[i]!];
        const [dx, dz] = [b[0] - a[0], b[2] - a[2]];
        const t = ((x - a[0]) * dx + (z - a[2]) * dz) / (dx * dx + dz * dz || 1);
        if (t >= 0 && t <= 1 && Math.hypot(a[0] + dx * t - x, a[2] + dz * t - z) < width / 2 + 0.8) height = Math.max(height, a[1] + (b[1] - a[1]) * t);
      }
    }
    return height;
  };
  const { furniture, marks } = furnish(things, { path, box, mine, standAt, solid: (x, z) => solid.at(x, z) === 1 });
  const cut = terrain.bores.length > 0 ? cutsIn(terrain, { heights, moved }, bx, bz) : [];
  const bores = terrain.bores.flatMap((bore) => boresIn(bore, mine));
  return {
    bx, bz, tiles, moved, waters, houses, areas, strokes, trees, barriers,
    heights: Array.from(heights, (value, at) => value - (heights[at - 1] ?? 0)),
    green: runs(grass),
    ...(bores.length > 0 && { bores }),
    ...(cut.length > 0 && { cut }),
    furniture,
    ...(bauten.length > 0 && { bauten }),
    decks: decks.flatMap((deck) => (reaches(deck.line, deck.width) ? cutLine(deck.line, grown(60), 2).map((line) => ({ ...deck, line })) : [])),
    fills: shared.fills.near(grown(60)).filter((fill) => reaches(fill, 0)),
    dashes: [...dashes.map(([p, q]): Block['dashes'][number] => [round(p![0]), round(heightAt(...p!)), round(p![1]), round(q![0]), round(heightAt(...q!)), round(q![1])]), ...marks]
      // Am Tunnelportal springt der Boden auf den Berg.
      .filter(([x0, y0, z0, x1, y1, z1]) => Math.abs(y1 - y0) < 0.3 * Math.hypot(x1 - x0, z1 - z0)),
  };
}

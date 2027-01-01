import { area, boxOf, centre, hash, inside, ringOf, round } from './geometry';
import type { House, Point2, Tags, Thing } from './types';

const LOW = ['garage', 'garages', 'shed', 'service', 'toilets', 'allotment_house', 'roof', 'carport', 'kiosk', 'bungalow', 'electricity', 'greenhouse', 'guardhouse', 'shelter', 'hut', 'container', 'houseboat', 'balcony', 'bridge', 'cabin', 'stable', 'sty'];
const HOMES = ['detached', 'house', 'semidetached_house', 'villa', 'terrace', 'farm'];
const HALLS = ['industrial', 'warehouse', 'retail', 'supermarket', 'sports_hall', 'silo', 'transportation', 'brewery', 'manufacture', 'barn', 'farm_auxiliary', 'hangar', 'cowshed'];
const OFFICES = ['office', 'commercial', 'hospital', 'public', 'university', 'mall', 'hotel'];
const ROOFS: Readonly<Record<string, House['roof']>> = {
  flat: 'flach', gabled: 'sattel', hipped: 'walm', 'half-hipped': 'walm', pyramidal: 'zelt', skillion: 'flach', double_saltbox: 'mansarde', saltbox: 'sattel', gambrel: 'sattel', mansard: 'mansarde',
  quadruple_saltbox: 'mansarde', onion: 'zelt', round: 'flach',
};
/** Unbekannte Geschosse richten sich nach Häusern bis zu dieser Entfernung, m. */
export const AROUND = 90;

export const isHouse = ({ tags, line }: Thing): boolean => tags['building'] !== undefined && tags['building'] !== 'no' && line.length > 3;
export const isPart = ({ tags, line }: Thing): boolean => tags['building:part'] !== undefined && tags['building:part'] !== 'no' && tags['building'] === undefined && line.length > 3;
/** Steht das Haus sichtbar da? */
export const stands = ({ tags }: Thing): boolean => !['demolished', 'collapsed', 'razed', 'ruins'].includes(tags['building'] ?? '') && tags['location'] !== 'underground' && !(Number(tags['layer']) < 0);

/** Geschosszahlen, die in der Karte stehen. */
export class Storeys {
  private readonly known: { x: number; z: number; levels: number }[];
  constructor(things: readonly Thing[]) {
    this.known = things.filter(({ tags }) => Number(tags['building:levels']) > 0).map(({ line, tags }) => ({ x: line[0]![0], z: line[0]![1], levels: Number(tags['building:levels']) }));
  }

  /** Mittlere Geschosszahl der Nachbarn; null, wenn keine bekannt ist. */
  around(x: number, z: number): number | null {
    const near = this.known.filter((other) => (other.x - x) ** 2 + (other.z - z) ** 2 < AROUND ** 2).map(({ levels }) => levels).sort((a, b) => a - b);
    return near[near.length >> 1] ?? null;
  }
}

/** Geschosse und Bauart aus den Angaben der Karte. */
export function kindOf(tags: Tags, ring: readonly Point2[], size: number, storeys: Storeys): { type: string; levels: number; old: boolean; hall: boolean; style: House['style'] } {
  const type = tags['building']!;
  let levels = Math.min(60, Number(tags['building:levels']) || 0);
  if (!(levels > 0)) {
    if (LOW.includes(type) || size < 45) levels = 1;
    else if (HOMES.includes(type) || HALLS.includes(type) || type === 'train_station') levels = 2;
    // Ohne Anhalt in der Nachbarschaft ist es eher ein Haus auf dem Land als ein Block in der Stadt.
    else levels = storeys.around(...ring[0]!) ?? (size < 260 ? 2 : 3);
  }
  const old = ['apartments', 'yes', 'residential', 'civic', 'school', 'public'].includes(type) && levels >= 4 && levels <= 6 && tags['roof:shape'] !== 'flat';
  const hall = HALLS.includes(type);
  const style = ['roof', 'carport', 'bridge', 'balcony'].includes(type) ? 'dach'
    : ['church', 'chapel', 'religious', 'cathedral'].includes(type) ? 'kirche'
    : ['garage', 'garages', 'shed', 'service', 'electricity', 'toilets', 'greenhouse'].includes(type) ? 'schuppen'
    : type === 'allotment_house' ? 'laube'
    : hall ? 'halle'
    : OFFICES.includes(type) ? 'buero'
    : old ? 'altbau' : 'wohnbau';
  return { type, levels, old, hall, style };
}

/** Kleinstes umschließendes Rechteck, eine Seite entlang einer Wand. */
export function enclose(ring: readonly Point2[]): { area: number; box: NonNullable<House['box']> } | null {
  let best: ReturnType<typeof enclose> = null;
  for (let i = 0; i < ring.length; i++) {
    const [a, b] = [ring[i]!, ring[(i + 1) % ring.length]!];
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (size < 0.5) continue;
    const [ux, uz] = [(b[0] - a[0]) / size, (b[1] - a[1]) / size];
    let [u0, u1, v0, v1] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, z] of ring) {
      const [u, v] = [x * ux + z * uz, z * ux - x * uz];
      [u0, u1, v0, v1] = [Math.min(u0, u), Math.max(u1, u), Math.min(v0, v), Math.max(v1, v)];
    }
    if (!best || (u1 - u0) * (v1 - v0) < best.area) best = { area: (u1 - u0) * (v1 - v0), box: [ux, uz, u0, u1, v0, v1] };
  }
  return best;
}

export interface Shell extends Thing {
  part: boolean;
}

/** Umrisse und Gebäudeteile: Decken die Teile den Umriss ab, stehen sie an seiner Stelle; sonst kommen sie dazu. */
export function shellsOf(things: readonly Thing[]): Shell[] {
  const outlines = things.filter((thing) => isHouse(thing) && stands(thing));
  const pieces = things.filter((thing) => isPart(thing) && stands(thing)).map((piece) => ({ piece, middle: centre(piece.line), of: null as Thing | null }));
  const covered = new Set<Thing>();
  const flat = ({ line, holes = [] }: Thing): number => Math.abs(area(ringOf(line))) - holes.reduce((sum, hole) => sum + Math.abs(area(ringOf(hole))), 0);
  if (pieces.length > 0) {
    for (const outline of outlines) {
      const [x0, z0, x1, z1] = boxOf(outline.line);
      const own = pieces.filter(({ middle: [x, z] }) => x >= x0 && x <= x1 && z >= z0 && z <= z1 && inside([outline.line], x, z));
      if (own.length === 0) continue;
      for (const entry of own) entry.of = outline;
      const low = own.filter(({ piece: { tags } }) => !tags['min_height'] && !tags['building:min_level']);
      if (low.reduce((sum, { piece }) => sum + flat(piece), 0) > flat(outline) * 0.93) covered.add(outline);
    }
  }
  return [
    ...outlines.filter((outline) => !covered.has(outline)).map((outline) => ({ ...outline, part: false })),
    ...pieces.map(({ piece, of }) => {
      const own = piece.tags['building:part']!;
      const levels = piece.tags['building:levels'] ?? of?.tags['building:levels'];
      return { ...piece, part: true, tags: { ...piece.tags, building: own === 'yes' ? (of?.tags['building'] ?? 'yes') : own, ...(levels !== undefined && { 'building:levels': levels }) } };
    }),
  ];
}

/** Umriss gegen den Uhrzeigersinn (Fläche positiv) und Höfe andersherum. null = ohne Fläche. */
export function outlineOf({ line, holes = [] }: Thing): { ring: Point2[]; inner: Point2[][]; size: number } | null {
  let ring = ringOf(line);
  const size = Math.abs(area(ring));
  if (ring.length < 3 || size < 0.5) return null;
  if (area(ring) < 0) ring = [...ring].reverse();
  return { ring, inner: holes.map(ringOf).filter((hole) => hole.length > 2).map((hole) => (area(hole) > 0 ? [...hole].reverse() : hole)), size };
}

/** Haus zum Zeichnen. heightAt = fertiger Boden, afloat = Spiegel, auf dem ein Hausboot schwimmt. */
export function houseOf(tags: Tags, { ring, inner, size }: NonNullable<ReturnType<typeof outlineOf>>, storeys: Storeys, heightAt: (x: number, z: number) => number, afloat: (x: number, z: number) => number | null, near: number): House {
  const { type, levels, old, hall, style } = kindOf(tags, ring, size, storeys);
  const story = levels === 1 ? 2.8 : old ? 3.5 : hall ? 4 : 3;
  const tall = parseFloat(tags['height'] ?? '');
  const eaves = tall > 2 && tall < 400 ? tall : levels * story + (levels > 1 ? 0.8 : 0);
  const around = enclose(ring);
  const square = around ? size / around.area : 0;
  let roof: House['roof'] = ROOFS[tags['roof:shape'] ?? ''] ?? (hall || ['garage', 'garages', 'roof', 'carport', 'service', 'office', 'commercial'].includes(type) ? 'flach' : old && size > 90 ? 'mansarde' : levels <= 3 && square > 0.8 && size < 500 ? 'sattel' : 'flach');
  const pitched = (): boolean => ['sattel', 'walm', 'zelt'].includes(roof);
  if (pitched() && square < 0.8) roof = levels > 2 ? 'mansarde' : 'flach';
  if (inner.length > 0 && pitched()) roof = 'mansarde';
  const heights = ring.map(([x, z]) => heightAt(x, z)).sort((a, b) => a - b);
  // Hausboote schwimmen, alle anderen stehen mindestens auf Uferhöhe.
  const lake = type === 'houseboat' ? afloat(...centre(ring)) : null;
  if (lake !== null) heights.fill(lake);
  const middle = heights[heights.length >> 1]!;
  // Schwebende Teile (Brücken zwischen Häusern, Balkone, Überbauten) beginnen erst in dieser Höhe.
  const lift = Math.min(eaves - 0.5, parseFloat(tags['min_height'] ?? '') || (Number(tags['building:min_level']) || 0) * story);
  return {
    ring, holes: inner, style, roof, levels, lift: lift > 1 ? round(lift) : 0, foot: round(heights[0]! - 0.4), top: round(middle + eaves), floor: round(middle),
    box: around && (around.box.map((value) => round(value, 1000)) as unknown as NonNullable<House['box']>), pick: round(hash(...ring[0]!), 1000), type, near: round(near, 1),
  };
}

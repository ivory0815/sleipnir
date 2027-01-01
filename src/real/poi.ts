import { area, boxOf, centre, clamp, closed, ringOf, round, touches, type Box } from './geometry';
import type { PathIndex } from './path';
import type { Bau, Point2, Point3, Tags, Thing } from './types';

/*
 * Was die Karte auf Feldern und am Wegrand kennt: Windräder, Strommasten, Silos, Kreuze, Bänke, Hütten, Wegweiser.
 * Jedes Ding hängt nur von seiner Umgebung ab, nie vom Block, in dem gerechnet wird.
 */

/** Kleines steht nur so nah an der Tour, Großes bis in die Ferne, m. */
const [SMALL, LARGE] = [220, 560] as const;
/** So viel Luft bleibt zwischen Tour und Rand eines Dings, m. */
const FREE = 1.4;
/** Spannweiten darüber sind Lücken in der Karte, m. */
const LONGEST_SPAN = 480;

/** Schlüssel, nach denen gefragt wird; steht auch in der Anfrage (osm.ts). */
export const POI_NODES: readonly (readonly [key: string, values: readonly string[]])[] = [
  ['amenity', ['bench', 'shelter', 'fountain', 'hunting_stand']],
  ['leisure', ['picnic_table']],
  ['tourism', ['information', 'artwork']],
  ['historic', ['memorial', 'monument', 'wayside_cross', 'wayside_shrine']],
  ['man_made', ['silo', 'storage_tank', 'digester', 'cross', 'water_well']],
  ['generator:source', ['wind']],
];
/** Davon gibt es auch Umrisse. */
export const POI_WAYS: readonly (readonly [key: string, values: readonly string[]])[] = [
  ['amenity', ['shelter', 'fountain']], ['man_made', ['silo', 'storage_tank', 'digester']], ['power', ['line', 'minor_line']],
];

/** Art, freier Halbmesser und Größe zu einem Eintrag; null = zeigt die App nicht. */
export function poiOf(tags: Tags): { art: Bau['art']; r: number; size?: number } | null {
  const { amenity, leisure, tourism, information, historic, memorial = '', man_made: made } = tags;
  // Was ein Umriss mit Gebäude ist, steht schon als Haus da.
  if (tags['building'] !== undefined && tags['building'] !== 'no') return null;
  if (tags['generator:source'] === 'wind') return { art: 'windrad', r: 4 };
  if (amenity === 'hunting_stand') return { art: 'hochsitz', r: 2.4 };
  if (amenity === 'bench') return { art: 'bank', r: 0.9 };
  if (amenity === 'fountain' || made === 'water_well') return { art: 'brunnen', r: 1.4 };
  // Wartehäuschen baut die Haltestelle.
  if (amenity === 'shelter') return tags['shelter_type'] === 'public_transport' ? null : { art: 'huette', r: 2.2 };
  if (leisure === 'picnic_table') return { art: 'tisch', r: 1.2 };
  if (tourism === 'information') return information === 'guidepost' ? { art: 'wegweiser', r: 0.9 } : information === 'board' || information === 'map' ? { art: 'infotafel', r: 1 } : null;
  if (historic === 'wayside_cross' || historic === 'wayside_shrine' || made === 'cross') return { art: 'kreuz', r: 0.8 };
  // Stolpersteine und Tafeln an Wänden sind kein Denkmal auf einem Sockel.
  if (historic === 'memorial') return /stolperstein|plaque|plate|bench/.test(memorial) ? null : { art: 'denkmal', r: 1.2, size: 1 };
  if (historic === 'monument') return { art: 'denkmal', r: 1.2, size: 2 };
  if (tourism === 'artwork') return ['statue', 'sculpture', 'stone'].includes(tags['artwork_type'] ?? '') ? { art: 'denkmal', r: 1.2, size: 1 } : null;
  if (made === 'silo' || made === 'storage_tank' || made === 'digester') return { art: 'silo', r: 2, size: 2 };
  return null;
}

export interface PoiGround {
  path: PathIndex;
  box: Box;
  mine(x: number, z: number): boolean;
  /** Boden im Block und in seinen Nachbarn; NaN, wo nichts gebaut ist. */
  heightAt(x: number, z: number): number;
  /** Haus, Straße oder Wasser? */
  blocked(x: number, z: number): boolean;
}

const bearing = (value: string | undefined): number | null => {
  if (!/^\d+(\.\d+)?$/.test(value ?? '')) return null;
  const angle = (Number(value) * Math.PI) / 180;
  return Math.atan2(Math.sin(angle), -Math.cos(angle));
};

export function placePois(things: readonly Thing[], { path, box, mine, heightAt, blocked }: PoiGround): Bau[] {
  const found: { bau: Bau; r: number }[] = [];
  const near: Box = [box[0] - 12, box[1] - 12, box[2] + 12, box[3] + 12];
  const clear = (x: number, z: number, r: number): boolean => path.nearest(x, z, r + FREE).best < 0;
  for (const { tags, line } of things) {
    if (line.length > 1 && !closed(line)) continue;
    const plan = poiOf(tags);
    if (!plan || !touches(boxOf(line), near)) continue;
    const ring = ringOf(line);
    const [x0, z0] = line.length === 1 ? line[0]! : centre(ring);
    const { art, size = undefined } = plan;
    const wide = art === 'silo' ? clamp(line.length > 1 ? Math.sqrt(Math.abs(area(ring)) / Math.PI) : (parseFloat(tags['diameter'] ?? '') || 4) / 2, 1.2, 9) : size;
    const r = art === 'silo' ? wide! : plan.r;
    if (path.nearest(x0, z0, art === 'windrad' ? LARGE : SMALL).best < 0) continue;
    // Die Karte ist auf den Meter genau, der Weg der App auch nur: Was im Weg stünde, rückt ein Stück ab oder fehlt.
    let spot: Point2 | null = null;
    for (let by = 0; by <= 3.5 && !spot; by += 0.5) for (let i = 0; i < (by ? 12 : 1) && !spot; i++) {
      const [x, z] = [round(x0 + Math.cos(i * 0.5236) * by), round(z0 + Math.sin(i * 0.5236) * by)];
      if (clear(x, z, r) && !blocked(x, z) && !found.some(({ bau, r: other }) => Math.hypot(bau.x - x, bau.z - z) < r + other)) spot = [x, z];
    }
    if (!spot || !mine(...spot)) continue;
    const [x, z] = spot;
    const y = heightAt(x, z);
    if (Number.isNaN(y)) continue;
    const { best } = path.nearest(x, z, LARGE);
    const to = best < 0 ? 0 : Math.atan2(path.points[best]!.x - x, path.points[best]!.z - z);
    const turn = art === 'windrad' ? 2.4 : art === 'bank' ? (bearing(tags['direction']) ?? to) : to;
    found.push({ r, bau: { art, x, y: round(y), z, turn: round(turn), ...(wide !== undefined && { size: round(wide) }) } });
  }
  return [...found.map(({ bau }) => bau), ...linesOf(things, { path, box, mine, heightAt, blocked })];
}

/** Masten stehen an den Knicken einer Leitung. Jeder gehört dem Block, in dem er steht, samt den Seilen zum nächsten. */
function linesOf(things: readonly Thing[], { path, box, mine, heightAt }: PoiGround): Bau[] {
  const list: Bau[] = [];
  const known = new Set<string>();
  for (const { tags, line } of things) {
    const { power } = tags;
    if ((power !== 'line' && power !== 'minor_line') || line.length < 2 || tags['location'] === 'underground' || !touches(boxOf(line), box, LONGEST_SPAN)) continue;
    const size = power === 'line' ? 2 : 1;
    const turnAt = (i: number): number => { const [a, b] = [line[Math.max(0, i - 1)]!, line[Math.min(line.length - 1, i + 1)]!]; return round(Math.atan2(b[0] - a[0], b[1] - a[1])); };
    /** Steht hier ein Mast? Das hängt nur vom Ort ab: Auch der Nachbarblock kommt zum selben Schluss. */
    const stands = ([x, z]: Point2): boolean => path.nearest(x, z, LARGE).best >= 0 && path.nearest(x, z, (size > 1 ? 2.6 : 0.3) + FREE).best < 0;
    for (const [i, at] of line.entries()) {
      const [x, z] = at;
      if (!mine(x, z) || !stands(at)) continue;
      const y = heightAt(x, z);
      if (Number.isNaN(y)) continue;
      const turn = turnAt(i);
      const name = `${Math.round(x)} ${Math.round(z)}`;
      if (!known.has(name)) list.push({ art: 'strommast', x, y: round(y), z, turn, size });
      known.add(name);
      const next = line[i + 1];
      if (!next || !stands(next) || Math.hypot(next[0] - x, next[1] - z) > LONGEST_SPAN) continue;
      const far = heightAt(...next);
      if (Number.isNaN(far)) continue;
      const side = (angle: number): Point3 => [round(Math.cos(angle)), 0, round(-Math.sin(angle))];
      list.push({ art: 'leitung', x, y: round(y), z, turn, size, line: [[x, round(y), z], [next[0], round(far), next[1]], side(turn), side(turnAt(i + 1))] });
    }
  }
  return list;
}

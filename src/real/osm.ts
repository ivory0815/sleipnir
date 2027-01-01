import type { Projection } from '../osm/classify';
import { boxOf, inside, round, type Box } from './geometry';
import { POI_NODES, POI_WAYS } from './poi';
import type { Point2, Tags, Thing } from './types';

/** Übliche Breite je Wegart, m. Was hier fehlt, wird weder geholt noch gebaut. */
const WIDTH: Readonly<Record<string, number>> = {
  motorway: 11.5, motorway_link: 5.5, trunk: 10, trunk_link: 5.5, primary: 9, secondary: 7.5, tertiary: 7.5, residential: 7, unclassified: 6, road: 6, living_street: 5.5,
  secondary_link: 4.5, tertiary_link: 4.5, primary_link: 4.5, service: 4, pedestrian: 5, track: 2.8, cycleway: 2, footway: 2.2, path: 1.8, bridleway: 2, steps: 2.4,
};
const RAILS = ['rail', 'light_rail', 'subway'];
export const usualWidth = (tags: Tags): number => WIDTH[tags['highway'] ?? ''] ?? 0;

/** Breite eines Wegs, m; 0 = keiner. */
export function widthOf(tags: Tags): number {
  const base = usualWidth(tags);
  if (!base) return 0;
  const lanes = Number(tags['lanes']);
  const wide = parseFloat(tags['width'] ?? '');
  const motorway = tags['highway']!.startsWith('motorway');
  if (wide > 0.8 && wide < 30) return wide;
  if (lanes > 0 && lanes < 9 && base >= 5.5 && !motorway) return Math.max(base >= 7 && lanes === 1 ? 4.2 : 0, lanes * 3.3 + 0.4);
  if (lanes > 0 && lanes < 9 && motorway) return lanes * 3.7 + 1.8;
  if (tags['service'] === 'parking_aisle') return 5.5;
  return base;
}
export const yes = (value: string | undefined): boolean => value !== undefined && value !== 'no';
export const isRail = (tags: Tags): boolean => RAILS.includes(tags['railway'] ?? '');
/** Autobahn und Bahn: liegen auf Dämmen und schweren Brücken. */
export const isHeavy = (tags: Tags): boolean => /^motorway/.test(tags['highway'] ?? '') || isRail(tags);
export const isWay = ({ tags, line }: Thing): boolean => line.length > 1 && tags['area'] !== 'yes' && !yes(tags['tunnel']) && (widthOf(tags) > 0 || isRail(tags));
export const isWater = ({ tags, line }: Thing): boolean => tags['natural'] === 'water' && line.length > 3;
export const isBridgeArea = ({ tags, line }: Thing): boolean => tags['man_made'] === 'bridge' && line.length > 3;

const KEEP = [
  'building', 'building:part', 'building:levels', 'building:min_level', 'height', 'min_height', 'roof:shape', 'highway', 'railway', 'barrier', 'landuse', 'natural', 'leisure', 'amenity',
  'surface', 'width', 'lanes', 'service', 'bridge', 'tunnel', 'layer', 'leaf_type', 'area', 'location', 'oneway', 'man_made',
  'crossing', 'crossing_ref', 'crossing:markings', 'traffic_sign', 'direction', 'traffic_signals:direction', 'shelter', 'public_transport', 'maxspeed',
  'power', 'generator:source', 'tourism', 'information', 'historic', 'memorial', 'artwork_type', 'shelter_type', 'diameter', 'meadow',
];
/** Einzelne Punkte am Straßenrand (furniture.ts). */
const ROADSIDE = ['traffic_signals', 'crossing', 'street_lamp', 'bus_stop', 'stop', 'give_way'];
const LANDUSE = [
  'residential', 'commercial', 'retail', 'industrial', 'construction', 'brownfield', 'garages', 'institutional', 'education', 'religious', 'railway', 'farmland', 'farmyard',
  'grass', 'meadow', 'allotments', 'cemetery', 'recreation_ground', 'village_green', 'plant_nursery', 'flowerbed', 'orchard', 'vineyard', 'forest', 'animal_keeping',
];
const NATURAL = ['water', 'wood', 'scrub', 'shrubbery', 'grassland', 'heath', 'sand', 'tree_row'];
const LEISURE = ['park', 'garden', 'playground', 'pitch', 'golf_course'];

/** Rechteck in Grad. */
export interface Bounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

/** Anfrage an Overpass für ein Rechteck. */
export function cellQuery({ south, west, north, east }: Bounds): string {
  const box = `(${[south, west, north, east].map((value) => value.toFixed(5)).join(',')})`;
  const one = (key: string, values: readonly string[]): string => `["${key}"~"^(${values.join('|')})$"]`;
  const multi = '["type"="multipolygon"]';
  const areas = [['landuse', LANDUSE], ['natural', NATURAL], ['leisure', LEISURE]] as const;
  return [
    '[out:json][timeout:55][maxsize:268435456];',
    // Das Rechteck findet nur Ränder, die hineinreichen. Liegt es ganz in einem Wald, steckt schon seine Mitte darin.
    `is_in(${((south + north) / 2).toFixed(5)},${((west + east) / 2).toFixed(5)})->.i;`,
    `(way["building"]${box};way["building:part"]${box};);out tags geom qt;`,
    `(way${one('highway', Object.keys(WIDTH))}${box};way${one('railway', RAILS)}${box};way${one('barrier', ['wall', 'fence', 'retaining_wall', 'guard_rail', 'hedge'])}${box};);out tags geom qt;`,
    '(',
    ...areas.flatMap(([key, values]) => [`way${one(key, values)}${box};`, `way(pivot.i)${one(key, values)};`]),
    `way["amenity"="parking"]${box};way["man_made"="bridge"]${box};`,
    ');out tags geom qt;',
    '(',
    `rel["building"]${multi}${box};rel["building:part"]${multi}${box};rel["man_made"="bridge"]${multi}${box};`,
    ...areas.flatMap(([key, values]) => [`rel${one(key, values)}${multi}${box};`, `rel(pivot.i)${one(key, values)}${multi};`]),
    ');out geom qt;',
    `node["natural"="tree"]${box};out qt;`,
    // Eigene Ausgabe am Ende: scripts/strecke/netz.mjs erkennt daran, was in älteren Antworten fehlt.
    `(node${one('highway', ROADSIDE)}${box};node["traffic_sign"]${box};node["public_transport"="platform"]${box};);out qt;`,
    // Einzelnes auf Feldern und am Wegrand (poi.ts)
    `(${POI_NODES.map(([key, values]) => `node${one(key, values)}${box};`).join('')});out qt;`,
    `(${POI_WAYS.map(([key, values]) => `way${one(key, values)}${box};`).join('')});out tags geom qt;`,
  ].join('\n');
}

type Json = Record<string, unknown>;
const asObject = (value: unknown): Json => (typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Json) : {});
const asList = (value: unknown): unknown[] => (Array.isArray(value) ? (value as unknown[]) : []);

/** Fügt die offenen Stücke einer Relation zu Ringen zusammen. */
function joinRings(open: Point2[][]): Point2[][] {
  const done: Point2[][] = [];
  const same = (a: Point2, b: Point2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) < 0.05;
  for (let line = open.pop(); line; line = open.pop()) {
    for (let grown = true; grown && !same(line[0]!, line.at(-1)!); ) {
      grown = false;
      for (const [index, next] of open.entries()) {
        if (same(line.at(-1)!, next[0]!)) line = [...line, ...next.slice(1)];
        else if (same(line.at(-1)!, next.at(-1)!)) line = [...line, ...next.slice(0, -1).reverse()];
        else continue;
        open.splice(index, 1);
        grown = true;
        break;
      }
    }
    if (line.length > 3) done.push(line);
  }
  return done;
}

/** Liest eine Antwort von Overpass. Unbekanntes und Kaputtes wird übergangen. */
export function readElements(elements: readonly unknown[], projection: Projection): Thing[] {
  const things: Thing[] = [];
  const seen = new Set<string>();
  const place = (value: unknown): Point2[] => {
    const { lat, lon } = asObject(value);
    if (typeof lat !== 'number' || typeof lon !== 'number') return [];
    const { x, z } = projection.toMap(lat, lon);
    return [[round(x), round(z)]];
  };
  const line = (geometry: unknown): Point2[] => asList(geometry).flatMap(place);
  for (const entry of elements) {
    const element = asObject(entry);
    const id = `${String(element['type']).charAt(0)}${String(element['id'])}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const all = asObject(element['tags']);
    const tags: Record<string, string> = {};
    for (const key of KEEP) if (typeof all[key] === 'string') tags[key] = all[key];
    if (element['type'] === 'node') {
      const at = place(element);
      if (at.length > 0) things.push({ id, tags, line: at });
    } else if (element['type'] === 'way') {
      const points = line(element['geometry']);
      if (points.length > 0) things.push({ id, tags, line: points });
    } else if (element['type'] === 'relation') {
      const parts = (role: string): Point2[][] =>
        joinRings(asList(element['members']).map(asObject).filter((member) => member['type'] === 'way' && (member['role'] || 'outer') === role).map(({ geometry }) => line(geometry)).filter((points) => points.length > 1));
      const outers = parts('outer');
      const holes = parts('inner');
      for (const [index, outer] of outers.entries()) {
        const box = boxOf(outer);
        const own = holes.filter((hole) => outers.length === 1 || (within(boxOf(hole), box) && inside([outer], ...hole[0]!)));
        things.push({ id: `${id}/${index}`, tags, line: outer, ...(own.length > 0 && { holes: own }) });
      }
    }
  }
  return things;
}

const within = (a: Box, b: Box): boolean => a[0] >= b[0] - 0.1 && a[1] >= b[1] - 0.1 && a[2] <= b[2] + 0.1 && a[3] <= b[3] + 0.1;

import { classify, insert, Path, Projection } from '../src/osm/classify';
import { Track, type TrackData } from '../src/ride/route';
import { emptySurroundings, type Surroundings } from '../src/ride/surroundings';
import { createRandom } from '../src/scene/random';

/** Erfundene Karte rund um eine Strecke, im Aufbau wie eine Antwort von Overpass. */
export function mapAround(data: TrackData, { dense = false, towns = [[300, 1500], [2600, 3200]] as readonly (readonly [number, number])[] } = {}): unknown[] {
  const path = new Path(data);
  const projection = new Projection(data.origin!);
  const random = createRandom(99);
  const elements: unknown[] = [];
  let id = 1;
  const point = (along: number, side: number): { x: number; z: number } => {
    const [{ x, z }, dir] = [path.at(along), path.direction(along)];
    return { x: x - dir.z * side, z: z + dir.x * side };
  };
  const way = (tags: object, points: { x: number; z: number }[]): void => void elements.push({ type: 'way', id: id++, tags, geometry: points.map((place) => projection.toEarth(place)) });
  const house = (along: number, side: number, long: number, wide: number, turn: number, building: string): void => {
    const [center, dir] = [point(along, side), path.direction(along)];
    const angle = Math.atan2(dir.z, dir.x) + turn;
    const [ux, uz] = [Math.cos(angle), Math.sin(angle)];
    way({ building }, [[-1, -1], [1, -1], [1, 1], [-1, 1], [-1, -1]].map(([a, b]) => ({ x: center.x + (ux * a! * long - uz * b! * wide) / 2, z: center.z + (uz * a! * long + ux * b! * wide) / 2 })));
  };
  /** Straße, die in along im Winkel turn abzweigt, Ende nach long m. */
  const road = (highway: string, along: number, turn: number, long: number): void => {
    const [start, dir] = [path.at(along), path.direction(along)];
    const angle = Math.atan2(dir.z, dir.x) + turn;
    way({ highway }, [{ x: start.x, z: start.z }, { x: start.x + Math.cos(angle) * long, z: start.z + Math.sin(angle) * long }]);
  };
  for (const [from, to] of towns) {
    if (from >= data.length) continue;
    const end = Math.min(to, data.length - 20);
    way({ landuse: 'residential' }, [...Array.from({ length: 21 }, (_, index) => point(from + ((end - from) * index) / 20, -140)), ...Array.from({ length: 21 }, (_, index) => point(end - ((end - from) * index) / 20, 140)), point(from, -140)]);
    for (let along = from + 60; along < end; along += 130) road('residential', along, (Math.floor(along / 130) % 2 ? 1 : -1) * (1.1 + random() * 0.9), 180);
    road('tertiary', from + 420, -1.4, 200);
    road('tertiary', from + 420, 1.75, 200);
    for (const face of [-1, 1]) {
      for (let row = 0; row < (dense ? 6 : 3); row++) {
        for (let along = from + 10; along < end; along += dense ? 11 : 17 + random() * 12) {
          // Platz für die Seitenstraßen
          if (!dense && (along - from - 60 + 1300) % 130 < 14) continue;
          const kind = random();
          const [long, wide] = kind < 0.06 ? [28 + random() * 20, 12] : [9 + random() * 6, 7.5 + random() * 3];
          house(along, face * (11 + row * (dense ? 13 : 24) + random() * 5), long, wide, random() < 0.7 ? random() * 0.2 : Math.PI / 2 + random() * 0.4, kind < 0.06 ? 'apartments' : kind < 0.12 ? 'garage' : kind < 0.16 ? 'barn' : 'house');
        }
      }
    }
    house(from + 520, 32, 24, 12, 1.5, 'church');
    house(from + 700, -45, 50, 24, 0.1, 'retail');
  }
  for (let along = 1800; along < data.length; along += 650) {
    house(along, (along % 1300 ? 1 : -1) * 28, 13, 9, 0.6, 'farm');
    house(along + 30, (along % 1300 ? 1 : -1) * 36, 24, 13, 2.1, 'barn');
    road('unclassified', along + 90, along % 1300 ? 0.7 : -2.3, 250);
  }
  return elements;
}

/** Strecke mit der Umgebung aus diesen Kartenteilen. cover ersetzt Teile davon. */
export function mapped(data: TrackData, elements: readonly unknown[], cover?: Partial<Surroundings>): Track {
  const path = new Path(data);
  const surroundings = insert(emptySurroundings(data.length), classify(elements, path, new Projection(data.origin!), 0, path.cells), data.length, 1);
  return new Track({ ...data, surroundings: { ...surroundings, ...cover } });
}

import { ShapeUtils, Vector2 } from 'three';
import type { House, Point2 } from '../../real/types';
import { offset } from '../real/city';
import type { Tinte } from './linien';
import { KIND, rgb, tone, type Netz, type P3, type Rgb } from './netz';

const WALLS = [0xfff0cf, 0xffe0a6, 0xffd2b8, 0xd8f0d2, 0xcfeaf6, 0xffc9c4, 0xf4e4ff, 0xfff8ea, 0xffe9b8].map(rgb);
const ROOFS = [0xf0604a, 0xe8503f, 0xff8a3d, 0x3f8fd8, 0x2fa9a0, 0x8a6bd1, 0xf2b134, 0xd9476a, 0x55a84f].map(rgb);
const HALLS = [0xdfe8f0, 0xffe7b0, 0xcfe6e2].map(rgb);
const [TRIM, BASE, UNDER] = [rgb(0xfffaf0), rgb(0xd9c7ae), rgb(0xb7b2c8)];

type Ring = readonly Point2[];

const vectors = (ring: Ring): Vector2[] => ring.map(([x, z]) => new Vector2(x, z));
const area = (ring: Ring): number => Math.abs(ShapeUtils.area(vectors(ring)));

function flat(net: Netz | null, rings: readonly Ring[], y: number, color: Rgb, down = false): void {
  if (!net) return;
  const [outer, ...holes] = rings.map(vectors);
  const all = [outer!, ...holes].flat();
  for (const face of ShapeUtils.triangulateShape(outer!, holes) as number[][]) {
    const [a, b, c] = face.map((i): P3 => [all[i]!.x, y, all[i]!.y]) as [P3, P3, P3];
    net.triangle(a, b, c, [0, down ? -1 : 1, 0], color);
  }
}

/** Streifen zwischen zwei gleich langen Umrissen. */
function band(net: Netz | null, low: Ring, y0: number, high: Ring, y1: number, color: Rgb): void {
  if (!net) return;
  for (let i = 0; i < low.length; i++) {
    const k = (i + 1) % low.length;
    const [a, b, c, d] = [low[i]!, low[k]!, high[k]!, high[i]!];
    const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (size < 0.05) continue;
    const [nx, nz] = [(b[1] - a[1]) / size, -(b[0] - a[0]) / size];
    // Neigung aus dem Versatz der Umrisse
    const inward = -((d[0] - a[0]) * nx + (d[1] - a[1]) * nz);
    const long = Math.hypot(y1 - y0, inward) || 1;
    net.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [c[0], y1, c[1]], [d[0], y1, d[1]], [(nx * (y1 - y0)) / long, inward / long, (nz * (y1 - y0)) / long], color);
  }
}

/** Querschnitte der Stützen eines Dachs: an den Ecken, mindestens 2 m auseinander, nie dort, wo die Tour fährt (bare). Balkone hängen. */
export function stuetzen({ ring, bare, type }: House): Ring[] {
  if (type === 'balcony') return [];
  const [cx, cz] = [0, 1].map((k) => ring.reduce((sum, p) => sum + p[k as 0 | 1], 0) / ring.length) as [number, number];
  const posts: [number, number][] = [];
  ring.forEach(([x, z], at) => {
    if (bare?.includes(at)) return;
    // Ein Stück nach innen, damit die Stütze unter der Platte steht.
    const far = Math.hypot(cx - x, cz - z) || 1;
    const [px, pz] = [x + ((cx - x) / far) * 0.2, z + ((cz - z) / far) * 0.2];
    if (posts.every(([qx, qz]) => Math.hypot(px - qx, pz - qz) >= 2)) posts.push([px, pz]);
  });
  const r = 0.09;
  return posts.map(([x, z]) => [[x - r, z - r], [x + r, z - r], [x + r, z + r], [x - r, z + r]] as Ring);
}

/** Haus aus seinem echten Grundriss mit buntem Walmdach. Farben sind erfunden. Liefert die Höhe für den Schatten, ohne net nur die. ink zeichnet die Kanten nach. */
export function haus(net: Netz | null, house: House, ink: Tinte | null = null): number {
  const { ring, holes, style, levels, lift, top, pick, near } = house;
  const rings: readonly Ring[] = [ring, ...holes];
  const choose = (list: readonly Rgb[], salt: number): Rgb => list[Math.floor(((pick * salt) % 1) * list.length)]!;
  const floor = house.floor + lift;
  const foot = lift > 0 ? floor : Math.min(house.foot, house.floor);
  const roof = choose(ROOFS, 3.77);
  if (style === 'dach') {
    for (const list of rings) band(net, list, top - 0.4, list, top, TRIM);
    flat(net, rings, top, roof);
    flat(net, rings, top - 0.4, UNDER, true);
    for (const list of stuetzen(house)) band(net, list, Math.min(house.foot, house.floor), list, top - 0.4, TRIM);
    for (const list of rings) for (const y of [top - 0.4, top]) ink?.ring(list, y);
    return top - house.floor;
  }
  const hall = style === 'halle' || style === 'buero';
  const wall = choose(hall ? HALLS : WALLS, 7.31);
  const kind = hall ? KIND.buero : pick > 0.45 ? KIND.laden : KIND.fenster;
  const bay = hall ? 4.2 : 3.1;
  const storeys = Math.max(1, Math.round(levels));
  const ground = storeys === 1 ? top : floor + (top - floor) / storeys;
  for (const list of net ? rings : []) {
    for (let i = 0; i < list.length; i++) {
      const [a, b] = [list[i]!, list[(i + 1) % list.length]!];
      const size = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (size < 0.05) continue;
      const n: P3 = [(b[1] - a[1]) / size, 0, -(b[0] - a[0]) / size];
      const count = Math.max(1, Math.round(size / bay));
      const plain = size < bay * 0.6 || style === 'schuppen';
      const raise = (y0: number, y1: number, color: Rgb, box: readonly [number, number, number, number, number]): void => net!.quad([a[0], y0, a[1]], [b[0], y0, b[1]], [b[0], y1, b[1]], [a[0], y1, a[1]], n, color, box);
      if (foot < floor - 0.02) raise(foot, floor, BASE, [0, 0, 0, KIND.glatt, 0]);
      raise(floor, ground, wall, [count, 0, 1, plain ? KIND.glatt : hall ? kind : KIND.erde, pick]);
      if (storeys > 1) raise(ground, top, wall, [count, 1, storeys, plain ? KIND.glatt : kind, pick]);
    }
  }
  if (lift > 0) flat(net, rings, foot, UNDER, true);
  /** Umriss samt Höfen verschoben; null, wenn er sich dabei überschlägt. */
  const moved = (by: number): Ring[] | null => {
    const lists = rings.map((list) => offset(list, by));
    if (lists.some((list) => !list)) return null;
    const [before, after] = [area(ring), area(lists[0]!)];
    return (by < 0 ? after < before && after > before * 0.02 : after > before) ? (lists as Ring[]) : null;
  };
  if (house.type === 'turm') {
    // Spitzer Helm mit Traufe
    const [wide, tip] = [moved(0.35) ?? [ring], [ring.reduce((sum, [x]) => sum + x, 0) / ring.length, ring.reduce((sum, [, z]) => sum + z, 0) / ring.length] as const];
    const list = wide[0]!;
    band(net, list, top - 0.25, list, top + 0.1, TRIM);
    flat(net, [list], top - 0.25, UNDER, true);
    list.forEach((a, i) => {
      const b = list[(i + 1) % list.length]!;
      const [mx, mz] = [(a[0] + b[0]) / 2 - tip[0], (a[1] + b[1]) / 2 - tip[1]];
      const long = Math.hypot(mx, mz) || 1;
      net?.triangle([a[0], top + 0.1, a[1]], [b[0], top + 0.1, b[1]], [tip[0], top + 8, tip[1]], [(mx / long) * 0.93, 0.37, (mz / long) * 0.93], roof);
    });
    ink?.ring(list, top + 0.1);
    return top - house.floor + 3;
  }
  const eave = near < 160 ? moved(style === 'schuppen' ? 0.2 : 0.55) : null;
  // Traufe als weißes Band
  if (eave) {
    rings.forEach((list, i) => band(net, list, top - 0.45, eave[i]!, top - 0.3, tone(TRIM, 0.96)));
    for (const list of eave) band(net, list, top - 0.3, list, top + 0.12, TRIM);
  }
  const [edge, base] = eave ? [eave, top + 0.12] : [rings, top];
  for (const list of rings) ink?.corners(list, foot, list, eave ? top - 0.45 : top);
  for (const list of edge) ink?.ring(list, eave ? top - 0.3 : base);
  if (!hall) {
    for (const inset of [4.2, 2.8, 1.6, 0.8]) {
      const inner = moved(-inset);
      if (!inner) continue;
      const rise = Math.min(3.4, inset * 0.85);
      edge.forEach((list, i) => band(net, list, base, inner[i]!, base + rise, roof));
      flat(net, inner, base + rise, tone(roof, 0.95));
      inner.forEach((list, i) => {
        ink?.corners(edge[i]!, base, list, base + rise);
        ink?.ring(list, base + rise);
      });
      return top - house.floor + rise * 0.8;
    }
  }
  flat(net, edge, base, tone(roof, 1.06));
  return top - house.floor;
}

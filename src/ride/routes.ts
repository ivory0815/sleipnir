import { Course } from './course';
import { Track, type Route, type TrackData } from './route';
import type { ThemeName } from './sections';
import { around, gauss } from './smoothing';

const SPACING = 10;

/** Höhe zwischen Stützstellen, mit weich verschliffenen Knicken. */
function profileOf(points: readonly (readonly [at: number, height: number])[], count: number, step: number, loop: boolean): number[] {
  const line = Float64Array.from({ length: count + 1 }, (_, index) => {
    const at = index * step;
    const next = Math.max(1, points.findIndex(([place]) => place >= at));
    const [[from, low], [to, high]] = [points[next - 1]!, points[next]!];
    return low + (high - low) * Math.min(1, (at - from) / (to - from));
  });
  const filter = (values: Float64Array): Float64Array => gauss(values, 70 / step);
  return [...(loop ? around(line, Math.ceil(300 / step), filter) : filter(line))];
}

function track(id: string, name: string, theme: ThemeName, loop: boolean, profile: readonly (readonly [number, number])[], shape: (part: number) => [x: number, z: number]): Track {
  const length = profile.at(-1)![0];
  const count = Math.round(length / SPACING);
  const fine = count * 8;
  const line = Array.from({ length: fine + 1 }, (_, index) => shape(index / fine));
  const along = [0];
  for (let index = 1; index <= fine; index++) along.push(along[index - 1]! + Math.hypot(line[index]![0] - line[index - 1]![0], line[index]![1] - line[index - 1]![1]));
  const scale = length / along[fine]!;
  let index = 0;
  const points = Array.from({ length: count + 1 }, (_, step) => {
    const target = (step / count) * along[fine]!;
    while (index < fine - 1 && along[index + 1]! < target) index++;
    const t = Math.min(1, (target - along[index]!) / (along[index + 1]! - along[index]!));
    const [a, b] = [line[index]!, line[index + 1]!];
    return [(a[0] + (b[0] - a[0]) * t) * scale, (a[1] + (b[1] - a[1]) * t) * scale] as const;
  });
  const data: TrackData = {
    id, name, theme, loop, length, createdAt: 0,
    heights: profileOf(profile, count, length / count, loop), xs: points.map(([x]) => x), zs: points.map(([, z]) => z),
  };
  return new Track(data);
}

/** Runde in Polarform mit vielen kleinen Bögen. */
const ring = (waves: readonly (readonly [count: number, size: number, shift: number])[], squeeze: number) => (part: number): [number, number] => {
  const angle = part * Math.PI * 2;
  const radius = 1 + waves.reduce((sum, [count, size, shift]) => sum + size * Math.sin(count * angle + shift), 0);
  return [radius * Math.cos(angle), radius * Math.sin(angle) * squeeze];
};

/** Passstraße: erst durchs Tal, dann in Kehren den Hang hinauf. */
function serpentines(part: number): [number, number] {
  if (part < 0.24) return [part * 7 - 1.68, 0.3 * Math.sin(part * 26) * (1 - part / 0.24) ** 0.5 * 0.4];
  const up = (part - 0.24) / 0.76;
  const swing = up * 9 * Math.PI;
  return [0.62 * Math.sin(swing) * (1 - up * 0.35), -up * 2.1 - 0.05 * Math.sin(swing * 2)];
}

export const FJELL = new Course();

/** Eingebaute Strecken in der Reihenfolge der Auswahl. */
export const BUILT_IN: readonly Route[] = [
  FJELL,
  track('auenrunde', 'Auenrunde', 'flach', true, [
    [0, 4], [900, 5], [1500, 10], [2300, 5], [3000, 7], [3900, 14], [4700, 7], [5500, 4], [6400, 11], [7200, 6], [8000, 4],
  ], ring([[2, 0.12, 0.3], [3, 0.1, 2], [7, 0.035, 1], [12, 0.028, 0], [19, 0.012, 1]], 0.7)),
  track('huegelland', 'Hügelland', 'huegel', true, [
    [0, 30], [500, 31], [1200, 62], [1600, 58], [2100, 34], [2700, 40], [3500, 88], [3900, 92], [4700, 46], [5200, 52], [5700, 78], [6400, 44], [7000, 38], [7700, 72], [8400, 45], [9200, 30],
  ], ring([[2, 0.16, 1.4], [3, 0.09, 0.2], [5, 0.07, 2.2], [9, 0.045, 0.6], [14, 0.028, 2], [23, 0.012, 0]], 0.85)),
  track('wolkenpass', 'Wolkenpass', 'berg', false, [
    [0, 320], [700, 326], [1500, 362], [2600, 436], [3600, 500], [4300, 556], [4900, 582], [5800, 652], [6900, 728], [7700, 794], [8500, 846], [9100, 884], [9600, 898], [9800, 900],
  ], serpentines),
];

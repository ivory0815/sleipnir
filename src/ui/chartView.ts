import { formatDuration } from '../lib/format';
import type { RideSample } from '../ride/record';
import { h, segmented, setText, svg } from './dom';

const WIDTH = 600;
const HEIGHT = 100;
const MAX_POINTS = 300;

type Series = 'watts' | 'heartRate' | 'cadence' | 'speed';
const SERIES: Record<Series, { label: string; unit: string; factor: number }> = {
  watts: { label: 'Watt', unit: 'W', factor: 1 },
  heartRate: { label: 'Puls', unit: 'S/min', factor: 1 },
  cadence: { label: 'U/min', unit: 'U/min', factor: 1 },
  speed: { label: 'Tempo', unit: 'km/h', factor: 3.6 },
};

/** Mittelwerte über gleich lange Stücke der Fahrzeit. null = in dem Stück gibt es keinen Wert. */
export function bucketMeans(samples: readonly RideSample[], key: Series | 'height', count: number): (number | null)[] {
  const total = samples.at(-1)?.seconds ?? 0;
  const sums = Array.from({ length: count }, () => ({ sum: 0, n: 0 }));
  for (const sample of samples) {
    const value = sample[key];
    if (value === null) continue;
    const bucket = sums[Math.min(count - 1, Math.floor((sample.seconds / (total || 1)) * count))]!;
    bucket.sum += value;
    bucket.n++;
  }
  return sums.map(({ sum, n }) => (n > 0 ? sum / n : null));
}

/** Verlauf über der Fahrzeit, dahinter das Höhenprofil. */
export function createChart(samples: readonly RideSample[]): HTMLElement {
  const count = Math.max(2, Math.min(MAX_POINTS, Math.floor(samples.length / 2)));
  const x = (index: number): string => ((index / (count - 1)) * WIDTH).toFixed(1);
  const graphic = svg('svg', { viewBox: `0 0 ${WIDTH} ${HEIGHT}`, preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const top = h('span', { class: 'chart-top' });
  const empty = h('p', { class: 'hint chart-empty' });

  const heights = bucketMeans(samples, 'height', count);
  const known = heights.filter((value): value is number => value !== null);
  const low = Math.min(...known);
  const range = Math.max(10, Math.max(...known) - low);
  const ground = heights.flatMap((value, index) =>
    value === null ? [] : [`${x(index)},${(HEIGHT - 4 - ((value - low) / range) * HEIGHT * 0.45).toFixed(1)}`],
  );
  if (ground.length > 0) {
    graphic.append(svg('polygon', { class: 'profile-area', points: `0,${HEIGHT} ${ground.join(' ')} ${WIDTH},${HEIGHT}` }));
  }
  const line = svg('path', { class: 'chart-line', 'vector-effect': 'non-scaling-stroke' });
  graphic.append(line);

  function show(key: Series): void {
    const { unit, factor, label } = SERIES[key];
    const values = bucketMeans(samples, key, count).map((value) => (value === null ? null : value * factor));
    const highest = Math.max(0, ...values.filter((value) => value !== null));
    const scale = highest > 0 ? highest : 1;
    let path = '';
    let pen = 'M';
    values.forEach((value, index) => {
      // Einzelne leere Stücke entstehen durch Rundung, erst mehrere sind eine echte Lücke.
      if (value === null) {
        if (values[index - 1] === null) pen = 'M';
        return;
      }
      path += `${pen}${x(index)},${(HEIGHT - 2 - (value / scale) * (HEIGHT - 6)).toFixed(1)}`;
      pen = 'L';
    });
    line.setAttribute('d', path);
    setText(top, path === '' ? '' : `${Math.round(highest)} ${unit}`);
    setText(empty, path === '' ? `Keine Werte für ${label} aufgezeichnet.` : '');
  }
  show('watts');

  return h(
    'div',
    { class: 'chart' },
    segmented<Series>(
      (Object.keys(SERIES) as Series[]).map((value) => ({ value, label: SERIES[value].label })),
      'watts',
      show,
    ),
    h('div', { class: 'chart-area', role: 'img', 'aria-label': 'Verlauf der Fahrt mit Höhenprofil' }, graphic, top, empty),
    h(
      'div',
      { class: 'chart-axis hint' },
      h('span', {}, '0:00'),
      h('span', {}, 'Fahrzeit, grau: Höhe'),
      h('span', {}, formatDuration((samples.at(-1)?.seconds ?? 0) * 1000)),
    ),
  );
}

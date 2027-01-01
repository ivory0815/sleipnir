import { fitFile, tcxFile } from '../export/files';
import { formatDuration, formatNumber, formatTime } from '../lib/format';
import type { RideRecord } from '../ride/record';
import { createChart } from './chartView';
import { card, h } from './dom';
import { pacerReport } from './pacerView';
import { shareButtons } from './shareButtons';

/** Auswertung einer Fahrt mit Export. Zusammenfassung und Verlauf zeigen dasselbe. */
export function createRideReport(record: RideRecord, note: (text: string) => void, ...extra: HTMLElement[]): HTMLElement {
  const { summary } = record;
  const whole = (value: number | null, unit: string): string => (value === null ? '–' : `${Math.round(value)} ${unit}`);
  const stat = (label: string, value: string): HTMLElement => h('div', {}, h('dt', {}, label), h('dd', {}, value));
  // Unter 0,1 l sagt der Wert nichts.
  const drink = summary.drinkMl !== undefined && summary.drinkMl >= 50 ? `ca. ${formatNumber(summary.drinkMl / 1000, 1)} l` : null;
  return h(
    'div',
    { class: 'grid' },
    h(
      'section',
      { class: 'card' },
      h(
        'dl',
        { class: 'summary' },
        stat('Zeit', formatDuration(summary.seconds * 1000)),
        stat('Distanz', `${formatNumber(summary.distance / 1000, 2)} km`),
        stat('Höhenmeter', whole(summary.ascent, 'm')),
        stat('Ø Leistung', whole(summary.averageWatts, 'W')),
        stat('Max. Leistung', whole(summary.maxWatts, 'W')),
        stat('Arbeit', whole(summary.workKj, 'kJ')),
        stat('Ø Tempo', `${formatNumber(summary.averageSpeed * 3.6, 1)} km/h`),
        stat('Höchsttempo', `${formatNumber(summary.maxSpeed * 3.6, 1)} km/h`),
        stat('Ø Trittfrequenz', whole(summary.averageCadence, 'U/min')),
        stat('Max. Trittfrequenz', whole(summary.maxCadence, 'U/min')),
        stat('Ø Puls', whole(summary.averageHeartRate, 'S/min')),
        stat('Max. Puls', whole(summary.maxHeartRate, 'S/min')),
        drink && stat('Trinkmenge', drink),
      ),
      h('p', { class: 'hint' }, `${record.course}, ${formatTime(record.startedAt)} bis ${formatTime(record.endedAt)} Uhr. Zeit ohne Pausen.`),
      record.pacers && h('p', { class: 'hint pacer-report' }, pacerReport(record.pacers)),
      h('p', { class: 'hint' }, record.demo ? 'Demo: simulierte Leistung.' : 'Leistung von der Rolle gemessen. Tempo und Distanz sind daraus und aus der Strecke berechnet.'),
      drink && h('p', { class: 'hint' }, 'Die Trinkmenge ist eine grobe Empfehlung für die ganze Fahrt aus Zeit und Anstrengung, keine medizinische Beratung.'),
    ),
    h(
      'div',
      { class: 'stack' },
      ...extra,
      card('Verlauf', createChart(record.samples)),
      card(
        'Export',
        shareButtons(
          [
            { label: 'FIT', create: () => fitFile(record) },
            { label: 'TCX', create: () => tcxFile(record) },
          ],
          note,
        ),
        h('p', { class: 'hint' }, 'FIT ist die erste Wahl. TCX nur nehmen, falls ein Dienst FIT ablehnt.'),
      ),
    ),
  );
}

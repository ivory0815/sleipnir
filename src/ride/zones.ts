/** Leistungsbereiche nach Anteil der FTP (übliche siebenstufige Einteilung). */
export interface PowerZone {
  number: number;
  name: string;
  /** Untergrenze als Anteil der FTP. */
  from: number;
  color: string;
}

export const POWER_ZONES: readonly PowerZone[] = [
  { number: 1, name: 'Erholung', from: 0, color: '#9db4bb' },
  { number: 2, name: 'Grundlage', from: 0.55, color: '#45c1b4' },
  { number: 3, name: 'Tempo', from: 0.75, color: '#93d14f' },
  { number: 4, name: 'Schwelle', from: 0.9, color: '#f5cf4a' },
  { number: 5, name: 'VO₂max', from: 1.05, color: '#ff9d45' },
  { number: 6, name: 'Anaerob', from: 1.2, color: '#ff7466' },
  { number: 7, name: 'Sprint', from: 1.5, color: '#dc8bea' },
];

/** Bis hierhin reicht die Skala der Anzeige. */
export const ZONE_SCALE_END = 1.7;

export function zoneOf(watts: number, ftpWatts: number): PowerZone {
  const share = watts / ftpWatts;
  return POWER_ZONES.filter(({ from }) => share >= from).at(-1) ?? POWER_ZONES[0]!;
}

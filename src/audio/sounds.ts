import type { BankLayout } from './grains';
import type { GrainSound, LoopSound } from './mix';

export type SignalSound = 'up' | 'down' | 'count' | 'change' | 'fuel';

const URLS = import.meta.glob<string>('../../assets/sounds/*', { eager: true, query: '?url', import: 'default' });
const url = (file: string): string => URLS[`../../assets/sounds/${file}`] ?? file;

export interface LoopFile {
  sound: LoopSound;
  url: string;
  /** Länge der Schleife, s. */
  seconds: number;
  /** Lage im Stereobild, -1 bis 1. */
  pan?: number;
}

/** Beginn der Schleife in der Datei, s. Davor und dahinter liegt je ein Stück Wiederholung. */
export const LOOP_FROM = 0.1;

export const LOOP_FILES: readonly LoopFile[] = [
  { sound: 'wind', url: url('wind.mp3'), seconds: 12 },
  { sound: 'tyres', url: url('reifen.mp3'), seconds: 8 },
  { sound: 'brook', url: url('bach.mp3'), seconds: 14 },
  // Verschieden lang: Zusammen wiederholen sie sich erst nach fast 18 Minuten.
  { sound: 'birds', url: url('voegel-1.mp3'), seconds: 37, pan: -0.45 },
  { sound: 'birds', url: url('voegel-2.mp3'), seconds: 29, pan: 0.45 },
];

export const GRAIN_FILES: Readonly<Record<GrainSound, { url: string; layout: BankLayout }>> = {
  chain: { url: url('kette.wav'), layout: { slot: 0.06, length: 0.04, count: 40 } },
  freewheel: { url: url('freilauf.wav'), layout: { slot: 0.05, length: 0.028, count: 24 } },
};

export const SIGNAL_FILES: Readonly<Record<SignalSound, string>> = {
  up: url('ansage-hoch.mp3'),
  down: url('ansage-runter.mp3'),
  count: url('countdown.mp3'),
  change: url('wechsel.mp3'),
  fuel: url('erinnerung.mp3'),
};

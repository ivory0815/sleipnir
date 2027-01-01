import { BRIDGE_AT } from '../erfunden/fjell';

/** Was wann wie laut ist. Reine Rechnung; alle Aufnahmen sind vorab auf gleiche Lautheit gebracht. */

export type LoopSound = 'wind' | 'tyres' | 'birds' | 'brook';
export type GrainSound = 'chain' | 'freewheel';
export type BedSound = LoopSound | GrainSound;
export const BED_SOUNDS: readonly BedSound[] = ['wind', 'tyres', 'chain', 'freewheel', 'birds', 'brook'];

export interface Scene {
  /** Verstärkung je Klang, 0 = still. Alle zusammen bleiben samt Signal unter der Aussteuerungsgrenze. */
  levels: Readonly<Record<BedSound, number>>;
  /** Grenzfrequenz des Winds und der Reifen, Hz: Schneller klingt heller. */
  brightness: number;
  /** Anschläge je Sekunde. */
  chainRate: number;
  freewheelRate: number;
}

/** Zähne am Kettenblatt: So viele Kettenglieder laufen je Umdrehung ein. */
export const CHAINRING_TEETH = 40;
/** Klicks des Freilaufs je Radumdrehung und Radumfang in m (28 Zoll mit breiten Reifen). */
export const FREEWHEEL_TEETH = 24;
export const WHEEL_CIRCUMFERENCE = 2.2;
/** Darunter steht das Rad so gut wie, m/s. */
const MIN_ROLLING = 0.6;

/** Wie sehr Vögel zu hören sind, nach Streckenmetern. Folgt den Abschnitten in erfunden/bewuchs.ts (FJELL_SPANS). */
const BIRDS: readonly (readonly [at: number, level: number])[] = [
  [0, 0.4], [440, 0.4], [860, 0.45], [1000, 1], [1720, 1], [1880, 0.25], [2650, 0.25], [2800, 0.8],
  [3900, 0.9], [4050, 0.4], [4420, 0.4], [4560, 0.55], [5000, 0.5], [5200, 0.4],
];

export function birdsAt(along: number): number {
  const index = Math.max(1, BIRDS.findIndex(([at]) => at >= along));
  const [from, low] = BIRDS[index - 1]!;
  const [to, high] = BIRDS[index]!;
  return low + (high - low) * Math.min(1, Math.max(0, (along - from) / (to - from)));
}

/** Der Bach unter der Brücke, nach Abstand. Ab 180 m ganz still. */
export function brookAt(along: number): number {
  const distance = Math.abs(along - BRIDGE_AT);
  if (distance >= 180) return 0;
  const fade = Math.min(1, (180 - distance) / 60);
  return fade / (1 + (distance / 28) ** 1.6);
}

export const chainRate = (cadence: number): number => (Math.max(0, cadence) / 60) * CHAINRING_TEETH;
export const freewheelRate = (speed: number): number => (Math.max(0, speed) / WHEEL_CIRCUMFERENCE) * FREEWHEEL_TEETH;

/** Zwei Tritte je Umdrehung: Unter Druck greifen die Glieder lauter ein als an den Totpunkten. */
export function chainAccent(link: number): number {
  const turn = (link % CHAINRING_TEETH) / CHAINRING_TEETH;
  return 0.75 + 0.35 * Math.cos(turn * 4 * Math.PI);
}

/** Was an der Strecke zu hören ist, 0..1. */
export interface Ambience {
  birds: number;
  brook: number;
}

/** speed in m/s, along in m auf der Runde. Ohne ambience klingt es wie auf der Fjellrunde. */
export function rideScene(speed: number, cadence: number, along: number, ambience: Ambience = { birds: birdsAt(along), brook: brookAt(along) }): Scene {
  const share = Math.min(1, (speed * 3.6) / 45);
  // Lauter wird der Wind über 45 km/h nicht mehr, sonst übersteuerte der Ton. Heller schon: So rauscht die Abfahrt.
  const rush = Math.min(1, Math.max(0, (speed * 3.6 - 45) / 30));
  const rolling = speed > MIN_ROLLING;
  const pedalling = cadence > 0;
  return {
    levels: {
      wind: rolling ? 1.2 * share ** 1.4 : 0,
      tyres: rolling ? 0.75 * share ** 0.7 : 0,
      chain: pedalling ? 0.42 + 0.18 * Math.min(1, cadence / 90) : 0,
      freewheel: rolling && !pedalling ? 0.42 + 0.18 * share : 0,
      birds: ambience.birds * 0.75,
      brook: ambience.brook,
    },
    brightness: 700 + 6000 * share ** 1.2 + 4000 * rush,
    chainRate: chainRate(cadence),
    freewheelRate: rolling ? freewheelRate(speed) : 0,
  };
}

/** Regler in % zu Verstärkung. Das Gehör empfindet Lautstärke ungefähr so gestuft. */
export const volumeGain = (percent: number): number => (Math.min(100, Math.max(0, percent)) / 100) ** 1.7;

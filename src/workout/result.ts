import type { RideRecord } from '../ride/record';
import { isKind, MAX_NAME, MAX_STEPS, type BlockKind } from './workout';

/** Gefahrener Block. Zeiten in s Fahrzeit seit Beginn der Fahrt. */
export interface WorkoutLap {
  kind: BlockKind;
  round: readonly [number, number] | null;
  planned: number;
  start: number;
  end: number;
  /** Mittleres Ziel, Änderungen der Intensität eingerechnet. */
  targetWatts: number;
  averageWatts: number;
  /** Zeit im Zielbereich, s. */
  onTarget: number;
}

/** Was von einem Training in der gespeicherten Fahrt bleibt. */
export interface WorkoutResult {
  id: string;
  name: string;
  ftpWatts: number;
  /** Vorgesehene Blöcke. */
  blocks: number;
  laps: WorkoutLap[];
}

/** Bis zum Ende gefahren, nicht übersprungen oder abgebrochen. */
export const isComplete = ({ start, end, planned }: WorkoutLap): boolean => end - start >= planned - 0.5;

export interface Fulfilment {
  /** Anteil der gefahrenen Zeit im Zielbereich, 0..1. Ohne Testblöcke, die haben kein festes Ziel. null = nichts gefahren. */
  share: number | null;
  complete: number;
  blocks: number;
}

export function fulfilment({ laps, blocks }: WorkoutResult): Fulfilment {
  const rated = laps.filter(({ kind }) => kind !== 'test');
  const seconds = rated.reduce((sum, { start, end }) => sum + end - start, 0);
  return {
    share: seconds > 0 ? rated.reduce((sum, { onTarget }) => sum + onTarget, 0) / seconds : null,
    complete: laps.filter(isComplete).length,
    blocks,
  };
}

/** Übliche Faustregel: 95 % der mittleren Leistung über 20 Minuten. Für kürzere Tests gilt sie nicht. */
const TEST_SECONDS = 1200;
const TEST_SHARE = 0.95;

export interface FtpProposal {
  averageWatts: number;
  ftpWatts: number;
  /** Während des Tests stand die Fahrt: Das Ergebnis ist eher zu hoch. */
  paused: boolean;
}

/** Vorschlag aus einem vollständig gefahrenen Test. null = kein Test oder nicht auswertbar. */
export function ftpProposal({ workout, samples }: Pick<RideRecord, 'workout' | 'samples'>): FtpProposal | null {
  const lap = workout?.laps.find((entry) => entry.kind === 'test' && entry.planned >= TEST_SECONDS && isComplete(entry));
  if (!lap || lap.averageWatts <= 0) return null;
  const inside = samples.filter(({ seconds }) => seconds > lap.start && seconds <= lap.end);
  const [first, last] = [inside[0], inside.at(-1)];
  const stood = first && last ? last.t - first.t - (last.seconds - first.seconds) : 0;
  return { averageWatts: lap.averageWatts, ftpWatts: Math.round(lap.averageWatts * TEST_SHARE), paused: stood > 5 };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Ergebnis aus einem Backup. null = beschädigt; die Fahrt selbst bleibt davon unberührt. */
export function checkWorkoutResult(value: unknown): WorkoutResult | null {
  if (!isObject(value)) return null;
  const { id, name, ftpWatts, blocks, laps } = value;
  if (typeof id !== 'string' || typeof name !== 'string' || !isAmount(ftpWatts) || ftpWatts === 0 || !isAmount(blocks)) return null;
  if (!Array.isArray(laps) || laps.length > MAX_STEPS) return null;
  const checked: WorkoutLap[] = [];
  for (const lap of laps as unknown[]) {
    if (!isObject(lap)) return null;
    const { kind, round, planned, start, end, targetWatts, averageWatts, onTarget } = lap;
    if (!isKind(kind) || ![planned, start, end, targetWatts, averageWatts, onTarget].every(isAmount)) return null;
    if ((end as number) < (start as number) || (start as number) < (checked.at(-1)?.end ?? 0)) return null;
    const pair = Array.isArray(round) && round.length === 2 && round.every(isAmount) ? ([round[0], round[1]] as [number, number]) : null;
    checked.push({
      kind, round: pair, planned: planned as number, start: start as number, end: end as number,
      targetWatts: targetWatts as number, averageWatts: averageWatts as number, onTarget: onTarget as number,
    });
  }
  return { id, name: name.slice(0, MAX_NAME), ftpWatts, blocks, laps: checked };
}

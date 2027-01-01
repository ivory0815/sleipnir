import type { RideRecord, RideSample } from '../ride/record';
import { isComplete } from '../workout/result';
import type { BlockKind } from '../workout/workout';

/** Runde einer Exportdatei. */
export interface ExportLap {
  /** null = kein Block eines Trainings. */
  kind: BlockKind | null;
  complete: boolean;
  /** Uhrzeit des letzten Messpunkts, ganze Sekunden seit 1970. */
  until: number;
  /** Fahrzeit, s. */
  seconds: number;
  distance: number;
  ascent: number;
  workKj: number;
  averageWatts: number;
  maxWatts: number;
  averageSpeed: number;
  maxSpeed: number;
  averageCadence: number | null;
  /** Kurbelumdrehungen; null = ohne Trittfrequenz. */
  revolutions: number | null;
  maxCadence: number | null;
  averageHeartRate: number | null;
  maxHeartRate: number | null;
}

/** Kürzeres ist keine Runde, z. B. mehrmals hintereinander übersprungen. */
const MIN_SECONDS = 1;

/**
 * Teilt eine Trainingsfahrt an den Blockwechseln. Die Runden decken die ganze Fahrt lückenlos ab: Was vor dem
 * ersten Tritt lag, gehört zum ersten Block, was nach dem Training kam, ist eine eigene Runde.
 * Eine freie Fahrt ergibt eine einzige Runde mit den Werten der Zusammenfassung.
 */
export function lapsOf({ workout, samples, summary }: Pick<RideRecord, 'workout' | 'samples' | 'summary'>): ExportLap[] {
  const total = summary.seconds;
  const whole: ExportLap = { ...summary, revolutions: measure(samples, 0, total).revolutions, kind: null, complete: true, until: samples.at(-1)?.t ?? 0 };
  const cuts: { end: number; last: number; kind: BlockKind | null; complete: boolean }[] = [];
  let next = 0;
  for (const block of workout?.laps ?? []) {
    let last = next;
    while (last < samples.length && samples[last]!.seconds <= block.end) last++;
    // Jede Runde braucht einen Messpunkt, sonst fiele sie mit der nächsten auf dieselbe Uhrzeit.
    if (last === next || block.end - (cuts.at(-1)?.end ?? 0) < MIN_SECONDS) continue;
    cuts.push({ end: block.end, last, kind: block.kind, complete: isComplete(block) });
    next = last;
  }
  if (cuts.length === 0) return [whole];
  if (total - cuts.at(-1)!.end >= MIN_SECONDS && next < samples.length) cuts.push({ end: total, last: samples.length, kind: null, complete: true });
  Object.assign(cuts.at(-1)!, { end: total, last: samples.length });
  return cuts.map(({ end, last, kind, complete }, index) => ({ kind, complete, until: samples[last - 1]!.t, ...measure(samples, cuts[index - 1]?.end ?? 0, end) }));
}

/** Werte zwischen zwei Fahrzeiten. Ein Messpunkt gilt für die Zeit seit dem vorigen, an der Grenze zählt er anteilig. */
function measure(samples: readonly RideSample[], from: number, to: number): Omit<ExportLap, 'kind' | 'complete' | 'until'> {
  const sum = { distance: 0, ascent: 0, joules: 0, cadence: 0, cadenceSeconds: 0, heart: 0, heartSeconds: 0 };
  const max = { watts: 0, speed: 0, cadence: 0, heart: 0 };
  let before = { seconds: 0, distance: 0 };
  for (const sample of samples) {
    const { seconds, distance, watts, speed, grade, cadence, heartRate } = sample;
    const span = seconds - before.seconds;
    const inside = Math.min(to, seconds) - Math.max(from, before.seconds);
    if (inside > 0 && span > 0) {
      const travelled = ((distance - before.distance) * inside) / span;
      sum.distance += travelled;
      sum.ascent += Math.max(0, grade) * travelled;
      sum.joules += watts * inside;
      max.watts = Math.max(max.watts, watts);
      max.speed = Math.max(max.speed, speed);
      if (cadence !== null && cadence > 0) {
        sum.cadence += cadence * inside;
        sum.cadenceSeconds += inside;
        max.cadence = Math.max(max.cadence, cadence);
      }
      if (heartRate !== null) {
        sum.heart += heartRate * inside;
        sum.heartSeconds += inside;
        max.heart = Math.max(max.heart, heartRate);
      }
    }
    if (seconds >= to) break;
    before = sample;
  }
  const seconds = to - from;
  return {
    seconds,
    distance: sum.distance,
    ascent: sum.ascent,
    workKj: sum.joules / 1000,
    averageWatts: sum.joules / seconds,
    maxWatts: max.watts,
    averageSpeed: sum.distance / seconds,
    maxSpeed: max.speed,
    averageCadence: sum.cadenceSeconds > 0 ? sum.cadence / sum.cadenceSeconds : null,
    maxCadence: sum.cadenceSeconds > 0 ? max.cadence : null,
    revolutions: sum.cadenceSeconds > 0 ? sum.cadence / 60 : null,
    averageHeartRate: sum.heartSeconds > 0 ? sum.heart / sum.heartSeconds : null,
    maxHeartRate: sum.heartSeconds > 0 ? max.heart : null,
  };
}

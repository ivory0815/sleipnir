import type { BlockKind, Workout, WorkoutBlock, WorkoutGroup } from './workout';

const block = (kind: BlockKind, minutes: number, percent: number, cadence: number | null = null): WorkoutBlock => ({
  type: 'block', kind, seconds: minutes * 60, target: { unit: 'ftp', value: percent }, cadence,
});
const group = (repeat: number, ...blocks: WorkoutBlock[]): WorkoutGroup => ({ type: 'group', repeat, blocks });

/** Mitgelieferte Trainings, alle in Prozent der FTP. Kürzer als 1 min ist kein Block: So schnell stellt niemand den Trainer um. */
export const TEMPLATES: readonly Workout[] = [
  {
    id: 'kurz-locker', name: 'Kurz und locker', createdAt: 0,
    description: 'Lockere 20 Minuten für müde Tage.',
    items: [block('warmup', 4, 45), block('work', 12, 58), block('cooldown', 4, 45)],
  },
  {
    id: 'einsteiger-ausdauer', name: 'Einsteiger-Ausdauer', createdAt: 0,
    description: 'Ruhiges Grundlagentempo. Reden sollte noch gut gehen.',
    items: [block('warmup', 5, 50), block('work', 10, 60), block('work', 10, 66), block('cooldown', 5, 45)],
  },
  {
    id: 'sweetspot', name: 'Sweetspot 2 × 12', createdAt: 0,
    description: 'Knapp unter der Schwelle: fordernd, aber gut durchzuhalten.',
    items: [block('warmup', 5, 50), block('warmup', 5, 65), group(2, block('work', 12, 90), block('rest', 4, 50)), block('cooldown', 5, 45)],
  },
  {
    id: 'schwelle', name: 'Schwelle 3 × 8', createdAt: 0,
    description: 'Drei lange Intervalle an der FTP. Hart.',
    items: [block('warmup', 5, 50), block('warmup', 5, 70), group(3, block('work', 8, 100), block('rest', 4, 50)), block('cooldown', 5, 45)],
  },
  {
    id: 'vo2max-kurz', name: 'VO₂max kurz 5 × 2', createdAt: 0,
    description: 'Fünfmal zwei sehr harte Minuten, dazwischen gleich lange Erholung.',
    items: [block('warmup', 5, 50), block('warmup', 5, 70), group(5, block('work', 2, 115, 90), block('rest', 2, 50)), block('cooldown', 5, 45)],
  },
  {
    id: 'pyramide', name: 'Pyramide 1-2-3-4-3-2-1', createdAt: 0,
    description: 'Die Belastung wird länger und leichter, dann wieder kürzer und härter.',
    items: [
      block('warmup', 5, 50), block('warmup', 4, 65),
      block('work', 1, 110), block('rest', 2, 50), block('work', 2, 105), block('rest', 2, 50), block('work', 3, 100), block('rest', 2, 50),
      block('work', 4, 95), block('rest', 2, 50), block('work', 3, 100), block('rest', 2, 50), block('work', 2, 105), block('rest', 2, 50),
      block('work', 1, 110), block('cooldown', 6, 45),
    ],
  },
  {
    id: 'ftp-test', name: 'FTP-Test 20 Minuten', createdAt: 0,
    description: '20 Minuten so hart, wie du sie gerade durchhältst. Den Startwert mit + und − anpassen. Danach schlägt die App eine FTP vor. Nur gesund und ausgeruht fahren.',
    items: [
      block('warmup', 5, 50), block('warmup', 5, 65), group(3, block('work', 1, 95, 95), block('rest', 1, 50)),
      block('rest', 4, 50), block('test', 20, 100), block('cooldown', 8, 45),
    ],
  },
];

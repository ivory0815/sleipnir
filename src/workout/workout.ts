/** Trainings: Aufbau, Prüfung und Umrechnung in einen Ablauf. Ohne DOM und ohne Datenbank. */

/** test = Leistungstest: Das Ziel ist nur ein Startwert, die Leistung wählt der Nutzer. */
export type BlockKind = 'warmup' | 'work' | 'rest' | 'cooldown' | 'test';

export const BLOCK_NAMES: Readonly<Record<BlockKind, string>> = {
  warmup: 'Aufwärmen',
  work: 'Belastung',
  rest: 'Erholung',
  cooldown: 'Ausfahren',
  test: 'Test',
};

export interface Target {
  unit: 'ftp' | 'watts';
  /** Prozent der FTP oder Watt. */
  value: number;
}

export interface WorkoutBlock {
  type: 'block';
  kind: BlockKind;
  seconds: number;
  target: Target;
  /** Vorgabe in U/min. null = frei. */
  cadence: number | null;
}

export interface WorkoutGroup {
  type: 'group';
  repeat: number;
  blocks: WorkoutBlock[];
}

export type WorkoutItem = WorkoutBlock | WorkoutGroup;

export interface Workout {
  id: string;
  name: string;
  /** Nur bei Vorlagen. */
  description?: string;
  /** 0 = Vorlage. */
  createdAt: number;
  items: WorkoutItem[];
}

export const LIMITS = {
  seconds: [10, 7200],
  ftp: [30, 200],
  watts: [20, 1000],
  cadence: [40, 130],
  repeat: [1, 30],
} as const satisfies Record<string, readonly [number, number]>;
export const MAX_STEPS = 200;
export const MAX_SECONDS = 4 * 3600;
export const MAX_NAME = 60;

/** Ein Block im Ablauf, Wiederholungen aufgelöst. */
export interface WorkoutStep {
  kind: BlockKind;
  seconds: number;
  /** Ziel in Watt bei 100 % Intensität. */
  watts: number;
  cadence: number | null;
  /** Der wievielte von wie vielen in einer Wiederholung. */
  round: readonly [number, number] | null;
}

export const targetWatts = ({ unit, value }: Target, ftpWatts: number): number => (unit === 'watts' ? value : (value / 100) * ftpWatts);

/** Auf 5 W: Feiner lässt sich am Trainer kaum einstellen. */
export const roundWatts = (watts: number): number => Math.round(watts / 5) * 5;

export function stepsOf({ items }: Pick<Workout, 'items'>, ftpWatts: number): WorkoutStep[] {
  const step = ({ kind, seconds, target, cadence }: WorkoutBlock, round: WorkoutStep['round']): WorkoutStep => ({ kind, seconds, watts: targetWatts(target, ftpWatts), cadence, round });
  return items.flatMap((item) =>
    item.type === 'block'
      ? [step(item, null)]
      : Array.from({ length: item.repeat }, (_, index) => item.blocks.map((block) => step(block, item.repeat > 1 ? [index + 1, item.repeat] : null))).flat(),
  );
}

export const totalSeconds = (steps: readonly Pick<WorkoutStep, 'seconds'>[]): number => steps.reduce((sum, { seconds }) => sum + seconds, 0);

export function averageTarget(steps: readonly WorkoutStep[]): number {
  return steps.reduce((sum, { watts, seconds }) => sum + watts * seconds, 0) / (totalSeconds(steps) || 1);
}

/** Grund, aus dem ein Training so nicht gespeichert werden kann. null = in Ordnung. */
export function workoutProblem({ name, items }: Pick<Workout, 'name' | 'items'>): string | null {
  if (name.trim() === '') return 'Bitte einen Namen eingeben.';
  const steps = stepsOf({ items }, 200);
  if (steps.length === 0) return 'Das Training braucht mindestens einen Block.';
  if (steps.length > MAX_STEPS) return `Höchstens ${MAX_STEPS} Blöcke, Wiederholungen mitgezählt. Es sind ${steps.length}.`;
  if (totalSeconds(steps) > MAX_SECONDS) return `Höchstens ${MAX_SECONDS / 3600} Stunden.`;
  return null;
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const within = (value: unknown, [min, max]: readonly [number, number]): value is number => typeof value === 'number' && value >= min && value <= max;

export const isKind = (value: unknown): value is BlockKind => typeof value === 'string' && Object.hasOwn(BLOCK_NAMES, value);

function checkBlock(value: unknown): WorkoutBlock | null {
  if (!isObject(value) || value['type'] !== 'block' || !isObject(value['target'])) return null;
  const { kind, seconds, cadence } = value;
  const { unit, value: amount } = value['target'];
  if (!isKind(kind) || !within(seconds, LIMITS.seconds) || (unit !== 'ftp' && unit !== 'watts') || !within(amount, LIMITS[unit])) return null;
  if (cadence !== null && !within(cadence, LIMITS.cadence)) return null;
  return { type: 'block', kind, seconds: Math.round(seconds), target: { unit, value: amount }, cadence };
}

function checkItem(value: unknown): WorkoutItem | null {
  if (!isObject(value) || value['type'] !== 'group') return checkBlock(value);
  const { repeat, blocks } = value;
  if (!within(repeat, LIMITS.repeat) || !Number.isInteger(repeat) || !Array.isArray(blocks) || blocks.length === 0) return null;
  const checked = blocks.map(checkBlock);
  return checked.every((block) => block !== null) ? { type: 'group', repeat, blocks: checked } : null;
}

/** Eigenes Training aus Datenbank oder Backup. null = beschädigt. */
export function checkWorkout(value: unknown): Workout | null {
  if (!isObject(value)) return null;
  const { id, name, createdAt, items } = value;
  if (typeof id !== 'string' || !id.startsWith(OWN_PREFIX) || typeof name !== 'string' || !Array.isArray(items) || items.length > MAX_STEPS) return null;
  const checked = items.map(checkItem);
  if (!checked.every((item) => item !== null)) return null;
  const workout: Workout = { id, name: name.slice(0, MAX_NAME), createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0, items: checked };
  return workoutProblem(workout) === null ? workout : null;
}

const OWN_PREFIX = 'eigen-';
export const newWorkoutId = (now: number): string => `${OWN_PREFIX}${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

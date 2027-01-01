import { MAX_NAME, newWorkoutId, type Workout, type WorkoutBlock, type WorkoutGroup, type WorkoutItem } from './workout';

/** Änderungen im Trainings-Editor. Jede liefert eine neue Liste und die Stelle, die danach gewählt ist. */

/** Stelle in der Liste, bei Blöcken in einer Gruppe mit zweiter Zahl. */
export type Path = readonly [item: number, block?: number];
export interface Edited {
  items: WorkoutItem[];
  path: Path | null;
}

export const newBlock = (): WorkoutBlock => ({ type: 'block', kind: 'work', seconds: 300, target: { unit: 'ftp', value: 75 }, cadence: null });
export const newGroup = (): WorkoutGroup => ({
  type: 'group',
  repeat: 4,
  blocks: [
    { type: 'block', kind: 'work', seconds: 180, target: { unit: 'ftp', value: 100 }, cadence: null },
    { type: 'block', kind: 'rest', seconds: 120, target: { unit: 'ftp', value: 50 }, cadence: null },
  ],
});

const clone = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function newWorkout(now: number): Workout {
  return {
    id: newWorkoutId(now), name: 'Mein Training', createdAt: now,
    items: [
      { type: 'block', kind: 'warmup', seconds: 600, target: { unit: 'ftp', value: 55 }, cadence: null },
      newGroup(),
      { type: 'block', kind: 'cooldown', seconds: 300, target: { unit: 'ftp', value: 45 }, cadence: null },
    ],
  };
}

/** Eigene, bearbeitbare Kopie einer Vorlage oder eines eigenen Trainings. Gespeichert ist sie damit noch nicht. */
export function copyOf({ name, items }: Workout, now: number): Workout {
  const suffix = ' (Kopie)';
  return { id: newWorkoutId(now), name: name.slice(0, MAX_NAME - suffix.length) + suffix, createdAt: now, items: clone(items) };
}

export function itemAt(items: readonly WorkoutItem[], [index, inner]: Path): WorkoutItem | null {
  const item = items[index];
  if (inner === undefined) return item ?? null;
  return item?.type === 'group' ? (item.blocks[inner] ?? null) : null;
}

/** Wendet eine Änderung auf die Liste an, in der die Stelle liegt: alle Blöcke oder die einer Gruppe. */
function within(items: readonly WorkoutItem[], [index, inner]: Path, change: (list: WorkoutItem[], at: number) => number): Edited {
  if (inner === undefined) {
    const list = [...items];
    const at = change(list, index);
    return { items: list, path: list.length > 0 ? [Math.min(list.length - 1, Math.max(0, at))] : null };
  }
  const group = items[index];
  if (group?.type !== 'group') return { items: [...items], path: null };
  const blocks: WorkoutItem[] = [...group.blocks];
  const at = change(blocks, inner);
  // Eine leere Gruppe hat keinen Sinn.
  if (blocks.length === 0) return within(items, [index], (list, place) => (list.splice(place, 1), place));
  const next = items.map((item, place) => (place === index ? { ...group, blocks: blocks as WorkoutBlock[] } : item));
  return { items: next, path: [index, Math.min(blocks.length - 1, Math.max(0, at))] };
}

export const replaceAt = (items: readonly WorkoutItem[], path: Path, item: WorkoutItem): Edited => within(items, path, (list, at) => ((list[at] = item), at));
export const removeAt = (items: readonly WorkoutItem[], path: Path): Edited => within(items, path, (list, at) => (list.splice(at, 1), at));
export const duplicateAt = (items: readonly WorkoutItem[], path: Path): Edited =>
  within(items, path, (list, at) => (list.splice(at + 1, 0, clone(list[at]!)), at + 1));

/** by = -1 nach oben, 1 nach unten. Am Rand passiert nichts. */
export const moveAt = (items: readonly WorkoutItem[], path: Path, by: -1 | 1): Edited =>
  within(items, path, (list, at) => {
    const to = at + by;
    if (to < 0 || to >= list.length) return at;
    [list[at], list[to]] = [list[to]!, list[at]!];
    return to;
  });

/** Hinter die gewählte Stelle, ohne Wahl ans Ende. Gruppen kommen nie in Gruppen. */
export function insertAfter(items: readonly WorkoutItem[], path: Path | null, item: WorkoutItem): Edited {
  if (!path || items.length === 0) return { items: [...items, item], path: [items.length] };
  const target: Path = item.type === 'group' ? [path[0]] : path;
  return within(items, target, (list, at) => (list.splice(at + 1, 0, item), at + 1));
}

export function addToGroup(items: readonly WorkoutItem[], index: number, block: WorkoutBlock): Edited {
  const group = items[index];
  if (group?.type !== 'group') return { items: [...items], path: [index] };
  return insertAfter(items, [index, group.blocks.length - 1], block);
}

import { errorText } from '../lib/format';
import type { RideRecord } from '../ride/record';
import type { TrackData } from '../ride/route';
import type { RouteLibrary } from '../ride/routeLibrary';
import type { RideStore } from '../storage/rideStore';
import type { WorkoutLibrary } from '../workout/library';
import type { Workout } from '../workout/workout';
import type { Backup } from './backup';

/** Alles Gespeicherte, das ins Backup gehört. */
export interface Shelves {
  store: RideStore;
  library: RouteLibrary;
  workouts: WorkoutLibrary;
}

/** Was ein Backup enthält und es hier noch nicht gibt. */
export interface Missing {
  rides: RideRecord[];
  routes: TrackData[];
  workouts: Workout[];
}

/** Liest alles außer den Fahrten. Wirft, wenn etwas nicht lesbar ist: Ein Backup davon wäre unvollständig. */
export async function readShelves({ library, workouts }: Omit<Shelves, 'store'>): Promise<void> {
  await library.load();
  if (library.problem) throw new Error(`Strecken nicht lesbar: ${library.problem}`);
  await workouts.load();
  if (workouts.problem) throw new Error(`Trainings nicht lesbar: ${workouts.problem}`);
}

export async function findMissing(shelves: Shelves, backup: Backup): Promise<Missing> {
  const { store, library, workouts } = shelves;
  await readShelves(shelves);
  const known = new Set((await store.list()).map(({ id }) => id));
  return {
    rides: backup.rides.filter(({ id }) => !known.has(id)),
    routes: backup.routes.filter(({ id }) => !library.find(id)),
    workouts: backup.workouts.filter(({ id }) => !workouts.find(id)),
  };
}

/** Ergänzt das Fehlende. Bricht es ab, bleibt alles bis dahin Gespeicherte. */
export async function addMissing({ store, library, workouts }: Shelves, missing: Missing): Promise<void> {
  let done = 0;
  try {
    for (const record of missing.rides) {
      await store.saveRecord(record);
      done++;
    }
    for (const route of missing.routes) {
      const problem = await library.add(route);
      if (problem) throw new Error(`Strecke „${route.name}“ nicht gespeichert: ${problem}`);
    }
    for (const workout of missing.workouts) await workouts.save(workout);
  } catch (error) {
    throw new Error(`${done} von ${missing.rides.length} Fahrten importiert. ${errorText(error)}`);
  }
}

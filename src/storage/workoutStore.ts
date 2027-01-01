import { checkWorkout, type Workout } from '../workout/workout';
import { Database } from './database';

const WORKOUTS = 'trainings';

/** Eigene Trainings. Eigene Datenbank wie bei den Strecken, damit die Fahrten unberührt bleiben. */
export class WorkoutStore {
  private readonly database: Database;

  constructor(name = 'sleipnir-trainings', timeoutMs = 5000) {
    this.database = new Database(name, { [WORKOUTS]: 'id' }, timeoutMs);
  }

  save(workout: Workout): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(WORKOUTS).put(workout);
    });
  }

  /** Älteste zuerst. Beschädigte Einträge fehlen. */
  async list(): Promise<Workout[]> {
    const found = await this.database.read<unknown[]>((transaction) => transaction.objectStore(WORKOUTS).getAll());
    return found.flatMap((entry) => checkWorkout(entry) ?? []).sort((a, b) => a.createdAt - b.createdAt);
  }

  remove(id: string): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(WORKOUTS).delete(id);
    });
  }
}

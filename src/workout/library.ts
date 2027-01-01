import { errorText } from '../lib/format';
import { TEMPLATES } from './templates';
import { checkWorkout, type Workout } from './workout';

export interface WorkoutSink {
  save(workout: Workout): Promise<void>;
  list(): Promise<Workout[]>;
  remove(id: string): Promise<void>;
}

/** Alle wählbaren Trainings: Vorlagen und eigene. */
export class WorkoutLibrary {
  /** Grund, falls die eigenen Trainings nicht lesbar waren. */
  problem: string | null = null;
  private saved: Workout[] = [];
  private loading: Promise<void> | null = null;

  constructor(private readonly store: WorkoutSink) {}

  /** Eigene Trainings, älteste zuerst. */
  get own(): readonly Workout[] {
    return this.saved;
  }

  /** Liest die eigenen Trainings einmal; nach einem Fehler beim nächsten Aufruf erneut. Wirft nie. */
  load(): Promise<void> {
    return (this.loading ??= this.store.list().then(
      (found) => {
        const known = new Set(this.saved.map(({ id }) => id));
        this.saved = [...found.filter(({ id }) => !known.has(id)), ...this.saved];
        this.problem = null;
      },
      (error: unknown) => {
        this.problem = errorText(error);
        this.loading = null;
      },
    ));
  }

  /** null = ohne Training, auch wenn es das gewählte nicht mehr gibt. */
  find(id: string): Workout | null {
    return [...TEMPLATES, ...this.saved].find((workout) => workout.id === id) ?? null;
  }

  /** Neu oder geändert. Wirft, wenn es nicht gespeichert ist; dann gilt weiter der alte Stand. */
  async save(workout: Workout): Promise<void> {
    const checked = checkWorkout(workout);
    if (!checked) throw new Error('Das Training ist nicht vollständig');
    await this.store.save(checked);
    const known = this.saved.some(({ id }) => id === checked.id);
    this.saved = known ? this.saved.map((other) => (other.id === checked.id ? checked : other)) : [...this.saved, checked];
  }

  async remove(id: string): Promise<void> {
    await this.store.remove(id);
    this.saved = this.saved.filter((workout) => workout.id !== id);
  }
}

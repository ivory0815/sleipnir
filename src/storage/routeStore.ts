import { checkTrack } from '../ride/gpx';
import type { TrackData } from '../ride/route';
import { Database } from './database';

const ROUTES = 'strecken';

/**
 * Importierte Strecken. Eigene Datenbank neben den Fahrten: Deren Aufbau bleibt unberührt, auch eine
 * ältere Fassung der App kann sie weiter öffnen.
 */
export class RouteStore {
  private readonly database: Database;

  constructor(name = 'sleipnir-strecken', timeoutMs = 5000) {
    this.database = new Database(name, { [ROUTES]: 'id' }, timeoutMs);
  }

  save(track: TrackData): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(ROUTES).put(track);
    });
  }

  /** Älteste zuerst. Beschädigte Einträge fehlen. */
  async list(): Promise<TrackData[]> {
    const found = await this.database.read<unknown[]>((transaction) => transaction.objectStore(ROUTES).getAll());
    return found.flatMap((entry) => checkTrack(entry) ?? []).sort((a, b) => a.createdAt - b.createdAt);
  }

  remove(id: string): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(ROUTES).delete(id);
    });
  }
}

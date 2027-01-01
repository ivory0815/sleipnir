import type { RideMeta, RideRecord, RideSample } from '../ride/record';
import { Database } from './database';
import { chunksOf, type RideSink, type SampleChunk } from '../ride/rideRecorder';

const META = 'fahrten';
const CHUNKS = 'messpunkte';

interface StoredChunk {
  rideId: string;
  index: number;
  samples: RideSample[];
}

/**
 * Fahrten in IndexedDB: Kopfdaten und Messpunkte (in Blöcken) getrennt, damit die Liste schnell
 * bleibt und während der Fahrt nur wenig geschrieben wird. Jede Änderung ist eine Transaktion,
 * ein Absturz hinterlässt also nie eine halbe Sicherung.
 */
export class RideStore implements RideSink {
  private readonly database: Database;

  constructor(name = 'sleipnir', timeoutMs = 5000) {
    this.database = new Database(name, { [META]: 'id', [CHUNKS]: ['rideId', 'index'] }, timeoutMs);
  }

  save(meta: RideMeta, chunks: SampleChunk[]): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(META).put(meta);
      for (const chunk of chunks) transaction.objectStore(CHUNKS).put({ rideId: meta.id, ...chunk } satisfies StoredChunk);
    });
  }

  async saveRecord({ samples, ...meta }: RideRecord): Promise<void> {
    await this.save(meta, chunksOf(samples));
  }

  /** Neueste zuerst. */
  async list(): Promise<RideMeta[]> {
    const rides = await this.database.read<RideMeta[]>((transaction) => transaction.objectStore(META).getAll());
    return rides.sort((a, b) => b.startedAt - a.startedAt);
  }

  async load(id: string): Promise<RideRecord | null> {
    let meta: IDBRequest<RideMeta | undefined>;
    let chunks: IDBRequest<StoredChunk[]>;
    await this.database.run('readonly', (transaction) => {
      meta = transaction.objectStore(META).get(id);
      chunks = transaction.objectStore(CHUNKS).getAll(chunkRange(id));
    });
    return meta!.result ? { ...meta!.result, samples: chunks!.result.flatMap(({ samples }) => samples) } : null;
  }

  remove(id: string): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(META).delete(id);
      transaction.objectStore(CHUNKS).delete(chunkRange(id));
    });
  }
}

function chunkRange(id: string): IDBKeyRange {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

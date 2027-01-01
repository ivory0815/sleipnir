/** Kleiner Speichertest: schreiben, Seite neu laden, wieder lesen. */

const DB_NAME = 'indoor-cycling-diagnose';
const STORE = 'speichertest';
const KEY = 'letzter-eintrag';

export interface StorageRecord {
  writtenAt: number;
  /** Kennung des Seitenaufrufs, damit "nach Neuladen gelesen" nachweisbar ist. */
  pageLoadId: string;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB ist nicht verfügbar'));
      return;
    }
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Öffnen fehlgeschlagen'));
    request.onblocked = () => reject(new Error('Datenbank ist blockiert'));
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await openDb();
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      // Erst oncomplete heißt: wirklich gespeichert.
      transaction.oncomplete = () => resolve(request.result);
      transaction.onerror = () => reject(transaction.error ?? new Error('Zugriff fehlgeschlagen'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Zugriff abgebrochen'));
    });
  } finally {
    db.close();
  }
}

export async function writeRecord(record: StorageRecord): Promise<void> {
  await run('readwrite', (store) => store.put(record, KEY));
}

export async function readRecord(): Promise<StorageRecord | null> {
  return ((await run('readonly', (store) => store.get(KEY))) as StorageRecord | undefined) ?? null;
}

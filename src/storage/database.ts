/** Gemeinsame Technik der Speicher in IndexedDB. */
export class Database {
  private connection: Promise<IDBDatabase> | null = null;

  constructor(
    private readonly name: string,
    private readonly stores: Readonly<Record<string, string | string[]>>,
    /** WebKit lässt Zugriffe nach dem Aufwachen teils endlos hängen. Danach neu verbinden. */
    private readonly timeoutMs: number,
  ) {}

  async read<T>(action: (transaction: IDBTransaction) => IDBRequest<T>): Promise<T> {
    let request: IDBRequest<T>;
    await this.run('readonly', (transaction) => {
      request = action(transaction);
    });
    return request!.result;
  }

  /** Zweiter Versuch mit neuer Verbindung; alle Zugriffe dürfen gefahrlos doppelt laufen. */
  async run(mode: IDBTransactionMode, action: (transaction: IDBTransaction) => void): Promise<void> {
    try {
      await this.attempt(mode, action);
    } catch {
      await this.attempt(mode, action);
    }
  }

  private async attempt(mode: IDBTransactionMode, action: (transaction: IDBTransaction) => void): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Der Speicher antwortet nicht')), this.timeoutMs);
    });
    try {
      await Promise.race([this.transact(mode, action), timeout]);
    } catch (error) {
      // Die Verbindung kann verloren sein (iPad im Hintergrund): beim nächsten Zugriff neu öffnen.
      this.disconnect();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  private async transact(mode: IDBTransactionMode, action: (transaction: IDBTransaction) => void): Promise<void> {
    const db = await (this.connection ??= this.open());
    await new Promise<void>((resolve, reject) => {
      const transaction = db.transaction(Object.keys(this.stores), mode);
      // Erst oncomplete heißt: wirklich gespeichert.
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Zugriff fehlgeschlagen'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Zugriff abgebrochen'));
      try {
        action(transaction);
      } catch (error) {
        // Sonst würde der schon angemeldete Teil trotzdem gespeichert.
        transaction.abort();
        reject(error);
      }
    });
  }

  private disconnect(): void {
    const old = this.connection;
    this.connection = null;
    old?.then((db) => db.close()).catch(() => {});
  }

  private open(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB ist nicht verfügbar'));
        return;
      }
      const request = indexedDB.open(this.name, 1);
      request.onupgradeneeded = () => {
        for (const [store, keyPath] of Object.entries(this.stores)) request.result.createObjectStore(store, { keyPath });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onclose = db.onversionchange = () => this.disconnect();
        resolve(db);
      };
      request.onerror = () => reject(request.error ?? new Error('Öffnen fehlgeschlagen'));
      request.onblocked = () => reject(new Error('Datenbank ist blockiert'));
    });
  }
}

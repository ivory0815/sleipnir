import { Database } from '../storage/database';
import type { Cell } from './build';
import { pack, unpack } from './pack';
import { OLDEST, VERSION, type Block, type Head, type Shelf } from './types';

const HEADS = 'koepfe';
const BLOCKS = 'bloecke';
const CELLS = 'karten';
const SHELVES = [undefined, 'a', 'b'] as const;

/** Alles, was zu einer Strecke gehört: von "id/" bis vor "id0" (0 folgt auf /). */
const ownRange = (id: string): IDBKeyRange => IDBKeyRange.bound(`${id}/`, `${id}0`, false, true);
/** Blöcke eines Fachs. Ohne Fach (Fassung 1) folgt gleich die Nummer des Blocks, und Ziffern und Minus stehen vor den Buchstaben. */
const shelfRange = (id: string, shelf?: Shelf): IDBKeyRange => (shelf ? IDBKeyRange.bound(`${id}/${shelf}/`, `${id}/${shelf}0`, false, true) : IDBKeyRange.bound(`${id}/`, `${id}/a`, false, true));
const blockName = (id: string, shelf: Shelf | undefined, bx: number, bz: number): string => (shelf ? `${id}/${shelf}/${bx}/${bz}` : `${id}/${bx}/${bz}`);
const readable = ({ version }: Head): boolean => version >= OLDEST && version <= VERSION;

/**
 * Gerechnete Welten, eine eigene Datenbank neben Fahrten und Strecken. Ein Kopf je Strecke, die Blöcke einzeln und
 * gepackt, dazu die geholten Karten, bis die Welt fertig ist: So setzt ein abgebrochener Versuch dort fort, wo er war.
 */
export class WorldStore {
  private readonly database: Database;

  constructor(name = 'sleipnir-welten', timeoutMs = 20_000) {
    this.database = new Database(name, { [HEADS]: 'id', [BLOCKS]: 'key', [CELLS]: 'key' }, timeoutMs);
  }

  /** Vollständige, lesbare Welten, Strecken mit Welten einer fremden Fassung und solche, bei denen das Laden angefangen hat. */
  async overview(): Promise<{ heads: Head[]; outdated: string[]; started: string[] }> {
    const all = (await this.database.read<unknown[]>((transaction) => transaction.objectStore(HEADS).getAll())) as Head[];
    const keys = await this.database.read<IDBValidKey[]>((transaction) => transaction.objectStore(CELLS).getAllKeys());
    return {
      heads: all.filter(readable),
      outdated: all.filter((head) => !readable(head)).map(({ id }) => id),
      started: [...new Set(keys.map((key) => String(key).split('/', 1)[0]!))],
    };
  }

  async head(id: string): Promise<Head | null> {
    const found = await this.database.read<unknown>((transaction) => transaction.objectStore(HEADS).get(id));
    return found && readable(found as Head) ? (found as Head) : null;
  }

  /** Macht die Welt gültig, löst damit eine ältere ab und wirft deren Blöcke und die geholten Karten weg. */
  finish(head: Head): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(HEADS).put(head);
      for (const shelf of SHELVES) if (shelf !== head.shelf) transaction.objectStore(BLOCKS).delete(shelfRange(head.id, shelf));
      transaction.objectStore(CELLS).delete(ownRange(head.id));
    });
  }

  /** Vor dem Rechnen: liefert das freie Fach, geleert von abgebrochenen Versuchen. Die bisherige Welt und geholte Karten bleiben. */
  async begin(id: string): Promise<Shelf> {
    const known = (await this.database.read<unknown>((transaction) => transaction.objectStore(HEADS).get(id))) as Head | undefined;
    const free: Shelf = known?.shelf === 'a' ? 'b' : 'a';
    await this.database.run('readwrite', (transaction) => {
      for (const shelf of SHELVES) if (!known || shelf !== known.shelf) transaction.objectStore(BLOCKS).delete(shelfRange(id, shelf));
    });
    return free;
  }

  /** Verwirft einen Versuch samt geholten Karten. Eine fertige Welt bleibt. */
  async discard(id: string): Promise<void> {
    await this.begin(id);
    await this.database.run('readwrite', (transaction) => {
      transaction.objectStore(CELLS).delete(ownRange(id));
    });
  }

  remove(id: string): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(HEADS).delete(id);
      for (const store of [BLOCKS, CELLS]) transaction.objectStore(store).delete(ownRange(id));
    });
  }

  async saveBlock(id: string, shelf: Shelf | undefined, block: Block): Promise<number> {
    const data = await pack(block);
    await this.put(BLOCKS, blockName(id, shelf, block.bx, block.bz), data);
    return data.byteLength;
  }

  async block({ id, shelf }: Pick<Head, 'id' | 'shelf'>, bx: number, bz: number): Promise<Block | null> {
    return this.get<Block>(BLOCKS, blockName(id, shelf, bx, bz));
  }

  async saveCell(id: string, key: string, cell: Cell): Promise<void> {
    await this.put(CELLS, `${id}/${key}`, await pack(cell));
  }

  async cell(id: string, key: string): Promise<Cell | null> {
    return this.get<Cell>(CELLS, `${id}/${key}`);
  }

  /** Höhenkacheln liegen wie die Karten nur bis zum Ende des Rechnens hier: Ein neuer Versuch holt sie nicht noch einmal. */
  saveTile(id: string, key: string, data: Uint8Array): Promise<void> {
    return this.put(CELLS, `${id}/hoehe/${key}`, data.slice().buffer);
  }

  async tile(id: string, key: string): Promise<Uint8Array | null> {
    const found = await this.database.read<unknown>((transaction) => transaction.objectStore(CELLS).get(`${id}/hoehe/${key}`));
    return found ? new Uint8Array((found as { data: ArrayBuffer }).data) : null;
  }

  private put(store: string, key: string, data: ArrayBuffer): Promise<void> {
    return this.database.run('readwrite', (transaction) => {
      transaction.objectStore(store).put({ key, data });
    });
  }

  private async get<T>(store: string, key: string): Promise<T | null> {
    const found = await this.database.read<unknown>((transaction) => transaction.objectStore(store).get(key));
    return found ? unpack<T>((found as { data: ArrayBuffer }).data) : null;
  }
}

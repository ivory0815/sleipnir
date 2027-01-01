import { errorText } from '../lib/format';
import { checkTrack, importGpx } from './gpx';
import { Track, type Route, type TrackData } from './route';
import { BUILT_IN, FJELL } from './routes';
import type { Surroundings } from './surroundings';

export interface RouteSink {
  save(track: TrackData): Promise<void>;
  list(): Promise<TrackData[]>;
  remove(id: string): Promise<void>;
}

export interface ImportResult {
  route: Track;
  notes: string[];
}

/** Alle wählbaren Strecken: eingebaute und importierte. */
export class RouteLibrary {
  /** Grund, falls die importierten Strecken nicht lesbar waren. */
  problem: string | null = null;
  private imported: Track[] = [];
  private loading: Promise<void> | null = null;

  constructor(private readonly store: RouteSink) {}

  get routes(): readonly Route[] {
    return [...BUILT_IN, ...this.imported];
  }

  /** Liest die importierten Strecken einmal; nach einem Fehler beim nächsten Aufruf erneut. Wirft nie. */
  load(): Promise<void> {
    return (this.loading ??= this.store.list().then(
      (tracks) => {
        const known = new Set(this.imported.map(({ id }) => id));
        this.imported = [...tracks.filter(({ id }) => !known.has(id)).map((data) => new Track(data)), ...this.imported];
        this.problem = null;
      },
      (error: unknown) => {
        this.problem = errorText(error);
        this.loading = null;
      },
    ));
  }

  /** undefined = Fahrt aus der Zeit, als es nur die Fjellrunde gab. */
  find(id: string | undefined): Route | null {
    if (id === undefined) return FJELL;
    return this.routes.find((route) => route.id === id) ?? null;
  }

  /** Gewählte Strecke; gibt es sie nicht mehr, die Fjellrunde. */
  chosen(id: string): Route {
    return this.find(id) ?? FJELL;
  }

  isImported(route: Route): boolean {
    return this.imported.some(({ id }) => id === route.id);
  }

  get tracks(): TrackData[] {
    return this.imported.map(({ data }) => data);
  }

  /** Wirft GpxError mit einem Text für den Nutzer. Dieselbe Datei ergibt immer dieselbe Strecke. */
  async importFile(bytes: Uint8Array, fileName: string, now: number): Promise<ImportResult> {
    const { data, notes } = importGpx(bytes, fileName, idOf(bytes), now);
    const known = this.imported.find(({ id }) => id === data.id);
    if (known) {
      const notes = ['Diese Datei war schon importiert.'];
      if (known.data.heights.length !== data.heights.length) return { route: known, notes };
      // Importiert, bevor es den Geist oder die echte Umgebung gab: nur das Fehlende nachtragen.
      const { times, origin } = data;
      const late = { ...(times && !known.data.times && { times }), ...(origin && !known.data.origin && { origin }) };
      if (Object.keys(late).length === 0) return { route: known, notes };
      const { track, problem } = await this.put({ ...known.data, ...late });
      if (late.times) notes.push('Die Zeiten der Originaltour sind ergänzt, sie kann jetzt als Geist mitfahren.');
      return { route: track, notes: [...notes, ...(problem ? [`Speichern gescheitert, das gilt nur bis zum Neuladen: ${problem}`] : [])] };
    }
    const problem = await this.add(data);
    return { route: this.imported.at(-1)!, notes: problem ? [...notes, `Speichern gescheitert, die Strecke bleibt nur bis zum Neuladen: ${problem}`] : notes };
  }

  /** Nimmt eine Strecke auf. Liefert den Grund, falls das Speichern scheitert; fahren lässt sie sich trotzdem. */
  async add(data: TrackData): Promise<string | null> {
    return (await this.put(data)).problem;
  }

  /** Speichert die echte Umgebung. null = Die Strecke gibt es nicht mehr. */
  async addSurroundings(id: string, surroundings: Surroundings): Promise<{ track: Track; problem: string | null } | null> {
    const known = this.imported.find((track) => track.id === id);
    return known ? this.put({ ...known.data, surroundings }) : null;
  }

  private async put(data: TrackData): Promise<{ track: Track; problem: string | null }> {
    const track = new Track(data);
    if (!checkTrack(data)) throw new Error('Strecke ist beschädigt');
    const known = this.imported.some(({ id }) => id === track.id);
    this.imported = known ? this.imported.map((other) => (other.id === track.id ? track : other)) : [...this.imported, track];
    try {
      await this.store.save(data);
      return { track, problem: null };
    } catch (error) {
      return { track, problem: errorText(error) };
    }
  }

  async remove(route: Route): Promise<void> {
    await this.store.remove(route.id);
    this.imported = this.imported.filter(({ id }) => id !== route.id);
  }
}

/** Kennung aus dem Inhalt (FNV-1a mit zwei Startwerten). */
function idOf(bytes: Uint8Array): string {
  let [a, b] = [0x811c9dc5, 0x01234567];
  for (const byte of bytes) {
    a = Math.imul(a ^ byte, 0x01000193);
    b = Math.imul(b ^ byte, 0x01000193) ^ (b >>> 15);
  }
  return `gpx-${(a >>> 0).toString(36)}${(b >>> 0).toString(36)}-${bytes.length.toString(36)}`;
}

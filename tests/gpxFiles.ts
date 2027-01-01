/** GPX-Dateien für die Prüfungen, aus einer Bahn in m (x nach Osten, y nach Norden). */
const METERS = 111_194.93;
const [LAT, LON] = [47.5, 11];

export interface Place {
  x: number;
  y: number;
  height?: number | null;
  /** Sekunden nach dem Start. Fehlt sie überall, tragen alle Punkte dieselbe Uhrzeit. */
  time?: number;
}

/** Fester Zufall, normalverteilt. */
export function createNoise(seed = 1): () => number {
  let state = seed;
  const next = (): number => (state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296) / 4_294_967_296;
  return () => Math.sqrt(-2 * Math.log(next() || 1e-9)) * Math.cos(2 * Math.PI * next());
}

export function points(places: readonly Place[], tag = 'trkpt'): string {
  return places
    .map(({ x, y, height, time = 0 }) => {
      const lat = (LAT + y / METERS).toFixed(7);
      const lon = (LON + x / METERS / Math.cos((LAT * Math.PI) / 180)).toFixed(7);
      return `<${tag} lat="${lat}" lon="${lon}">${height == null ? '' : `<ele>${height.toFixed(1)}</ele>`}<time>${new Date(Date.UTC(2026, 5, 1, 10) + time * 1000).toISOString()}</time></${tag}>`;
    })
    .join('\n');
}

export const gpx = (body: string): string => `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Test" xmlns="http://www.topografix.com/GPX/1/1">\n${body}\n</gpx>\n`;
export const track = (places: readonly Place[], name = 'Testtour'): string => gpx(`<trk><name>${name}</name><trkseg>${points(places)}</trkseg></trk>`);

/** Gewundene Tour von A nach B. */
export function tour(kilometers: number, { every = 20, jitter = 0, climb = 0, rough = 0 } = {}): Place[] {
  const noise = createNoise(7);
  let [x, y, heading] = [0, 0, 0];
  return Array.from({ length: Math.round((kilometers * 1000) / every) + 1 }, (_, index) => {
    const at = index * every;
    heading = 0.9 * Math.sin(at / 900) + 1.3 * Math.sin(at / 260) + at / 9000;
    if (index > 0) [x, y] = [x + Math.cos(heading) * every, y + Math.sin(heading) * every];
    return { x: x + noise() * jitter, y: y + noise() * jitter, height: 500 + climb * 0.5 * (1 - Math.cos(at / 1500)) + noise() * rough };
  });
}

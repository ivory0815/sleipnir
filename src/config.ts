/**
 * Die beiden fremden Dienste, die nur beim Import einer GPX-Tour gebraucht werden. Beide erlauben den
 * Zugriff aus dem Browser (CORS); ein eigener Server ist nicht nötig. Beim Bauen änderbar, z. B.
 * VITE_OVERPASS_URL=https://… npm run build
 */
const env = (import.meta as { env?: Record<string, string | undefined> }).env;

/** Overpass-Abfrage über OpenStreetMap. Gemeinschaftsdienst: Nutzungsbedingungen beachten (README). */
export const OVERPASS_URL = env?.['VITE_OVERPASS_URL'] || 'https://overpass-api.de/api/interpreter';
/** Terrain Tiles im Format terrarium, ohne Schrägstrich am Ende: <URL>/<Zoom>/<x>/<y>.png */
export const ELEVATION_URL = env?.['VITE_ELEVATION_URL'] || 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium';

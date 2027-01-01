// Prüft, dass der Build nur die beiden bewusst erlaubten fremden Dienste kennt (src/config.ts) und sonst nichts
// von fremden Servern lädt.
// HTML/CSS dürfen gar keine absoluten URLs enthalten. In JS stehen durch Three.js
// Namensräume und Links in Kommentaren/Fehlertexten; die sind einzeln freigegeben.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const ALLOWED_IN_JS = [
  // Kartendaten und Höhenkacheln, nur beim GPX-Import. Eigene Adressen aus VITE_… kommen dazu.
  /^https:\/\/overpass-api\.de\/api\/interpreter$/,
  /^https:\/\/s3\.amazonaws\.com\/elevation-tiles-prod\/terrarium(\/|$)/,
  ...[process.env.VITE_OVERPASS_URL, process.env.VITE_ELEVATION_URL].filter(Boolean).map((url) => new RegExp(`^${url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\/|$)`)),
  /^https?:\/\/www\.w3\.org\//,
  // Namensräume in der TCX-Datei, nur Bezeichner.
  /^http:\/\/www\.garmin\.com\/xmlschemas\//,
  // Kein Link, sondern das Ende eines regulären Ausdrucks im glTF-Lader: /^https?:\/\//i.test(url)
  /^\/\/i\.test\(/,
];

const files = readdirSync('dist', { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.(html|css|js|webmanifest|svg)$/.test(entry.name))
  .map((entry) => join(entry.parentPath, entry.name));

let bad = 0;
for (const file of files) {
  const urls = readFileSync(file, 'utf8').match(/(?:https?:|wss?:)?\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+[^\s"'`)<>\\]*/gi) ?? [];
  for (const url of new Set(urls)) {
    if (/\.(js|svg)$/.test(file) && ALLOWED_IN_JS.some((re) => re.test(url))) continue;
    console.error(`Externe URL in ${file}: ${url}`);
    bad++;
  }
}
if (bad > 0) process.exit(1);
console.log(`Keine externen URLs in ${files.length} Dateien gefunden.`);

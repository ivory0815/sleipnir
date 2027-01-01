import { browserBluetooth } from '../sensors/gatt';

export interface EnvironmentEntry {
  label: string;
  value: string;
  /** true/false färbt den Eintrag, null ist neutral. */
  ok: boolean | null;
}

const STANDARD_BLUETOOTH = new Set([
  'constructor',
  'requestDevice',
  'getDevices',
  'getAvailability',
  'referringDevice',
  'requestLEScan',
  'onavailabilitychanged',
  'onadvertisementreceived',
  'ongattserverdisconnected',
  'oncharacteristicvaluechanged',
  'onserviceadded',
  'onservicechanged',
  'onserviceremoved',
  'addEventListener',
  'removeEventListener',
  'dispatchEvent',
  'when',
]);

/**
 * Listet Eigenschaften von navigator.bluetooth, die nicht zum Standard gehören. So zeigt
 * sich, ob der Browser eigene Zusatzfunktionen anbietet. Aufgerufen wird davon nichts.
 */
export function bluetoothExtras(): string[] {
  const names = new Set<string>();
  let current: object | null = browserBluetooth() ?? null;
  while (current && current !== Object.prototype) {
    for (const name of Object.getOwnPropertyNames(current)) {
      if (!STANDARD_BLUETOOTH.has(name) && !name.startsWith('_')) names.add(name);
    }
    current = Object.getPrototypeOf(current) as object | null;
  }
  return [...names].sort();
}

export function webglInfo(): { available: boolean; renderer: string } {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return { available: false, renderer: 'nicht verfügbar' };
    const extension = gl.getExtension('WEBGL_debug_renderer_info');
    const renderer = String(gl.getParameter(extension?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return { available: true, renderer };
  } catch {
    return { available: false, renderer: 'nicht verfügbar' };
  }
}

const webgl = webglInfo();
export const WEBGL_AVAILABLE = webgl.available;

const yesNo = (value: boolean): string => (value ? 'ja' : 'nein');

export function readEnvironment(): EnvironmentEntry[] {
  const nav = navigator as Navigator & { wakeLock?: unknown };
  const has = (value: boolean): Pick<EnvironmentEntry, 'value' | 'ok'> => ({ value: yesNo(value), ok: value });
  const extras = bluetoothExtras();
  return [
    { label: 'Sicherer Kontext (HTTPS)', ...has(window.isSecureContext) },
    { label: 'navigator.bluetooth vorhanden', ...has(browserBluetooth() !== undefined) },
    { label: 'Zusatzfunktionen in navigator.bluetooth', value: extras.join(', ') || 'keine', ok: null },
    { label: 'Screen Wake Lock API', ...has(nav.wakeLock !== undefined) },
    { label: 'WebGL 2', ...has(webgl.available) },
    { label: 'Grafikeinheit', value: webgl.renderer, ok: null },
    { label: 'Teilen (navigator.share)', ...has(typeof navigator.share === 'function') },
    { label: 'Zwischenablage', ...has(typeof navigator.clipboard?.writeText === 'function') },
    { label: 'IndexedDB', ...has(typeof indexedDB !== 'undefined') },
    { label: 'Adresse', value: location.origin, ok: null },
    {
      label: 'Fenster',
      value: `${window.innerWidth} × ${window.innerHeight}, Pixeldichte ${window.devicePixelRatio}`,
      ok: null,
    },
    { label: 'Sprache', value: navigator.language, ok: null },
    { label: 'User-Agent', value: navigator.userAgent, ok: null },
  ];
}

import { GHOST_OPTIONS, type GhostChoice } from './ride/ghost';
import { clampPacerWatts, MAX_PACERS } from './ride/pacers';
import type { PowerMode } from './ride/session';
import type { Quality } from './scene/quality';

export interface Settings {
  riderKg: number;
  heightCm: number;
  ftpWatts: number;
  bikeKg: number;
  crr: number;
  cdA: number;
  airDensity: number;
  efficiency: number;
  /** Gesamter Ton. */
  sound: boolean;
  /** Lautstärken in %. */
  signalVolume: number;
  rideVolume: number;
  ambienceVolume: number;
  /** Erinnerungen an Trinken, Elektrolyte und Snack: alle zusammen und einzeln. */
  fuelReminders: boolean;
  drinkReminders: boolean;
  electrolyteReminders: boolean;
  snackReminders: boolean;
  bottleMl: number;
  /** Übliche Menge je Erinnerung. */
  sipMl: number;
  /** Längster Abstand zwischen zwei Trink-Erinnerungen. */
  drinkMinutes: number;
  electrolyteMinutes: number;
  /** Kohlenhydrate je Snack, g. */
  snackCarbs: number;
  /** Selbst gemessene Schweißrate, ml/h. 0 = nicht gemessen. */
  sweatMl: number;
  quality: Quality;
  /** Kennung der gewählten Strecke. */
  course: string;
  /** Gewünschter Mitfahrer; gibt es ihn auf einer Strecke nicht, fährt dort keiner mit. */
  ghost: GhostChoice;
  /** Kennung des gewählten Trainings, leer = freie Fahrt. */
  workout: string;
  /** Wie eine Trainingsfahrt beginnt: ERG (die Rolle hält die Zielleistung) oder Strecke (die Rolle folgt der Steigung). */

  workoutMode: PowerMode;
  /** So viel von der Steigung der Strecke bekommt die Rolle, %. */
  gradeStrength: number;
  /** Zahl der Tempomacher, 0 = ohne. */
  pacers: number;
  /** Watt je Tempomacher, 0 = Vorschlag aus der FTP. */
  pacerWatts: readonly number[];
  /** Windschatten hinter Tempomachern. */
  draft: boolean;
  /** Segmente in der Fahrt ansagen. */
  sectors: boolean;
  /** Bildrate und Last während der Fahrt einblenden. */
  showFps: boolean;
  /** Pixeldichte senken, wenn die Bildrate dauerhaft unter dem Ziel der Stufe liegt. */
  autoResolution: boolean;
  /** Höchstens 30 Bilder pro Sekunde zeichnen, dafür in gleichen Abständen. */
  limitFps: boolean;
}

export type NumericSetting = Exclude<keyof Settings, 'quality' | 'course' | 'ghost' | 'workout' | 'workoutMode' | 'sound' | 'pacers' | 'pacerWatts' | 'draft' | 'sectors' | VolumeSetting | SwitchSetting | FuelSwitch>;
export type VolumeSetting = 'signalVolume' | 'rideVolume' | 'ambienceVolume';
export type SwitchSetting = 'showFps' | 'autoResolution' | 'limitFps';
export type FuelSwitch = 'fuelReminders' | 'drinkReminders' | 'electrolyteReminders' | 'snackReminders';

export const DEFAULT_SETTINGS: Readonly<Settings> = {
  riderKg: 75,
  heightCm: 175,
  ftpWatts: 200,
  bikeKg: 10,
  crr: 0.005,
  cdA: 0.35,
  airDensity: 1.2,
  efficiency: 0.97,
  sound: true,
  signalVolume: 70,
  rideVolume: 80,
  ambienceVolume: 70,
  fuelReminders: true,
  drinkReminders: true,
  electrolyteReminders: true,
  snackReminders: true,
  bottleMl: 750,
  sipMl: 125,
  drinkMinutes: 15,
  electrolyteMinutes: 45,
  snackCarbs: 25,
  sweatMl: 0,
  quality: 'mittel',
  course: 'fjellrunde',
  ghost: 'aus',
  workout: '',
  workoutMode: 'erg',
  gradeStrength: 50,
  pacers: 0,
  pacerWatts: [0, 0, 0],
  draft: true,
  sectors: true,
  showFps: false,
  autoResolution: true,
  limitFps: false,
};

export const SETTING_FIELDS: readonly {
  key: NumericSetting;
  label: string;
  unit: string;
  min: number;
  max: number;
  /** Höchste Zahl der Nachkommastellen in der Anzeige. */
  digits: number;
  /** Darf leer bleiben; gespeichert wird dann 0. */
  optional?: boolean;
}[] = [
  { key: 'riderKg', label: 'Fahrergewicht', unit: 'kg', min: 30, max: 250, digits: 1 },
  { key: 'heightCm', label: 'Größe', unit: 'cm', min: 120, max: 220, digits: 0 },
  { key: 'ftpWatts', label: 'FTP', unit: 'W', min: 50, max: 600, digits: 0 },
  { key: 'bikeKg', label: 'Rad', unit: 'kg', min: 3, max: 50, digits: 1 },
  { key: 'crr', label: 'Rollwiderstand (Crr)', unit: '', min: 0.001, max: 0.03, digits: 4 },
  { key: 'cdA', label: 'Luftwiderstand (CdA)', unit: 'm²', min: 0.15, max: 1, digits: 3 },
  { key: 'airDensity', label: 'Luftdichte', unit: 'kg/m³', min: 0.8, max: 1.5, digits: 3 },
  { key: 'efficiency', label: 'Wirkungsgrad', unit: '', min: 0.8, max: 1, digits: 3 },
  { key: 'gradeStrength', label: 'Steigungsstärke', unit: '%', min: 0, max: 100, digits: 0 },
  { key: 'bottleMl', label: 'Flaschengröße', unit: 'ml', min: 200, max: 2000, digits: 0 },
  { key: 'sipMl', label: 'Menge je Erinnerung', unit: 'ml', min: 50, max: 400, digits: 0 },
  { key: 'drinkMinutes', label: 'Trinken spätestens alle', unit: 'min', min: 5, max: 30, digits: 0 },
  { key: 'electrolyteMinutes', label: 'Elektrolyte danach alle', unit: 'min', min: 20, max: 120, digits: 0 },
  { key: 'snackCarbs', label: 'Kohlenhydrate je Snack', unit: 'g', min: 10, max: 100, digits: 0 },
  { key: 'sweatMl', label: 'Eigene Schweißrate (optional)', unit: 'ml/h', min: 200, max: 3000, digits: 0, optional: true },
];

export const VOLUME_FIELDS: readonly { key: VolumeSetting; label: string }[] = [
  { key: 'signalVolume', label: 'Signale' },
  { key: 'rideVolume', label: 'Fahrgeräusche' },
  { key: 'ambienceVolume', label: 'Umgebung' },
];

/** Der erste schaltet alle zusammen. */
export const FUEL_SWITCHES: readonly { key: FuelSwitch; label: string }[] = [
  { key: 'fuelReminders', label: 'Erinnerungen an' },
  { key: 'drinkReminders', label: 'Trinken' },
  { key: 'electrolyteReminders', label: 'Elektrolyte' },
  { key: 'snackReminders', label: 'Snack' },
];

export const GRAPHICS_SWITCHES: readonly { key: SwitchSetting; label: string }[] = [
  { key: 'showFps', label: 'Bildrate anzeigen' },
  { key: 'autoResolution', label: 'Auflösung senken, wenn es ruckelt' },
  { key: 'limitFps', label: 'Gleichmäßige 30 Bilder pro Sekunde' },
];

const KEY = 'sleipnir-einstellungen';

/** Fehlende, kaputte oder unsinnige Werte fallen einzeln auf die Vorgabe zurück. */
export function parseSettings(text: string | null): Settings {
  const settings: Settings = { ...DEFAULT_SETTINGS };
  let stored: Record<string, unknown>;
  try {
    stored = (JSON.parse(text ?? '{}') ?? {}) as Record<string, unknown>;
  } catch {
    return settings;
  }
  for (const { key, min, max, optional } of SETTING_FIELDS) {
    const value = stored[key];
    if (typeof value === 'number' && ((value >= min && value <= max) || (optional && value === 0))) settings[key] = value;
  }
  for (const { key } of VOLUME_FIELDS) {
    const value = stored[key];
    if (typeof value === 'number' && value >= 0 && value <= 100) settings[key] = value;
  }
  if (typeof stored['sound'] === 'boolean') settings.sound = stored['sound'];
  const { quality, course } = stored;
  settings.ghost = GHOST_OPTIONS.find(({ value }) => value === stored['ghost'])?.value ?? settings.ghost;
  if (typeof course === 'string' && course !== '') settings.course = course;
  if (typeof stored['workout'] === 'string') settings.workout = stored['workout'];
  if (stored['workoutMode'] === 'sim') settings.workoutMode = 'sim';
  const { pacers, pacerWatts } = stored;
  if (typeof pacers === 'number' && Number.isInteger(pacers) && pacers >= 0 && pacers <= MAX_PACERS) settings.pacers = pacers;
  if (Array.isArray(pacerWatts)) settings.pacerWatts = settings.pacerWatts.map((none, index) => (typeof pacerWatts[index] === 'number' && pacerWatts[index] > 0 ? clampPacerWatts(pacerWatts[index]) : none));
  if (typeof stored['draft'] === 'boolean') settings.draft = stored['draft'];
  if (typeof stored['sectors'] === 'boolean') settings.sectors = stored['sectors'];
  if (quality === 'niedrig' || quality === 'mittel' || quality === 'hoch') settings.quality = quality;
  for (const { key } of [...GRAPHICS_SWITCHES, ...FUEL_SWITCHES]) {
    const value = stored[key];
    if (typeof value === 'boolean') settings[key] = value;
  }
  return settings;
}

export function loadSettings(): Settings {
  try {
    return parseSettings(localStorage.getItem(KEY));
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

/** false = der Browser hat das Speichern verweigert. */
export function saveSettings(settings: Settings): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

/** Nimmt Komma und Punkt an. null = keine Zahl. */
export function parseNumber(text: string): number | null {
  const normalized = text.trim().replace(',', '.');
  return /^\d*\.?\d+$/.test(normalized) ? Number(normalized) : null;
}

/** Bluetooth-Kennungen. Intern immer als 128-Bit-String in Kleinbuchstaben. */

const BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb';

export function uuid(value: number | string): string {
  if (typeof value === 'number') return value.toString(16).padStart(8, '0') + BASE_SUFFIX;
  const text = value.toLowerCase().replace(/^0x/, '');
  return /^[0-9a-f]{1,8}$/.test(text) ? text.padStart(8, '0') + BASE_SUFFIX : text;
}

/** "0x1816" für Standard-UUIDs, sonst die volle Kennung. */
export function shortUuid(value: string): string {
  const full = uuid(value);
  return full.startsWith('0000') && full.endsWith(BASE_SUFFIX)
    ? `0x${full.slice(4, 8).toUpperCase()}`
    : full;
}

export const SERVICE = {
  deviceInformation: uuid(0x180a),
  heartRate: uuid(0x180d),
  battery: uuid(0x180f),
  cyclingSpeedCadence: uuid(0x1816),
  cyclingPower: uuid(0x1818),
  fitnessMachine: uuid(0x1826),
} as const;

export const CHARACTERISTIC = {
  batteryLevel: uuid(0x2a19),
  modelNumber: uuid(0x2a24),
  firmwareRevision: uuid(0x2a26),
  hardwareRevision: uuid(0x2a27),
  softwareRevision: uuid(0x2a28),
  manufacturerName: uuid(0x2a29),
  heartRateMeasurement: uuid(0x2a37),
  bodySensorLocation: uuid(0x2a38),
  cscMeasurement: uuid(0x2a5b),
  cscFeature: uuid(0x2a5c),
  sensorLocation: uuid(0x2a5d),
  cyclingPowerMeasurement: uuid(0x2a63),
  cyclingPowerFeature: uuid(0x2a65),
  fitnessMachineFeature: uuid(0x2acc),
  indoorBikeData: uuid(0x2ad2),
  supportedPowerRange: uuid(0x2ad8),
  fitnessMachineStatus: uuid(0x2ada),
  fitnessMachineControlPoint: uuid(0x2ad9),
} as const;

/**
 * Web Bluetooth gibt nur Dienste frei, die bei requestDevice genannt wurden.
 * Deshalb stehen hier alle. Herstellereigene Dienste sieht die Diagnose nur, wenn sie hier dazukommen.
 */
export const ALL_SERVICES: readonly string[] = Object.values(SERVICE);

/** Bekannte Characteristics je Dienst, Rückfallebene falls das Auflisten nicht klappt. */
export const KNOWN_CHARACTERISTICS: Readonly<Record<string, readonly string[]>> = {
  [SERVICE.deviceInformation]: [
    CHARACTERISTIC.manufacturerName,
    CHARACTERISTIC.modelNumber,
    CHARACTERISTIC.firmwareRevision,
    CHARACTERISTIC.hardwareRevision,
    CHARACTERISTIC.softwareRevision,
  ],
  [SERVICE.heartRate]: [CHARACTERISTIC.heartRateMeasurement, CHARACTERISTIC.bodySensorLocation],
  [SERVICE.battery]: [CHARACTERISTIC.batteryLevel],
  [SERVICE.cyclingSpeedCadence]: [
    CHARACTERISTIC.cscMeasurement,
    CHARACTERISTIC.cscFeature,
    CHARACTERISTIC.sensorLocation,
  ],
  [SERVICE.cyclingPower]: [
    CHARACTERISTIC.cyclingPowerMeasurement,
    CHARACTERISTIC.cyclingPowerFeature,
    CHARACTERISTIC.sensorLocation,
  ],
  [SERVICE.fitnessMachine]: [
    CHARACTERISTIC.fitnessMachineFeature,
    CHARACTERISTIC.indoorBikeData,
    CHARACTERISTIC.fitnessMachineControlPoint,
    CHARACTERISTIC.fitnessMachineStatus,
    CHARACTERISTIC.supportedPowerRange,
  ],
};

const NAMES: Readonly<Record<string, string>> = {
  [SERVICE.deviceInformation]: 'Geräteinformationen',
  [SERVICE.heartRate]: 'Herzfrequenz',
  [SERVICE.battery]: 'Batterie',
  [SERVICE.cyclingSpeedCadence]: 'Geschwindigkeit und Trittfrequenz',
  [SERVICE.cyclingPower]: 'Leistung',
  [SERVICE.fitnessMachine]: 'Fitnessgerät (FTMS)',
  [CHARACTERISTIC.batteryLevel]: 'Batteriestand',
  [CHARACTERISTIC.modelNumber]: 'Modell',
  [CHARACTERISTIC.firmwareRevision]: 'Firmware',
  [CHARACTERISTIC.hardwareRevision]: 'Hardware',
  [CHARACTERISTIC.softwareRevision]: 'Software',
  [CHARACTERISTIC.manufacturerName]: 'Hersteller',
  [CHARACTERISTIC.heartRateMeasurement]: 'Herzfrequenz-Messwert',
  [CHARACTERISTIC.bodySensorLocation]: 'Position am Körper',
  [CHARACTERISTIC.cscMeasurement]: 'CSC-Messwert',
  [CHARACTERISTIC.cscFeature]: 'CSC-Funktionen',
  [CHARACTERISTIC.sensorLocation]: 'Sensorposition',
  [CHARACTERISTIC.cyclingPowerMeasurement]: 'Leistungs-Messwert',
  [CHARACTERISTIC.cyclingPowerFeature]: 'Leistungs-Funktionen',
  [CHARACTERISTIC.fitnessMachineFeature]: 'FTMS-Funktionen',
  [CHARACTERISTIC.indoorBikeData]: 'Indoor-Bike-Daten',
  [CHARACTERISTIC.fitnessMachineControlPoint]: 'FTMS-Steuerung',
  [CHARACTERISTIC.fitnessMachineStatus]: 'FTMS-Status',
  [CHARACTERISTIC.supportedPowerRange]: 'Leistungsbereich',
};

export function nameOf(value: string): string {
  return NAMES[uuid(value)] ?? 'Unbekannt';
}

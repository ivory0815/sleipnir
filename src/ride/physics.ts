const GRAVITY = 9.81;

/**
 * Beim Beschleunigen müssen die Laufräder auch in Drehung kommen. Trägheit / Radius², beide zusammen, kg.
 * Geschätzt für Gravelräder: je rund 1,2 kg Felge, Reifen und Schlauch, fast ganz außen.
 */
const WHEEL_INERTIA_KG = 2.2;
/** So weich setzt der Antrieb ein und aus, s. Die Energie bleibt gleich, sie kommt nur etwas später an. */
const DRIVE_S = 0.8;
/** Darunter ist der ausklingende Antrieb vorbei, W. */
const DRIVE_END = 1;

/** Anteil des CdA, der geduckt übrig bleibt: flacher Rücken, tiefer Kopf, Unterarme waagerecht. Geschätzt. */
const TUCK_CDA = 0.8;
/** Beim Rollen duckt er sich allmählich zwischen 30 und 50 km/h, m/s. */
const TUCK_SPEED = { from: 30 / 3.6, full: 50 / 3.6 };
/** Zeit für den Wechsel der Haltung, s. */
const TUCK_S = 1.2;

/** Schneller lässt es niemand gern laufen: Ab hier (70 km/h) bremst er weich, m/s. */
const BRAKE_FROM = 70 / 3.6;
/** Verzögerung je (m/s)² über BRAKE_FROM, 1/m. */
const BRAKE = 0.05;

export interface PhysicsParameters {
  /** Fahrer und Rad zusammen, kg. */
  totalMassKg: number;
  crr: number;
  cdA: number;
  airDensity: number;
  /** Anteil der Tretleistung, der am Hinterrad ankommt. */
  efficiency: number;
}

/**
 * Kraft gegen die Fahrtrichtung in N. Bergab kann sie negativ sein, dann schiebt es. tuck: 0 = aufrecht, 1 = geduckt.
 * shelter = Anteil des Luftwiderstands, den der Windschatten spart.
 */
export function resistance(speed: number, grade: number, parameters: PhysicsParameters, tuck = 0, shelter = 0): number {
  const { totalMassKg, crr, cdA, airDensity } = parameters;
  const cos = 1 / Math.hypot(1, grade);
  const weight = totalMassKg * GRAVITY;
  const area = cdA * (1 - (1 - TUCK_CDA) * tuck) * (1 - shelter);
  const brake = totalMassKg * BRAKE * Math.max(0, speed - BRAKE_FROM) ** 2;
  return weight * grade * cos + weight * crr * cos + 0.5 * airDensity * area * speed * speed + brake;
}

/**
 * Ein Zeitschritt: neue Geschwindigkeit in m/s.
 *
 * Antrieb = Leistung / Geschwindigkeit wird bei Stillstand unendlich. Deshalb steht im
 * Antrieb die neue Geschwindigkeit; das ergibt eine quadratische Gleichung, deren positive
 * Lösung nie unter 0 fällt. Rückwärts rollen gibt es nicht: Am Berg bleibt das Rad stehen.
 */
export function stepSpeed(
  speed: number,
  watts: number,
  grade: number,
  seconds: number,
  parameters: PhysicsParameters,
  tuck = 0,
  shelter = 0,
): number {
  const perMass = seconds / (parameters.totalMassKg + WHEEL_INERTIA_KG);
  const coasting = speed - perMass * resistance(speed, grade, parameters, tuck, shelter);
  const drive = perMass * Math.max(0, watts) * parameters.efficiency;
  if (drive === 0) return Math.max(0, coasting);
  return (coasting + Math.sqrt(coasting * coasting + 4 * drive)) / 2;
}

/**
 * Leistung, die das Rad antreibt: folgt den Watt weich. So gibt es beim Anfahren keinen Satz, und kurze Lücken
 * in den Sensordaten rucken nicht. Nur für das Tempo: Anzeige, Arbeit und Aufzeichnung nehmen die Watt selbst.
 */
export function followDrive(drive: number, watts: number, seconds: number): number {
  const next = watts + (drive - watts) * Math.exp(-seconds / DRIVE_S);
  return watts <= 0 && next < DRIVE_END ? 0 : next;
}

/** Wie tief er sich bei diesem Tempo duckt, wenn er rollt, 0 bis 1. */
export function tuckAt(speed: number): number {
  const t = Math.min(1, Math.max(0, (speed - TUCK_SPEED.from) / (TUCK_SPEED.full - TUCK_SPEED.from)));
  return t * t * (3 - 2 * t);
}

/** Haltung nach einem Zeitschritt. Wer tritt, richtet sich auf. */
export function followTuck(tuck: number, coasting: boolean, speed: number, seconds: number): number {
  const goal = coasting ? tuckAt(speed) : 0;
  return goal + (tuck - goal) * Math.exp(-seconds / TUCK_S);
}

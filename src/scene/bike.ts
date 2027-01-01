import { Vector3 } from 'three';

/*
 * Das Rad. Maße in Metern für 180 cm Körpergröße, Fahrtrichtung +z, links +x, die Räder stehen auf y = 0.
 * Gravelbike in Größe M: 1,03 m Radstand, 71,5° Lenkwinkel, 40-mm-Reifen, ein Kettenblatt vorn.
 * Rahmen und Kurbel sind geladen (scripts/build-bike.py), Speichen, Bremsscheiben und Kette zeichnet moving.ts.
 */
export const WHEEL_RADIUS = 0.345;
export const CRANK = 0.17;
/** Zähne des Kettenblatts; die Kette läuft je Umdrehung um so viele Glieder weiter. */
export const TEETH = 40;

const v = (x: number, y: number, z: number): Vector3 => new Vector3(x, y, z);
export const REAR_HUB = v(0, WHEEL_RADIUS, -0.5);
export const FRONT_HUB = v(0, WHEEL_RADIUS, 0.53);
export const BOTTOM_BRACKET = v(0, 0.275, -0.08);

/** Kettenlinie rechts, Kettenblatt, gefahrenes Ritzel und Leitrollen des Schaltwerks. */
const CHAIN_X = -0.049;
const RING_RADIUS = (TEETH * 0.0127) / (2 * Math.PI);
const COG_RADIUS = (19 * 0.0127) / (2 * Math.PI);
const GUIDE = v(CHAIN_X, 0.262, -0.49);
const TENSION = v(CHAIN_X, 0.186, -0.452);
const PULLEY = 0.0185;

/** Geschlossene Linie der Kette: Kettenblatt oben, Ritzel hinten herum, vorn an der Leitrolle vorbei, um die Spannrolle, zurück. */
export function chainLine(): Vector3[] {
  const wheels = [
    { center: BOTTOM_BRACKET, radius: RING_RADIUS, steps: 14 },
    { center: REAR_HUB, radius: COG_RADIUS, steps: 9 },
    { center: GUIDE, radius: -PULLEY, steps: 5 },
    { center: TENSION, radius: PULLEY, steps: 7 },
  ];
  /** Winkel der Senkrechten auf das gerade Stück von einem Rad zum nächsten; 0 = oben, wachsend nach vorn. */
  const leaving = wheels.map(({ center, radius }, index) => {
    const next = wheels[(index + 1) % wheels.length]!;
    const [y, z] = [next.center.y - center.y, next.center.z - center.z];
    const length = Math.hypot(y, z);
    const cos = (radius - next.radius) / length;
    const sin = Math.sqrt(1 - cos * cos);
    return Math.atan2((z * cos + y * sin) / length, (y * cos - z * sin) / length);
  });
  return wheels.flatMap(({ center, radius, steps }, index) => {
    const from = leaving[(index + wheels.length - 1) % wheels.length]!;
    // Normale Räder werden nach hinten herum umlaufen, die Leitrolle andersherum.
    const turn = Math.PI * 2;
    const sweepAngle = radius > 0 ? -((((from - leaving[index]!) % turn) + turn) % turn) : (((leaving[index]! - from) % turn) + turn) % turn;
    return Array.from({ length: steps + 1 }, (_, step) => {
      const angle = from + (sweepAngle * step) / steps;
      return v(CHAIN_X, center.y + Math.cos(angle) * radius, center.z + Math.sin(angle) * radius);
    });
  });
}

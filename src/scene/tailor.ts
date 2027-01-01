import { MAN, type Rest } from './figure';

/* Gelenke des Fahrers. Er ist schmaler gebaut als die Figur, aus der scripts/build-rider.py ihn formt. */

/** So viel rückt der Arm samt Schultergelenk nach innen, m. */
const NARROW = 0.026;

const moved = ([x, y, z]: Rest['hip']): Rest['hip'] => [x - NARROW, y, z];

/** Gelenke des umgeformten Körpers. */
export const RIDER: Rest = {
  ...MAN, shoulder: moved(MAN.shoulder), elbow: moved(MAN.elbow), wrist: moved(MAN.wrist), knuckle: moved(MAN.knuckle), finger: moved(MAN.finger),
};

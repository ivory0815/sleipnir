/** Richtung zur Sonne: so hoch, dass Schatten kurz bleiben. */
const [EAST, UP, SOUTH] = [0.6475, 0.74, -0.2075] as const;
const LONG = Math.hypot(EAST, UP, SOUTH);
export const SONNE = [EAST / LONG, UP / LONG, SOUTH / LONG] as const;
/** Schatten wandern so viele Meter je Meter Höhe. */
export const WURF: readonly [x: number, z: number] = [-EAST / UP, -SOUTH / UP];
/** Farbe im Schatten, auch in den Boden gemalt (malen.ts). */
export const SHADE = [0.62, 0.68, 0.9] as const;

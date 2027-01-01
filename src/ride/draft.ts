/*
 * Windschatten hinter einem anderen Fahrer, als Anteil des Luftwiderstands. Geschätzt: Direkt am Hinterrad messen
 * Windkanäle rund 27 % für aufrechte Fahrer (Blocken u. a. 2013). Wie es mit dem Abstand weniger wird, ist angenommen.
 */

/** Ein Rad ist so lang, m. Abstände gelten von Rad zu gleicher Stelle am anderen Rad. */
export const BIKE_LENGTH = 1.7;
/** Ersparnis, die sich direkt am Hinterrad ergäbe. */
const MOST = 0.36;
/** Nach so vielen Metern Lücke ist davon noch ein gutes Drittel übrig. */
const FADE = 6;
/** Ab hier läuft der Rest aus, m. */
const [LAST, GONE] = [14, 20] as const;
/**
 * Wer so nah auffährt, schert nach links aus und steht im Wind, m. Damit hält ein Fahrer mit etwas weniger Watt von
 * selbst das Hinterrad: Zu nah bremst ihn der Wind, etwas weiter hinten zieht ihn der Windschatten.
 */
const [BESIDE, BEHIND] = [1.8, 4] as const;
/** Darunter zieht der Vordermann keinen Luftstrom mit, m/s. */
const [SLOW, MOVING] = [2, 5] as const;
/** Darunter ist nichts zu spüren und nichts anzuzeigen. */
export const NOTICEABLE = 0.03;

export function smooth(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

/** Ersparnis beim Luftwiderstand, 0 bis etwa 0,25. ahead = so weit ist der andere voraus, m; speed = sein Tempo, m/s. */
export function shelterBehind(ahead: number, speed: number): number {
  if (ahead <= BESIDE || ahead >= GONE) return 0;
  return MOST * Math.exp(-(ahead - BIKE_LENGTH) / FADE) * smooth(BESIDE, BEHIND, ahead) * (1 - smooth(LAST, GONE, ahead)) * smooth(SLOW, MOVING, speed);
}

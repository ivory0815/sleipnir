export type Quality = 'niedrig' | 'mittel' | 'hoch';

/** Was die Stufen unterscheidet, steht in comic/welt.ts (Auflösung, Bodenbilder, Schatten) und comic/bauer.ts (Bäume, Gras, Beiwerk). */
export const QUALITY_OPTIONS: readonly { value: Quality; label: string }[] = [
  { value: 'niedrig', label: 'Niedrig' },
  { value: 'mittel', label: 'Mittel' },
  { value: 'hoch', label: 'Hoch' },
];

/** Sicherung: Kein Test darf ins Netz, vor allem nicht an öffentliche Kartendienste. */
globalThis.fetch = async (input) => {
  throw new Error(`Test wollte ins Netz: ${String(input)}`);
};

import type { RideInput, RideSession } from '../src/ride/session';

/** Eine Rolle, die genau die Zielleistung der Fahrt misst, solange getreten wird. */
export function fed(session: RideSession, input: Omit<RideInput, 'power'>): RideInput {
  return { ...input, power: input.cadence !== null && input.cadence > 0 ? session.targetWatts : input.connected ? 0 : null };
}

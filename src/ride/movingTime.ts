/**
 * Bewegte Zeit einer Aufzeichnung: Standpausen und Aufzeichnungslücken zählen nur so lange, wie die
 * Strecke darin bei üblichem Tempo gedauert hätte.
 */

/** Stillstand: länger als STILL_S im Umkreis von STILL_M. Kurze Halte an der Ampel bleiben also drin. */
const STILL_M = 10;
const STILL_S = 20;
/** Lücke: mindestens so lange kein Punkt und deutlich länger als sonst zwischen zwei Punkten. */
const GAP_S = 30;
const GAP_FACTOR = 5;
/** Anteil der Punkte, die eine brauchbare Zeit haben müssen. */
const MIN_TIMED = 0.9;
/** Übliches Tempo außerhalb davon ist keine Radtour, sondern eine erfundene oder kaputte Zeit, m/s. */
const [SLOWEST, FASTEST] = [0.8, 25];

export interface MovingTime {
  /** Bewegte Zeit je Punkt seit dem ersten, s. Nie fallend. */
  clock: Float64Array;
  /** Mittleres Tempo in Bewegung, m/s. */
  speed: number;
}

/** times in s, undefined = Punkt ohne Zeit. distance liefert Meter zwischen zwei Punkten (Nummern). null = keine brauchbaren Zeiten. */
export function movingTime(times: readonly (number | undefined)[], distance: (from: number, to: number) => number): MovingTime | null {
  const count = times.length;
  if (count < 2) return null;
  const steps = Float64Array.from({ length: count }, (_, index) => (index > 0 ? distance(index - 1, index) : 0));
  const stamps = fill(times, steps);
  if (!stamps || !(stamps[count - 1]! > stamps[0]!)) return null;

  const waits = Float64Array.from({ length: count }, (_, index) => (index > 0 ? stamps[index]! - stamps[index - 1]! : 0));
  const usual = waits.slice(1).sort()[(count - 1) >> 1]!;
  const longest = Math.max(GAP_S, usual * GAP_FACTOR);
  /** Meter, die in einem angehaltenen Abschnitt trotzdem zurückgelegt wurden; -1 = normale Fahrt. */
  const held = new Float64Array(count).fill(-1);
  for (let index = 1; index < count; index++) if (waits[index]! > longest) held[index] = steps[index]!;
  for (let from = 0; from < count - 1; ) {
    let to = from;
    while (to + 1 < count && distance(from, to + 1) < STILL_M) to++;
    if (stamps[to]! - stamps[from]! <= STILL_S) {
      from++;
      continue;
    }
    // Das Zittern der Position im Stand ist kein Weg: Es zählt nur, wie weit man am Ende weg ist.
    for (let index = from + 1; index <= to; index++) held[index] = distance(from, to) / (to - from);
    from = to;
  }

  let [meters, seconds] = [0, 0];
  for (let index = 1; index < count; index++) {
    if (held[index]! >= 0) continue;
    meters += steps[index]!;
    seconds += waits[index]!;
  }
  const speed = seconds > 0 ? meters / seconds : 0;
  if (!(speed >= SLOWEST && speed <= FASTEST)) return null;
  const clock = new Float64Array(count);
  for (let index = 1; index < count; index++) {
    clock[index] = clock[index - 1]! + (held[index]! < 0 ? waits[index]! : Math.min(waits[index]!, held[index]! / speed));
  }
  return { clock, speed };
}

/** Ergänzt fehlende und rückwärts laufende Zeiten nach der Entfernung. null = zu viele davon. */
function fill(times: readonly (number | undefined)[], steps: Float64Array): Float64Array | null {
  const stamps = new Float64Array(times.length);
  const known: number[] = [];
  for (const [index, time] of times.entries()) {
    if (time === undefined || time < (known.length > 0 ? stamps[known.at(-1)!]! : -Infinity)) continue;
    stamps[index] = time;
    known.push(index);
  }
  if (known.length < 2 || known.length < times.length * MIN_TIMED) return null;
  stamps.fill(stamps[known[0]!]!, 0, known[0]!);
  stamps.fill(stamps[known.at(-1)!]!, known.at(-1)! + 1);
  for (let next = 1; next < known.length; next++) {
    const [from, to] = [known[next - 1]!, known[next]!];
    if (to === from + 1) continue;
    let total = 0;
    for (let index = from + 1; index <= to; index++) total += steps[index]!;
    let done = 0;
    for (let index = from + 1; index < to; index++) {
      done += steps[index]!;
      stamps[index] = stamps[from]! + (stamps[to]! - stamps[from]!) * (total > 0 ? done / total : (index - from) / (to - from));
    }
  }
  return stamps;
}

/** Fester Zufall: gleiche Saat, gleiche Welt. */
export function createRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return state / 4_294_967_296;
  };
}

function hash(x: number, y: number): number {
  let value = Math.imul(x, 374_761_393) + Math.imul(y, 668_265_263);
  value = Math.imul(value ^ (value >>> 13), 1_274_126_177);
  return ((value ^ (value >>> 16)) >>> 0) / 4_294_967_296;
}

/** Weiches Rauschen 0..1 mit Zellen der Größe 1. period > 0: wiederholt sich nach so vielen Zellen. */
export function noise(x: number, y: number, period = 0): number {
  const column = Math.floor(x);
  const row = Math.floor(y);
  const u = x - column;
  const v = y - row;
  const wrap = (cell: number): number => (period > 0 ? ((cell % period) + period) % period : cell);
  const [x0, x1, y0, y1] = [wrap(column), wrap(column + 1), wrap(row), wrap(row + 1)];
  const su = u * u * (3 - 2 * u);
  const sv = v * v * (3 - 2 * v);
  const top = hash(x0, y0) + (hash(x1, y0) - hash(x0, y0)) * su;
  const bottom = hash(x0, y1) + (hash(x1, y1) - hash(x0, y1)) * su;
  return top + (bottom - top) * sv;
}

/** 0 unterhalb von from, 1 oberhalb von to, dazwischen weich. */
export function smoothstep(from: number, to: number, value: number): number {
  const t = Math.min(1, Math.max(0, (value - from) / (to - from)));
  return t * t * (3 - 2 * t);
}

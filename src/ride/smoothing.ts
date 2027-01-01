/** Filter für gleichmäßig abgetastete Werte. Außerhalb gilt der Randwert. */

/** Glockenkurve, sigma in Abtastschritten. */
export function gauss(values: ArrayLike<number>, sigma: number): Float64Array {
  const reach = Math.ceil(sigma * 3);
  const kernel = Array.from({ length: reach * 2 + 1 }, (_, index) => Math.exp(-0.5 * ((index - reach) / sigma) ** 2));
  const total = kernel.reduce((sum, weight) => sum + weight, 0);
  const last = values.length - 1;
  return Float64Array.from({ length: values.length }, (_, at) => {
    let sum = 0;
    for (let offset = -reach; offset <= reach; offset++) sum += values[Math.min(last, Math.max(0, at + offset))]! * kernel[offset + reach]!;
    return sum / total;
  });
}

/** Mittlerer Wert der Nachbarn: Einzelne Ausreißer verschwinden ganz. */
export function median(values: ArrayLike<number>, reach: number): Float64Array {
  const last = values.length - 1;
  return Float64Array.from({ length: values.length }, (_, at) => {
    const near: number[] = [];
    for (let offset = -reach; offset <= reach; offset++) near.push(values[Math.min(last, Math.max(0, at + offset))]!);
    return near.sort((a, b) => a - b)[reach]!;
  });
}

/** Folgt erst, wenn sich der Wert um mehr als slack entfernt: Auf und Ab im Rauschen zählt nicht als Anstieg. */
export function settle(values: ArrayLike<number>, slack: number): Float64Array {
  let held = values[0] ?? 0;
  return Float64Array.from({ length: values.length }, (_, at) => {
    held = Math.min(values[at]! + slack, Math.max(values[at]! - slack, held));
    return held;
  });
}

/**
 * Begrenzt die Änderung je Schritt auf limit, ohne den Verlauf zu verschieben: Mitte zwischen der
 * kleinsten Hülle darüber und der größten darunter. Beide halten die Grenze ein, die Mitte also auch.
 */
export function limitSlope(values: ArrayLike<number>, limit: number): Float64Array {
  const low = Float64Array.from(values);
  const high = Float64Array.from(values);
  for (let at = 1; at < low.length; at++) {
    low[at] = Math.min(low[at]!, low[at - 1]! + limit);
    high[at] = Math.max(high[at]!, high[at - 1]! - limit);
  }
  for (let at = low.length - 2; at >= 0; at--) {
    low[at] = Math.min(low[at]!, low[at + 1]! + limit);
    high[at] = Math.max(high[at]!, high[at + 1]! - limit);
  }
  return low.map((value, at) => (value + high[at]!) / 2);
}

/**
 * Wendet Filter auf eine Runde an, als liefe sie endlos. values enthält Start und Ziel, das Ziel liegt
 * um den Zuwachs einer Runde höher (bei Richtungen: volle Umdrehungen).
 */
export function around(values: ArrayLike<number>, pad: number, filter: (values: Float64Array) => Float64Array): Float64Array {
  const count = values.length - 1;
  const gain = values[count]! - values[0]!;
  const wide = Float64Array.from({ length: count + 1 + pad * 2 }, (_, index) => {
    const at = index - pad;
    const lap = Math.floor(at / count);
    return values[at - lap * count]! + lap * gain;
  });
  const result = filter(wide).slice(pad, pad + count + 1);
  result[count] = result[0]! + gain;
  return result;
}

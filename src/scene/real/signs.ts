/** Verkehrsschilder und Haltestellen, selbst gemalt. Vier Bilder teilen sich eine Ebene der Fassadentextur (facades.ts). */
type Shape = 'kreis' | 'spitz' | 'keil' | 'raute' | 'eckig' | 'breit';
type Draw = (pen: Pen) => void;

const [RED, BLUE, YELLOW, WHITE, BLACK, GREEN] = ['#b5202a', '#1f56a3', '#f0b81c', '#f3f2ee', '#1c1d1e', '#1d7a4a'];

/** Malt in einer Zelle von -1 bis 1, y nach oben. */
class Pen {
  constructor(private readonly ink: CanvasRenderingContext2D, private readonly x: number, private readonly y: number, private readonly half: number) {}

  fill(color: string): this {
    return this.box(-1.05, -1.05, 2.1, 2.1, color);
  }

  box(x: number, y: number, w: number, h: number, color: string): this {
    const { ink, half } = this;
    ink.fillStyle = color;
    ink.fillRect(this.x + x * half, this.y - (y + h) * half, w * half, h * half);
    return this;
  }

  disc(x: number, y: number, radius: number, color: string): this {
    const { ink, half } = this;
    ink.fillStyle = color;
    ink.beginPath();
    ink.arc(this.x + x * half, this.y - y * half, radius * half, 0, 7);
    ink.fill();
    return this;
  }

  shape(points: readonly (readonly [number, number])[], color: string): this {
    const { ink, half } = this;
    ink.fillStyle = color;
    ink.beginPath();
    for (const [x, y] of points) ink.lineTo(this.x + x * half, this.y - y * half);
    ink.fill();
    return this;
  }

  line(points: readonly (readonly [number, number])[], width: number, color: string): this {
    const { ink, half } = this;
    ink.strokeStyle = color;
    ink.lineWidth = width * half;
    ink.lineCap = ink.lineJoin = 'round';
    ink.beginPath();
    for (const [x, y] of points) ink.lineTo(this.x + x * half, this.y - y * half);
    ink.stroke();
    return this;
  }

  text(text: string, size: number, color: string, y = 0): this {
    const { ink, half } = this;
    ink.fillStyle = color;
    ink.font = `bold ${size * half}px sans-serif`;
    ink.textAlign = 'center';
    ink.textBaseline = 'middle';
    ink.fillText(text, this.x, this.y - y * half);
    return this;
  }

  bike(y: number, size: number, color = WHITE): this {
    const at = (u: number, v: number): readonly [number, number] => [u * size, y + v * size];
    for (const side of [-0.55, 0.55]) this.disc(...at(side, -0.25), 0.36 * size, color).disc(...at(side, -0.25), 0.25 * size, BLUE);
    return this
      .line([at(-0.55, -0.25), at(-0.2, 0.3), at(0.35, 0.3), at(0.05, -0.25), at(-0.55, -0.25)], 0.09 * size, color)
      .line([at(0.55, -0.25), at(0.32, 0.5), at(0.55, 0.52)], 0.09 * size, color)
      .line([at(0.05, -0.25), at(-0.25, 0.45), at(-0.4, 0.45)], 0.09 * size, color);
  }

  walker(x: number, y: number, size: number, color = WHITE): this {
    const at = (u: number, v: number): readonly [number, number] => [x + u * size, y + v * size];
    return this.disc(...at(0, 0.72), 0.17 * size, color)
      .line([at(0, 0.42), at(0, -0.1)], 0.26 * size, color)
      .line([at(0, -0.1), at(-0.28, -0.8)], 0.15 * size, color)
      .line([at(0, -0.1), at(0.28, -0.8)], 0.15 * size, color)
      .line([at(0, 0.4), at(0.36, 0)], 0.11 * size, color)
      .line([at(0, 0.4), at(-0.34, 0.02)], 0.11 * size, color);
  }
}

const ringed = (inner: Draw): Draw => (pen) => { pen.fill(RED).disc(0, 0, 0.76, WHITE); inner(pen); };

/** Name (furniture.ts), dann Umriss, Breite und Höhe in m, Bild. */
const SIGNS: readonly (readonly [name: string, shape: Shape, wide: number, high: number, draw: Draw])[] = [
  ...[20, 30, 40, 50, 60, 70, 80, 100].map((speed) => [`tempo${speed}`, 'kreis', 0.62, 0.62, ringed((pen) => pen.text(String(speed), speed > 99 ? 0.75 : 0.98, BLACK, -0.04))] as const),
  ['stop', 'kreis', 0.9, 0.9, (pen) => pen.fill(WHITE).disc(0, 0, 0.92, RED).text('STOP', 0.62, WHITE, -0.03)],
  ['achtung', 'keil', 0.9, 0.8, (pen) => pen.fill(RED).shape([[-0.62, 0.68], [0.62, 0.68], [0, -0.5]], WHITE)],
  ['vorfahrt', 'raute', 0.8, 0.8, (pen) => pen.fill(WHITE).shape([[-0.72, 0], [0, 0.72], [0.72, 0], [0, -0.72]], YELLOW)],
  ['warnung', 'spitz', 0.9, 0.8, (pen) => pen.fill(RED).shape([[-0.62, -0.68], [0.62, -0.68], [0, 0.5]], WHITE).box(-0.08, -0.28, 0.16, 0.5, BLACK).disc(0, -0.47, 0.09, BLACK)],
  ['einfahrt', 'kreis', 0.62, 0.62, (pen) => pen.fill(RED).box(-0.72, -0.17, 1.44, 0.34, WHITE)],
  ['zone30', 'eckig', 0.7, 0.7, (pen) => pen.fill(WHITE).disc(0, 0.2, 0.7, RED).disc(0, 0.2, 0.54, WHITE).text('30', 0.7, BLACK, 0.17).text('ZONE', 0.34, BLACK, -0.76)],
  ['spiel', 'breit', 0.95, 0.65, (pen) => pen.fill(BLUE).walker(-0.45, 0, 0.75).walker(0.1, -0.25, 0.5).shape([[0.45, -0.6], [0.45, 0.2], [0.68, 0.55], [0.9, 0.2], [0.9, -0.6]], WHITE)],
  ['verbot', 'kreis', 0.62, 0.62, ringed(() => {})],
  ['halteverbot', 'kreis', 0.62, 0.62, (pen) => pen.fill(RED).disc(0, 0, 0.76, BLUE).line([[-0.52, 0.52], [0.52, -0.52]], 0.2, RED).line([[-0.52, -0.52], [0.52, 0.52]], 0.2, RED)],
  ['rad', 'kreis', 0.62, 0.62, (pen) => pen.fill(BLUE).bike(0, 0.68)],
  ['fuss', 'kreis', 0.62, 0.62, (pen) => pen.fill(BLUE).walker(0, 0, 0.75)],
  ['radfuss', 'kreis', 0.62, 0.62, (pen) => pen.fill(BLUE).walker(0, 0.42, 0.42).box(-0.9, -0.03, 1.8, 0.06, WHITE).bike(-0.45, 0.5)],
  ['parken', 'eckig', 0.62, 0.62, (pen) => pen.fill(BLUE).text('P', 1.5, WHITE, -0.06)],
  ['zebra', 'eckig', 0.62, 0.62, (pen) => pen.fill(BLUE).shape([[-0.8, -0.6], [0.8, -0.6], [0, 0.73]], WHITE).walker(0, -0.08, 0.42, BLACK)],
  ['ort', 'breit', 1.1, 0.72, (pen) => pen.fill(BLACK).box(-0.95, -0.93, 1.9, 1.86, YELLOW).box(-0.6, 0.05, 1.2, 0.3, BLACK).box(-0.4, -0.45, 0.8, 0.16, BLACK)],
  ['halt', 'kreis', 0.55, 0.55, (pen) => pen.fill(GREEN).disc(0, 0, 0.82, YELLOW).text('H', 1.15, GREEN, -0.05)],
  ['pfeil', 'kreis', 0.62, 0.62, (pen) => pen.fill(BLUE).box(-0.11, -0.62, 0.22, 0.85, WHITE).shape([[-0.42, 0.15], [0.42, 0.15], [0, 0.68]], WHITE)],
  ['einbahn', 'breit', 0.85, 0.4, (pen) => pen.fill(BLUE).box(-0.75, -0.3, 1, 0.6, WHITE).shape([[0.2, -0.65], [0.2, 0.65], [0.85, 0]], WHITE)],
];
export const SIGN_LAYERS = Math.ceil(SIGNS.length / 4);

/** Malt eine Ebene der Textur. */
export function drawSigns(ink: CanvasRenderingContext2D, size: number, layer: number): void {
  const half = size / 2;
  for (const [at, [, , , , draw]] of SIGNS.slice(layer * 4, layer * 4 + 4).entries()) {
    const [x, y] = [(at % 2) * half, Math.floor(at / 2) * half];
    ink.save();
    ink.beginPath();
    ink.rect(x, y, half, half);
    ink.clip();
    draw(new Pen(ink, x + half / 2, y + half / 2, half * 0.48));
    ink.restore();
  }
}

const SQUARE = [[-1, -1], [1, -1], [1, 1], [-1, 1]] as const;
const OUTLINES: Readonly<Record<Shape, readonly (readonly [number, number])[]>> = {
  kreis: Array.from({ length: 12 }, (_, i) => [Math.sin(((i + 0.5) / 6) * Math.PI), Math.cos(((i + 0.5) / 6) * Math.PI)] as const),
  spitz: [[-1, -0.9], [1, -0.9], [0, 0.95]],
  keil: [[-1, 0.9], [1, 0.9], [0, -0.95]],
  raute: [[-1, 0], [0, 1], [1, 0], [0, -1]],
  eckig: SQUARE,
  breit: SQUARE,
};

export interface Sign {
  outline: readonly (readonly [number, number])[];
  wide: number;
  high: number;
  /** Ebene ab L.schilder. */
  layer: number;
  /** Lage im Bild, wie facades.ts sie zählt: v nach oben, das Bild liegt unter 0. */
  uv(x: number, y: number): [number, number];
}

/** null = unbekannt. */
export function signOf(wanted: string): Sign | null {
  const at = SIGNS.findIndex(([name]) => name === wanted);
  if (at < 0) return null;
  const [, shape, wide, high] = SIGNS[at]!;
  const [column, row] = [at % 2, Math.floor((at % 4) / 2)];
  return { outline: OUTLINES[shape], wide, high, layer: Math.floor(at / 4), uv: (x, y) => [(column + 0.5 + x * 0.48) / 2, -(row + 0.5 - y * 0.48) / 2] };
}

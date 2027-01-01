import { createRandom } from '../random';

/*
 * Gemalte Oberflächen: Körnung, Steinchen, Halme, Furchen. Jedes Muster ist eine nahtlose Kachel und liegt in mehreren
 * Feinheiten vor. Grob gemalter Boden nimmt die passende, sonst flimmert er beim Fahren.
 */

export type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Leinwand im Hintergrund, und auf der Seite, falls der Browser sie dort nicht kennt. */
export function canvasOf(size: number): Context {
  const canvas = typeof OffscreenCanvas === 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(size, size);
  canvas.width = canvas.height = size;
  return canvas.getContext('2d', { willReadFrequently: true }) as Context;
}

/** Kantenlänge der feinsten Fassung in Bildpunkten und in m. Reihen und Furchen gehen darin auf. */
const [SIZE, METERS] = [512, 16] as const;
/** Bildpunkte je m. */
const FINE = SIZE / METERS;
const LEVELS = 5;

/** Malt in m auf eine Kachel. Was über den Rand ragt, kommt gegenüber wieder herein. */
class Stift {
  readonly next: () => number;

  constructor(readonly c: Context, seed: number) {
    this.next = createRandom(seed * 7919 + 13);
    c.scale(FINE, FINE);
    c.lineCap = c.lineJoin = 'round';
  }

  fill(color: string): void {
    this.c.fillStyle = color;
    this.c.fillRect(0, 0, METERS, METERS);
  }

  /** Malt an einem Ort, am Rand auch gegenüber. reach = so weit ragt es höchstens, m. */
  at(x: number, y: number, reach: number, draw: (x: number, y: number) => void): void {
    for (const dx of [-METERS, 0, METERS]) for (const dy of [-METERS, 0, METERS]) {
      const [u, v] = [x + dx, y + dy];
      if (u > -reach && v > -reach && u < METERS + reach && v < METERS + reach) draw(u, v);
    }
  }

  strew(count: number, reach: number, draw: (x: number, y: number, i: number) => void): void {
    for (let i = 0; i < count; i++) {
      const [x, y] = [this.next() * METERS, this.next() * METERS];
      this.at(x, y, reach, (u, v) => draw(u, v, i));
    }
  }

  /** Runde Tupfer verschiedener Größe. */
  dots(count: number, colors: readonly string[], least: number, most: number): void {
    const sizes = Array.from({ length: count }, () => [least + this.next() ** 2 * (most - least), this.next() * 3] as const);
    this.strew(count, most * 1.5, (x, y, i) => {
      const [r, turn] = sizes[i]!;
      this.c.fillStyle = colors[i % colors.length]!;
      this.c.beginPath();
      this.c.ellipse(x, y, r * 1.35, r, turn, 0, 7);
      this.c.fill();
    });
  }

  /** Steinchen mit Schattenseite. */
  stones(count: number, colors: readonly string[], dark: string, least: number, most: number): void {
    const sizes = Array.from({ length: count }, () => [least + this.next() ** 2 * (most - least), this.next() * 3] as const);
    this.strew(count, most * 2, (x, y, i) => {
      const [r, turn] = sizes[i]!;
      for (const [off, color] of [[r * 0.45, dark], [0, colors[i % colors.length]!]] as const) {
        this.c.fillStyle = color;
        this.c.beginPath();
        this.c.ellipse(x - off, y + off, r * 1.3, r, turn, 0, 7);
        this.c.fill();
      }
    });
  }

  /** Halme als kleine Haken. */
  blades(count: number, colors: readonly string[], size: number, wide: number): void {
    this.c.lineWidth = wide;
    const sizes = Array.from({ length: count }, () => 0.7 + this.next() * 0.6);
    this.strew(count, size * 2, (x, y, i) => {
      const s = size * sizes[i]!;
      this.c.strokeStyle = colors[i % colors.length]!;
      this.c.beginPath();
      this.c.moveTo(x - s, y - s);
      this.c.lineTo(x, y + s * 0.5);
      this.c.lineTo(x + s, y - s * 1.1);
      this.c.stroke();
    });
  }

  /** Reihen quer über die Kachel, leicht gewellt. every = Abstand, geht in METERS auf. */
  rows(every: number, wide: number, color: string, shift = 0, wave = 0.05): void {
    this.c.strokeStyle = color;
    this.c.lineWidth = wide;
    for (let k = -1; k <= METERS / every; k++) {
      const phase = ((k + METERS / every) % (METERS / every)) * 2.4;
      this.c.beginPath();
      for (let x = -0.5; x <= METERS + 0.5; x += 0.25) {
        const y = (k + 0.5) * every + shift + Math.sin((x / METERS) * Math.PI * 8 + phase) * wave + Math.sin((x / METERS) * Math.PI * 22 + phase * 3) * wave * 0.5;
        if (x < 0) this.c.moveTo(x, y);
        else this.c.lineTo(x, y);
      }
      this.c.stroke();
    }
  }

  /** Pflanzen dicht an dicht in Reihen. */
  plants(every: number, gap: number, r: number, colors: readonly string[]): void {
    const { c } = this;
    for (let k = 0; k < METERS / every; k++) {
      for (let i = 0; i < METERS / gap; i++) {
        const [x, y, s, turn] = [(i + this.next() * 0.6) * gap, (k + 0.5) * every + (this.next() - 0.5) * r * 0.6, r * (0.75 + this.next() * 0.5), this.next() * 3];
        this.at(x, y, r * 2, (u, v) => {
          c.fillStyle = colors[(i * 3 + k) % colors.length]!;
          c.beginPath();
          c.ellipse(u, v, s * 1.2, s * 0.8, turn, 0, 7);
          c.fill();
        });
      }
    }
  }

  /** Fahrgassen des Traktors: zwei Spuren, einmal je Kachel. */
  tramlines(color: string): void {
    for (const y of [7.1, 8.9]) {
      this.c.strokeStyle = color;
      this.c.lineWidth = 0.36;
      this.c.beginPath();
      this.c.moveTo(-1, y);
      this.c.lineTo(METERS + 1, y);
      this.c.stroke();
    }
  }
}

/** Ein Muster in allen Feinheiten. Entsteht beim ersten Gebrauch. */
class Muster {
  private levels: { pattern: CanvasPattern; size: number }[] | null = null;

  constructor(private readonly seed: number, private readonly draw: (pen: Stift) => void) {}

  /** Farbe zum Füllen. scale = Bildpunkte je m auf dem Blatt, angle = Richtung der Reihen. Gilt bis zum nächsten Aufruf. */
  style(scale: number, angle = 0): CanvasPattern {
    this.levels ??= this.build();
    const level = Math.max(0, Math.min(LEVELS - 1, Math.floor(Math.log2(FINE / scale) + 0.01)));
    const { pattern, size } = this.levels[level]!;
    pattern.setTransform(new DOMMatrix().rotate((angle * 180) / Math.PI).scale(METERS / size));
    return pattern;
  }

  private build(): { pattern: CanvasPattern; size: number }[] {
    let context = canvasOf(SIZE);
    this.draw(new Stift(context, this.seed));
    const levels: { pattern: CanvasPattern; size: number }[] = [];
    for (let size: number = SIZE; levels.length < LEVELS; size /= 2) {
      levels.push({ pattern: context.createPattern(context.canvas, 'repeat')!, size });
      const next = canvasOf(size / 2);
      next.drawImage(context.canvas, 0, 0, size / 2, size / 2);
      context = next;
    }
    return levels;
  }
}

/** Körnung für den Shader (stil.ts), Mittel 0,5. Rot: Steinchen, Grün: Halme. */
export function malKorn(): Context {
  const context = canvasOf(SIZE);
  const pen = new Stift(context, 99);
  // Einzelne klare Tupfer, kein Rauschen. Je Kanal ein Durchgang: lighter lässt den anderen stehen.
  pen.fill('rgb(128 0 0)');
  pen.dots(420, ['rgb(196 0 0)', 'rgb(60 0 0)'], 0.07, 0.2);
  const grass = canvasOf(SIZE);
  const blades = new Stift(grass, 98);
  blades.fill('rgb(0 128 0)');
  blades.blades(300, ['rgb(0 190 0)', 'rgb(0 66 0)'], 0.42, 0.13);
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = 'lighter';
  context.drawImage(grass.canvas, 0, 0);
  return context;
}

/** Wiese: Grund, weiche Flecken, Halme dunkel und hell, ein paar Blüten. */
const meadow = (ground: string, patch: string, dark: string, bright: string, bloom: readonly string[] = []) => (pen: Stift): void => {
  pen.fill(ground);
  pen.dots(26, [patch], 0.5, 1.5);
  pen.dots(150, [dark, bright], 0.04, 0.1);
  pen.blades(520, [dark, dark, bright], 0.13, 0.055);
  if (bloom.length > 0) pen.dots(60, bloom, 0.035, 0.06);
};

/** Getreide: dichte Reihen, helle Ähren, Fahrgassen. */
const grain = (ground: string, dark: string, bright: string, track: string) => (pen: Stift): void => {
  pen.fill(ground);
  pen.rows(0.5, 0.15, dark);
  pen.dots(1500, [bright, bright, dark], 0.03, 0.075);
  pen.tramlines(track);
};

/** Blühende Fläche. */
const bloom = (ground: string, dark: string, flowers: readonly string[], count = 1500) => (pen: Stift): void => {
  pen.fill(ground);
  pen.rows(1, 0.28, dark, 0, 0.09);
  pen.blades(260, [dark], 0.12, 0.05);
  pen.dots(count, flowers, 0.05, 0.12);
};

/** Fester Belag: Körnung und Haarrisse. */
const hard = (ground: string, grains: readonly string[], crack: string, count = 1500) => (pen: Stift): void => {
  pen.fill(ground);
  pen.dots(14, [grains[0]!], 0.5, 1.4);
  pen.dots(16, [ground], 0.5, 1.3);
  pen.dots(count, grains, 0.018, 0.05);
  pen.c.strokeStyle = crack;
  pen.c.lineWidth = 0.035;
  const kinks = Array.from({ length: 7 * 6 }, () => pen.next() - 0.5);
  pen.strew(7, 3, (x, y, i) => {
    pen.c.beginPath();
    pen.c.moveTo(x, y);
    for (let k = 1; k < 6; k++) pen.c.lineTo(x + k * 0.32 * (i % 2 ? 1 : 0.4), y + k * 0.32 * (i % 2 ? 0.4 : 1) + kinks[i * 6 + k]! * 0.4);
    pen.c.stroke();
  });
};

/** Loser Boden mit Steinchen. */
const loose = (ground: string, patch: string, stones: readonly string[], dark: string, count: number, most = 0.09) => (pen: Stift): void => {
  pen.fill(ground);
  pen.dots(24, [patch], 0.4, 1.3);
  pen.dots(700, [dark, patch], 0.018, 0.04);
  pen.stones(count, stones, dark, 0.03, most);
};

/** Platten und Pflaster mit Fugen: wide × high je Stein, jede zweite Reihe versetzt. */
const laid = (wide: number, high: number, joint: string, tones: readonly string[], gap: number) => (pen: Stift): void => {
  pen.fill(joint);
  for (let r = 0; r < METERS / high; r++) {
    for (let k = -1; k < METERS / wide; k++) {
      // Der angeschnittene Stein am Rand hat links und rechts denselben Ton.
      const column = (k + METERS / wide) % (METERS / wide);
      pen.c.fillStyle = tones[(column * 7 + r * 5 + ((column * r) % 3)) % tones.length]!;
      pen.c.fillRect((k + (r % 2) / 2) * wide + gap / 2, r * high + gap / 2, wide - gap, high - gap);
    }
  }
  pen.dots(260, [joint], 0.015, 0.04);
};

const rippled = (pen: Stift): void => {
  pen.fill('#f7e3a6');
  pen.dots(22, ['#f2dc99'], 0.6, 1.6);
  pen.rows(0.8, 0.13, '#e6cb84', 0, 0.16);
  pen.rows(0.8, 0.07, '#fff1c4', -0.12, 0.16);
  pen.stones(70, ['#fff6dc', '#e9d6a8'], '#d9be7c', 0.03, 0.07);
};

const SOIL = ['#a97a4a', '#d6aa74', '#b98852'] as const;

/** Alle Oberflächen. Namen wie bei Block.areas und Block.strokes. */
const PENS: Readonly<Record<string, (pen: Stift) => void>> = {
  wiese: meadow('#86d650', '#93de58', '#66bf40', '#b4ee74', ['#fffdf0', '#ffe14d']),
  rasen: meadow('#86d650', '#8edb55', '#6fc647', '#a6e868'),
  wald: (pen) => {
    meadow('#74c94c', '#80d153', '#55ad41', '#9be063')(pen);
    pen.dots(170, ['#a9834f', '#8f6b42', '#c79a52'], 0.03, 0.08);
  },
  heide: meadow('#c3cf6a', '#cdd878', '#a3b554', '#dbe48f', ['#d79be0', '#c583d6']),
  geroell: loose('#cbc5c4', '#d6d0cd', ['#e8e3e0', '#dcd5d2', '#bdb6ba'], '#a39ca2', 520, 0.24),
  weizen: grain('#f7d568', '#e2b84c', '#ffe794', '#c79d55'),
  gerste: grain('#ecd98a', '#d3bd68', '#fbeeb4', '#c0a065'),
  stoppeln: (pen) => {
    pen.fill('#ecc983');
    pen.rows(0.5, 0.1, '#c99d58', 0, 0.03);
    pen.blades(700, ['#fbe3a8', '#d4aa66'], 0.07, 0.04);
    pen.tramlines('#d7ae6c');
  },
  raps: bloom('#f4da3a', '#a9c43c', ['#ffef5c', '#ffe73a', '#fff38a']),
  klee: bloom('#7ccb5e', '#62b44c', ['#93db72', '#f7c9e4', '#8ed56b', '#fbe6f2'], 900),
  phacelia: bloom('#a08ae2', '#7f9e6d', ['#b9a6f3', '#cabcfa', '#9279dc']),
  mohn: bloom('#a4cf62', '#86b84e', ['#f4604a', '#ff7d5e', '#f4604a', '#ffe08a'], 1300),
  bluete: bloom('#8fd35a', '#6fbd48', ['#ff8fb4', '#fff7e8', '#ffd84a', '#8fb4ff', '#f56a55', '#b99bff'], 1100),
  acker: (pen) => {
    pen.fill('#c99a63');
    pen.rows(1, 0.4, '#b08150', 0, 0.06);
    pen.rows(1, 0.16, '#96693d', 0.08, 0.06);
    pen.rows(1, 0.14, '#deb581', -0.4, 0.06);
    pen.stones(420, SOIL, '#8d6238', 0.03, 0.12);
  },
  rueben: (pen) => {
    pen.fill('#b98c5a');
    pen.rows(1, 0.2, '#a27545', 0.5, 0.04);
    pen.plants(1, 0.4, 0.34, ['#4f9f45', '#63b552', '#78c760']);
  },
  kartoffeln: (pen) => {
    pen.fill('#b4875a');
    pen.rows(1, 0.24, '#946a42', 0.5, 0.04);
    pen.plants(1, 0.5, 0.36, ['#3f8f4d', '#58a858', '#4a9b50']);
    pen.dots(90, ['#fff4fb', '#e6c8f5'], 0.05, 0.08);
  },
  mais: (pen) => {
    pen.fill('#8d7a45');
    pen.plants(0.8, 0.32, 0.3, ['#4a9a3e', '#5fb04a', '#3f8a3a']);
    pen.blades(420, ['#8fce62', '#a9dc74'], 0.18, 0.05);
  },
  sand: rippled,
  hof: loose('#ecd9b4', '#e4cfa6', ['#fbf0d6', '#d9c49c'], '#c9b286', 260),
  platz: loose('#f0dcb4', '#e8d2a6', ['#fdf3da', '#dcc79e'], '#ccb58a', 220),
  brache: loose('#e2cf9c', '#d3c58a', ['#f3e6c0', '#a9c66a', '#93b858'], '#b9a570', 420),
  schotter: loose('#d9c49a', '#cbb58a', ['#eee0c2', '#c0aa84', '#e2d2ae'], '#a48f6c', 1500, 0.08),
  gleis: loose('#c9b594', '#bba684', ['#e0d0b2', '#ae9a7c', '#d3c2a2'], '#93806a', 1700, 0.09),
  kiesweg: loose('#ecd09a', '#e2c388', ['#fbe9c4', '#cfae78', '#f6dfb2'], '#b8965f', 900),
  spur: loose('#d7b67c', '#cba96e', ['#eed3a0', '#bb9660'], '#a5824f', 420, 0.06),
  asphalt: hard('#8d97ad', ['#8791a8', '#a3adc1', '#7a849c', '#99a3b8'], '#6c768f', 900),
  radweg: hard('#f28b72', ['#ea8068', '#fba58f', '#dc735c'], '#cd6650'),
  parken: hard('#a9b2c4', ['#a1abbe', '#bcc5d4', '#97a1b5'], '#8691a7', 1200),
  platzrot: hard('#f09a78', ['#ea906d', '#f8b094', '#df8462'], '#e58c6a', 1000),
  platten: laid(1, 0.5, '#dcc394', ['#f6e2ba', '#f1dab0', '#f9e8c6', '#ecd4a8'], 0.045),
  pflaster: laid(0.25, 0.25, '#93959f', ['#b4b5c4', '#a8aaba', '#c1c2cf', '#b9b6c4'], 0.04),
  schnee: (pen) => {
    pen.fill('#fbfdff');
    pen.dots(30, ['#eef5fd'], 0.4, 1.4);
    pen.dots(120, ['#dfeaf7'], 0.03, 0.06);
  },
  /** Grasnarbe und Randbewuchs: Büschel, dazwischen durchsichtig. */
  narbe: (pen) => {
    pen.dots(520, ['#7ecb4c', '#8ad655', '#6cbb42'], 0.12, 0.34);
    pen.blades(620, ['#5fb23b', '#a9e56c'], 0.13, 0.05);
  },
};
/** Gleiche Fläche unter anderem Namen. */
const SAME: Readonly<Record<string, string>> = { park: 'rasen', garten: 'rasen', busch: 'wald', landstrasse: 'asphalt', koppel: 'wiese' };

/** Grundfarbe je Fläche, für Schatten unter allem, was sich bewegt. */
const FARBEN: Readonly<Record<string, number>> = {
  wald: 0x74c94c, busch: 0x74c94c, heide: 0xc3cf6a, geroell: 0xcbc5c4, weizen: 0xf7d568, gerste: 0xecd98a, stoppeln: 0xecc983, raps: 0xf4da3a, klee: 0x7ccb5e, phacelia: 0xa08ae2, mohn: 0xa4cf62, acker: 0xc99a63, rueben: 0xb98c5a,
  kartoffeln: 0xb4875a, mais: 0x8d7a45, sand: 0xf7e3a6, hof: 0xecd9b4, platz: 0xf0dcb4, brache: 0xe2cf9c, schotter: 0xd9c49a, kiesweg: 0xecd09a, asphalt: 0x8d97ad, radweg: 0xf28b72, parken: 0xa9b2c4, platten: 0xf1dab0, pflaster: 0xb4b5c4, schnee: 0xfbfdff,
};
export const farbeOf = (name: string): number => FARBEN[name] ?? 0x86d650;

/** Alle Muster eines Malers. */
export class Musterbuch {
  private readonly known = new Map<string, Muster>();

  style(name: string, scale: number, angle = 0): CanvasPattern {
    const own = SAME[name] ?? (PENS[name] ? name : 'platz');
    let found = this.known.get(own);
    if (!found) this.known.set(own, (found = new Muster(Object.keys(PENS).indexOf(own) + 1, PENS[own]!)));
    return found.style(scale, angle);
  }
}

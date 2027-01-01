import { Bins, boxOf, hash, type Box as Rect } from '../../real/geometry';
import { BLOCK, type Block, type Point2 } from '../../real/types';
import { chained, CURVE } from '../real/lines';
import { isGras, isWeg, laengs, schlaegeIn, YARD, type Flur } from './flur';
import { canvasOf, Musterbuch, type Context } from './muster';
import { SHADE } from './sonne';

type Box = readonly [x0: number, z0: number, x1: number, z1: number];
/** Blatt, auf das gemalt wird: scale = Bildpunkte je m, box = sein Ausschnitt der Karte. */
interface Blatt { context: Context; scale: number; box: Box }
/** Etwas zum Malen, mit dem Rechteck, das es berührt. */
interface Strich { box: Box; draw(sheet: Blatt): void }
type Stil = (scale: number) => string | CanvasPattern;

/** Grund, wo die Karte Ort zeigt und sonst nichts bekannt ist. */
const YARDS = '#ecd9b4';
const KERB = '#fffaf0';

/** Knicke der Karte werden zu Kurven, wie in paintedGround.ts. */
function curve(line: readonly Point2[]): Path2D {
  const path = new Path2D();
  path.moveTo(line[0]![0], line[0]![1]);
  for (let i = 1; i < line.length - 1; i++) {
    const [[ax, az], [x, z], [bx, bz]] = [line[i - 1]!, line[i]!, line[i + 1]!];
    const [before, after] = [Math.hypot(x - ax, z - az) || 1, Math.hypot(bx - x, bz - z) || 1];
    const [s, t] = [Math.min(CURVE, before / 2) / before, Math.min(CURVE, after / 2) / after];
    path.lineTo(x + (ax - x) * s, z + (az - z) * s);
    path.quadraticCurveTo(x, z, x + (bx - x) * t, z + (bz - z) * t);
  }
  path.lineTo(line.at(-1)![0], line.at(-1)![1]);
  return path;
}

const shapeOf = (rings: readonly (readonly Point2[])[]): Path2D => {
  const path = new Path2D();
  for (const ring of rings) {
    ring.forEach(([x, z], i) => (i ? path.lineTo(x, z) : path.moveTo(x, z)));
    path.closePath();
  }
  return path;
};

const trace = (context: Context, points: readonly Point2[]): void => {
  context.beginPath();
  points.forEach(([x, z], i) => (i ? context.lineTo(x, z) : context.moveTo(x, z)));
};
const outline = (context: Context, points: readonly Point2[]): void => {
  trace(context, points);
  context.fill();
};
const blob = (context: Context, [x, z]: Point2, long: number, wide: number, turn: number, color: string): void => {
  context.fillStyle = color;
  context.beginPath();
  context.ellipse(x, z, long, wide, turn, 0, 7);
  context.fill();
};

/** Was auf dem Boden eines Blocks liegt: Flächen, Wege und Schlagschatten. Schatten reichen auch in Nachbarblöcke. */
export class Bild {
  readonly paint: Strich[] = [];
  private readonly shadows = new Bins<Strich>(32);

  /** cast = so weit wandert ein Schatten je Meter Höhe. */
  constructor(private readonly cast: readonly [x: number, z: number]) {}

  private cover(item: Strich): void {
    this.shadows.put([...item.box], item);
  }

  /** Schatten, die dieses Rechteck berühren könnten. */
  castsIn(x0: number, z0: number, x1: number, z1: number): Set<Strich> {
    return this.shadows.within([x0, z0, x1, z1]);
  }

  /** Schlagschatten eines Hauses. */
  house(ring: readonly Point2[], high: number): void {
    const [sx, sz] = [this.cast[0] * high, this.cast[1] * high];
    const [x0, z0, x1, z1] = boxOf(ring);
    this.cover({
      box: [Math.min(x0, x0 + sx), Math.min(z0, z0 + sz), Math.max(x1, x1 + sx), Math.max(z1, z1 + sz)],
      draw: ({ context }) => {
        outline(context, ring);
        outline(context, ring.map(([x, z]) => [x + sx, z + sz]));
        ring.forEach(([x, z], i) => {
          const [u, v] = ring[(i + 1) % ring.length]!;
          outline(context, [[x, z], [u, v], [u + sx, v + sz], [x + sx, z + sz]]);
        });
      },
    });
  }

  /** Schatten, dessen Umriss schon auf dem Boden liegt. */
  patch(ring: readonly Point2[]): void {
    this.cover({ box: boxOf(ring), draw: ({ context }) => outline(context, ring) });
  }

  /** Runder Schatten einer Krone: Eine Kugel wirft schräg eine Ellipse. */
  ball(x: number, z: number, high: number, radius: number): void {
    const [sx, sz] = this.cast;
    const [cx, cz, long] = [x + sx * high, z + sz * high, radius * Math.hypot(1, sx, sz)];
    this.cover({ box: [cx - long, cz - long, cx + long, cz + long], draw: ({ context }) => { context.beginPath(); context.ellipse(cx, cz, long, radius, Math.atan2(sz, sx), 0, 7); context.fill(); } });
  }

  /** Schatten von Stamm oder Mast. */
  stem(x: number, z: number, high: number, wide: number): void {
    const [cx, cz] = [x + this.cast[0] * high, z + this.cast[1] * high];
    this.cover({
      box: [Math.min(x, cx) - wide, Math.min(z, cz) - wide, Math.max(x, cx) + wide, Math.max(z, cz) + wide],
      draw: ({ context }) => { context.lineWidth = wide; context.beginPath(); context.moveTo(x, z); context.lineTo(cx, cz); context.stroke(); },
    });
  }
}

/** Was der Maler außer Flächen und Wegen vom Block wissen muss. */
export interface Vorlage {
  /** Fahrlinie am Boden, in Stücken. */
  tour: readonly Point2[][];
  /** Häuser im Block und ringsum. */
  yards: readonly (readonly Point2[])[];
  /** Null, wo die Tour weit weg ist: Dort fehlen die kleinen Dinge auf dem Weg. */
  flur: Flur | null;
  /** Echte Strecke: Ackerland in Schläge teilen, Unbekanntes ist Wiese. */
  echt: boolean;
}

/** Wege aus losem Material: Dort bleiben Fahrspuren. */
const SOFT = 'kiesweg';
/** Breiter ist ein Feldweg mit zwei Spuren und Grasnarbe, m. */
const TRACK = 2.3;
/** Raster der großen Flecken auf Wiesen, m. */
const SPOT = 23;
const BLOSSOMS = ['#fffdf2', '#ffdf4a', '#ff9dbf', '#c3a4ff'] as const;
/** Dunklere Radspuren auf breiten Straßen: Anteil der Breite, Farbe. Schmaleres liegt auf Breiterem. */
const WORN = [[0.82, 'rgb(70 80 110 / 0.13)'], [0.62, 'rgb(190 200 220 / 0.17)'], [0.36, 'rgb(70 80 110 / 0.13)'], [0.16, 'rgb(190 200 220 / 0.17)']] as const;
/** 8 Bit auf 5 Bit. */
const FIVE = Uint8Array.from({ length: 256 }, (_, value) => Math.round((value * 31) / 255));

/**
 * Malt den Boden kachelweise, im Hintergrund: 768 bis 1024 Punkte je Seite dauern auf dem iPad länger als ein Bild. Schatten
 * sind mit scharfer Kante hineingemalt, auf Hoch stehen sie im Alpha-Bit.
 */
export class Maler {
  private readonly book = new Musterbuch();

  constructor(private readonly high: boolean) {}

  /** Flächen und Wege eines Blocks. */
  lay(to: Bild, { areas, strokes, bx, bz }: Pick<Block, 'areas' | 'strokes' | 'bx' | 'bz'>, { tour, yards, flur, echt }: Vorlage): void {
    const [x0, z0, x1, z1]: Rect = [bx * BLOCK, bz * BLOCK, (bx + 1) * BLOCK, (bz + 1) * BLOCK];
    const of = (name: string, angle = 0): Stil => (scale) => this.book.style(name, scale, angle);
    /** Blöcke enthalten auch, was in die Nachbarn hineinreicht. Jeder malt nur bei sich. */
    const inner = (box: Box): Rect => [Math.max(box[0], x0), Math.max(box[1], z0), Math.min(box[2], x1), Math.min(box[3], z1)];
    const put = (box: Box, draw: Strich['draw']): void => {
      const own = inner(box);
      if (own[0] < own[2] && own[1] < own[3]) to.paint.push({ box: own, draw });
    };
    const within = (context: Context, clip: Path2D | null, draw: () => void): void => {
      if (!clip) return draw();
      context.save();
      context.clip(clip, 'evenodd');
      draw();
      context.restore();
    };
    const fillRings = (style: Stil, rings: readonly (readonly Point2[])[], clip: Path2D | null = null): void => {
      const path = shapeOf(rings);
      put(boxOf(rings.flat()), ({ context, scale }) => within(context, clip, () => {
        context.fillStyle = style(scale);
        context.fill(path, 'evenodd');
      }));
    };
    const stroke = (style: Stil, line: readonly Point2[], wide: number, clip: Path2D | null = null): void => {
      const [path, box] = [curve(line), boxOf(line)];
      put([box[0] - wide, box[1] - wide, box[2] + wide, box[3] + wide], ({ context, scale }) => within(context, clip, () => {
        context.strokeStyle = style(scale);
        context.lineWidth = wide;
        context.stroke(path);
      }));
    };
    /** Große weiche Flecken und Blumeninseln, damit sich keine Wiese wiederholt. */
    const spots = (rings: readonly (readonly Point2[])[], flowers: boolean): void => {
      const path = shapeOf(rings);
      put(boxOf(rings.flat()), ({ context, scale, box }) => within(context, path, () => {
        for (let c = Math.floor(box[0] / SPOT) - 1; c <= box[2] / SPOT + 1; c++) for (let r = Math.floor(box[1] / SPOT) - 1; r <= box[3] / SPOT + 1; r++) {
          const [a, b, d] = [hash(c, r * 3), hash(c * 5 + 1, r), hash(c, r * 7 + 2)];
          const [x, z] = [(c + a) * SPOT, (r + b) * SPOT];
          blob(context, [x, z], 5 + d * 9, 3 + a * 6, b * 3, d < 0.5 ? 'rgb(40 130 40 / 0.13)' : 'rgb(240 250 110 / 0.17)');
          // Einzelne Blüten sieht man nur nah.
          if (!flowers || d > 0.32 || scale < 7) continue;
          for (let i = 0; i < 70; i++) {
            const [angle, far, size] = [hash(i, c + r * 9) * 6.28, Math.sqrt(hash(c + i * 3, r)) * (2 + a * 4), 0.05 + hash(i, 3) * 0.06];
            blob(context, [x + Math.cos(angle) * far * 1.5, z + Math.sin(angle) * far], size, size, 0, BLOSSOMS[Math.floor(b * 3.99)]!);
          }
        }
      }));
    };
    /** Weg aus Kies oder Erde: ausgefahrene Spuren, breit mit Grasnarbe dazwischen. */
    const lane = (line: readonly Point2[], wide: number, clip: Path2D | null = null): void => {
      stroke(of('narbe'), line, wide + 0.7, clip);
      stroke(of(SOFT), line, wide, clip);
      if (wide < TRACK) return stroke(of('spur'), line, wide * 0.5, clip);
      const middle = Math.min(wide - 1.4, 1.1);
      stroke(of('spur'), line, Math.min(wide - 0.3, 2.3), clip);
      stroke(of(SOFT), line, middle, clip);
      stroke(of('narbe'), line, middle * 0.72, clip);
    };
    const fields = (rings: readonly (readonly Point2[])[]): void => {
      fillRings(of('wiese'), rings);
      const [clip, own] = [shapeOf(rings), inner(boxOf(rings.flat()))];
      if (own[0] >= own[2] || own[1] >= own[3]) return;
      const { felder, wege } = schlaegeIn(own);
      for (const { crop, angle, ring, strip } of felder) {
        fillRings(of(crop, angle), [ring], clip);
        if (strip) fillRings(of('bluete', angle), [strip], clip);
      }
      for (const line of wege) lane(line, 3, clip);
    };
    const fill = (list: Block['areas']): void => {
      for (const { kind, rings } of list) {
        if (kind === 'acker' && echt) fields(rings);
        else fillRings(of(kind, laengs(rings[0]!)), rings);
        if (['wiese', 'rasen', 'park', 'heide', 'koppel'].includes(kind)) spots(rings, kind !== 'heide');
      }
    };
    const lines = (style: Stil, list: Block['strokes'], width: (own: number) => number = (own) => own): void => {
      for (const { line, width: own } of chained(list)) stroke(style, line, width(own));
    };
    const built = (kind: string): boolean => ['hof', 'platz', 'schotter', 'brache'].includes(kind);
    const wanted = (...kinds: string[]): Block['strokes'] => strokes.filter(({ kind }) => kinds.includes(kind));
    const walked = strokes.filter(({ walk }) => walk);
    // Reihenfolge: Späteres liegt oben. Wo die Karte nichts kennt, ist über Land Wiese und um die Häuser Hof.
    if (echt) {
      const ground: Point2[] = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
      fillRings(of('wiese'), [ground]);
      spots([ground], true);
      for (const ring of yards) stroke(of('hof'), [...ring, ring[0]!], YARD * 2);
    }
    fill(areas.filter(({ kind }) => built(kind)));
    lines(of('platz'), walked, (own) => own + 21);
    fill(areas.filter(({ kind }) => !built(kind) && kind !== 'parken'));
    // Wo die Karte keinen Weg kennt, fährt die Tour auf ihrem eigenen. Gehwege und alles Feste liegen darüber.
    if (echt) for (const part of tour) lane(part, 2.4);
    lines(of('platten'), walked, (own) => own + 6.4);
    fill(areas.filter(({ kind }) => kind === 'parken'));
    for (const { line, width } of chained(wanted(SOFT))) lane(line, width);
    lines(of('platten'), wanted('platten'));
    // Über Land wächst das Gras unregelmäßig an die Fahrbahn heran, davor liegt ein Streifen Schotter.
    const open = wanted('asphalt', 'pflaster', 'landstrasse', 'radweg').filter(({ walk }) => !walk);
    lines(of('schotter'), open, (own) => own + 0.7);
    lines(of('narbe'), open, (own) => own + 1.1);
    // Nur mit Gehweg: An Böschungen folgt der helle Rand sonst sichtbar dem groben Gitter des Geländes.
    lines(() => KERB, wanted('asphalt', 'pflaster').filter(({ walk }) => walk), (own) => own + 0.5);
    for (const kind of ['pflaster', 'asphalt', 'landstrasse']) lines(of(kind), wanted(kind));
    // Wo die Räder laufen, ist der Belag dunkler.
    const worn = wanted('asphalt', 'landstrasse').filter(({ width }) => width >= 4.5);
    for (const [share, color] of WORN) lines(() => color, worn, (own) => own * share);
    lines(of('radweg'), wanted('radweg'));
    lines(of('gleis'), wanted('gleis'), () => 3.4);
    lines(() => '#7d6a5c', wanted('gleis'), () => 1.6);
    lines(of('gleis'), wanted('gleis'), () => 1.36);
    if (flur) for (const part of tour) this.along(part, flur, put);
  }

  /** Flicken, Risse, Pfützen und Grasbüschel auf dem befahrenen Weg. Nah und unregelmäßig: Daran sieht man das Tempo. */
  private along(line: readonly Point2[], flur: Flur, put: (box: Box, draw: Strich['draw']) => void): void {
    for (let i = 1; i < line.length - 1; i++) {
      const [[x, z], [ax, az], [bx, bz]] = [line[i]!, line[i - 1]!, line[i + 1]!];
      const name = flur.at(x, z);
      if (!isWeg(name) || ['gleis', 'platten', 'pflaster'].includes(name)) continue;
      const size = Math.hypot(bx - ax, bz - az) || 1;
      const [ux, uz] = [(bx - ax) / size, (bz - az) / size];
      const chance = (salt: number): number => hash(x * 3 + salt * 17, z * 3 - salt * 5);
      /** Ort neben der Linie, rechts positiv. */
      const at = (along: number, side: number): Point2 => [x + ux * along - uz * side, z + uz * along + ux * side];
      /** So weit reicht der Belag nach dieser Seite, m. */
      const edge = (side: 1 | -1): number => { let out = 0.4; while (out < 5 && isWeg(flur.at(...at(0, (out + 0.65) * side)))) out += 0.25; return out; };
      /** Kleines zählt erst ab so vielen Bildpunkten je m. */
      const near = (reach: number, finest: number, draw: (context: Context) => void): void => put([x - reach, z - reach, x + reach, z + reach], ({ context, scale }) => { if (scale >= finest) draw(context); });
      const [left, right] = [edge(-1), edge(1)];
      const [soft, red, pick] = [name === SOFT, name === 'radweg', chance(1)];
      const across = (salt: number): number => -left + 0.5 + chance(salt) * Math.max(0, left + right - 1);
      if (pick < (soft ? 0.1 : 0.05)) {
        // Pfütze oder feuchte Stelle
        const [p, r, turn] = [at(0, across(2)), 0.25 + chance(3) * 0.5, Math.atan2(uz, ux)];
        near(2.5, 5, (c) => {
          blob(c, p, r * 2.4, r * 0.9, turn, soft ? 'rgb(140 100 55 / 0.45)' : 'rgb(80 92 122 / 0.35)');
          blob(c, p, r * 1.9, r * 0.7, turn, soft ? '#a9cbe0' : 'rgb(80 92 122 / 0.3)');
        });
      } else if (!soft && pick < 0.2) {
        // Geflickter Belag mit Teernaht
        const [side, long, wide] = [across(4), 0.5 + chance(5) * 1.3, 0.3 + chance(6) * 0.5];
        const ring = ([[-long, -wide], [long, -wide], [long, wide], [-long, wide], [-long, -wide]] as const).map(([a, s]) => at(a, Math.max(-left + 0.1, Math.min(right - 0.1, side + s))));
        near(3, 5, (c) => {
          c.fillStyle = red ? 'rgb(150 60 45 / 0.32)' : chance(7) < 0.6 ? 'rgb(88 98 124 / 0.55)' : 'rgb(176 186 206 / 0.55)';
          outline(c, ring);
          c.strokeStyle = red ? 'rgb(140 55 45 / 0.7)' : 'rgb(66 74 98 / 0.75)';
          c.lineWidth = 0.05;
          c.stroke();
        });
      } else if (!soft && pick < 0.4) {
        // Riss, quer über den Weg oder ein Stück längs
        const cross = chance(8) < 0.62;
        const [from, to, side] = cross ? [-left + 0.1, right - 0.1, 0] : [-1.2, 1.2, across(9)];
        const list = Array.from({ length: 9 }, (_, k): Point2 => { const [t, off] = [from + ((to - from) * k) / 8, (chance(20 + k) - 0.5) * 0.28]; return cross ? at(off, t) : at(t, side + off); });
        near(6, 5, (c) => {
          c.strokeStyle = red ? 'rgb(140 55 45 / 0.6)' : 'rgb(66 74 98 / 0.7)';
          c.lineWidth = 0.045 + chance(10) * 0.05;
          trace(c, list);
          c.stroke();
        });
      }
      // Laub, Steinchen und Erde, zum Rand hin mehr
      const litter = soft ? ['#fff0cf', '#a98450', '#8cc94f'] : ['#6b758e', '#c9cfdd', '#d9a24a', '#7fc04c'];
      near(6, 10, (c) => {
        for (let k = 0; k < 4; k++) {
          const face = k % 2 ? 1 : -1;
          const out = Math.max(0.1, (face > 0 ? right : left) - chance(30 + k) ** 2 * 1.5 - 0.1);
          blob(c, at(chance(40 + k) * 2 - 1, face * out), 0.035 + chance(60 + k) * 0.05, 0.03 + chance(70 + k) * 0.03, chance(80 + k) * 3, litter[Math.floor(chance(50 + k) * litter.length)]!);
        }
      });
      for (const face of [-1, 1] as const) {
        const out = face > 0 ? right : left;
        if (out > 4.5 || chance(90 + face) < 0.35 || !isGras(flur.at(...at(0, (out + 1.4) * face)))) continue;
        // Gras wächst über die Kante.
        near(6, 7, (c) => {
          for (let k = 0; k < 5; k++) blob(c, at((k - 2) * 0.22, face * (out + 0.42 - chance(100 + k * 2 + face) * 0.36)), 0.2, 0.13, k, k % 2 ? '#7ecb4c' : '#6cbb42');
        });
      }
    }
  }

  /** Bildpunkte einer Kachel im Format 5551. own = ihr Block, around = er und seine Nachbarn. */
  tile(own: Bild, around: readonly Bild[], x0: number, z0: number, side: number, size: number): Uint16Array<ArrayBuffer> {
    const box: Box = [x0, z0, x0 + side, z0 + side];
    const hit = ({ box: other }: Strich): boolean => other[0] < box[2] && other[2] > x0 && other[1] < box[3] && other[3] > z0;
    const scale = size / side;
    const sheet = (color: string): Blatt => {
      const context = canvasOf(size);
      context.fillStyle = context.strokeStyle = color;
      context.lineCap = context.lineJoin = 'round';
      context.setTransform(scale, 0, 0, scale, -x0 * scale, -z0 * scale);
      return { context, scale, box };
    };
    const ground = sheet(YARDS);
    const { context } = ground;
    context.fillRect(x0, z0, side, side);
    for (const item of own.paint) if (hit(item)) item.draw(ground);
    const casts = around.flatMap((bild) => [...bild.castsIn(x0, z0, x0 + side, z0 + side)].filter(hit));
    let shade: Uint32Array | null = null;
    if (casts.length > 0) {
      // Erst alle Schatten auf ein eigenes Blatt: Wo sich zwei überdecken, wird es nicht dunkler.
      const dark = sheet(`rgb(${SHADE.map((value) => Math.round(value * 255)).join(' ')})`);
      for (const { draw } of casts) draw(dark);
      if (this.high) shade = new Uint32Array(dark.context.getImageData(0, 0, size, size).data.buffer);
      else {
        context.setTransform(1, 0, 0, 1, 0, 0);
        context.globalCompositeOperation = 'multiply';
        context.drawImage(dark.context.canvas, 0, 0);
      }
      dark.context.canvas.width = dark.context.canvas.height = 1;
    }
    // Die gemalten Farben kommen mit 16 Bit je Bildpunkt aus: halber Speicher. Selbst gepackt, der Browser würde Körnung hineinrechnen.
    const pixels = new Uint32Array(context.getImageData(0, 0, size, size).data.buffer);
    context.canvas.width = context.canvas.height = 1;
    const packed = new Uint16Array(size * size);
    let [last, short] = [-1, 0];
    for (let i = 0; i < packed.length; i++) {
      const pixel = pixels[i]!;
      if (pixel !== last) [last, short] = [pixel, (FIVE[pixel & 255]! << 11) | (FIVE[(pixel >> 8) & 255]! << 6) | (FIVE[(pixel >> 16) & 255]! << 1) | 1];
      // Auf Hoch steht der Schatten im Alpha-Bit: Nah an der Tour ersetzt ihn die Schattenkarte.
      packed[i] = shade && shade[i]! >>> 24 > 127 ? short & 0xfffe : short;
    }
    return packed;
  }
}

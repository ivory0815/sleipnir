/**
 * Echte Strecke 1:1: Verlauf, Gelände und Gebäude am echten Ort. Alles in m auf der Karte der Strecke
 * (Projection in osm/classify.ts): Nullpunkt = Start, x nach Osten, z nach Süden.
 *
 * Gerechnet, gespeichert und geladen wird in Blöcken von 512 m. Ein Block enthält alles, was er zum Zeichnen braucht.
 */

/** Steigt, wenn neu gerechnete Welten mehr oder anderes enthalten. Ältere bis OLDEST bleiben fahrbar, „neu laden“ wird angeboten. */
export const VERSION = 4;
/** Was davor gespeichert wurde, ist nicht mehr lesbar. */
export const OLDEST = 1;

/** Abstand der Bodenhöhen, m. */
export const CELL = 3.2;
/** Zellen je Bodenkachel und deren Kantenlänge, m. */
export const TILE = 20;
export const SIDE = CELL * TILE;
/** Kacheln und Zellen je Block und dessen Kantenlänge, m. */
export const BLOCK_TILES = 8;
export const BLOCK_CELLS = BLOCK_TILES * TILE;
export const BLOCK = SIDE * BLOCK_TILES;

/** Weiter weg steht nichts, m. Davor löst sich alles im Himmel auf (materials.ts). */
export const HORIZON = 600;
/** So weit neben der Tour wird gebaut, m: Sichtweite und etwas Rand für die Kamera. */
export const REACH = 620;

/** Längste Tour, für die eine echte Strecke gerechnet wird, m (PLAN-UMBAU.md, Etappe 2). */
export const LONGEST = 100_000;

export type Point2 = readonly [x: number, z: number];
export type Point3 = readonly [x: number, y: number, z: number];
export type Tags = Readonly<Record<string, string>>;

/** Etwas aus der Karte: Linie, Umriss oder einzelner Punkt. */
export interface Thing {
  id: string;
  tags: Tags;
  line: Point2[];
  /** Innenhöfe und Inseln. */
  holes?: Point2[][];
}

export interface House {
  ring: Point2[];
  holes: Point2[][];
  style: 'altbau' | 'wohnbau' | 'buero' | 'halle' | 'schuppen' | 'laube' | 'kirche' | 'dach';
  roof: 'flach' | 'sattel' | 'walm' | 'zelt' | 'mansarde';
  levels: number;
  foot: number;
  /** Schwebende Teile beginnen so hoch über dem Boden, m; sonst 0. */
  lift: number;
  top: number;
  floor: number;
  /** Umschließendes Rechteck: Achse (ux, uz), Grenzen längs und quer. */
  box: [ux: number, uz: number, u0: number, u1: number, v0: number, v1: number] | null;
  /** Fester Zufall 0..1 für Farben. */
  pick: number;
  type: string;
  /** Abstand zur Tour, m, höchstens 300. */
  near: number;
  /** Rest eines Hauses, durch das die Tour führt (passage.ts): kein geladenes Modell. */
  cut?: true;
  /** Dächer: Ecken des Umrisses, an denen keine Stütze steht, weil dort die Tour fährt. */
  bare?: number[];
}

export interface Stroke {
  kind: string;
  width: number;
  line: Point2[];
  /** Mit Gehweg. */
  walk: boolean;
}

/** Brückenplatte. kind 'tour' = Band der Tour selbst, way = Wegart darunter. */
export interface Deck {
  kind: string;
  way?: string;
  width: number;
  line: Point3[];
}

/** Kantenlänge eines Stücks der Karte, m: 4 mal 4 Blöcke. */
export const SQUARE = BLOCK * 4;

/** Geschlossenes Stück Spalt zwischen zwei Platten einer Brücke. */
export type Fill = readonly [Point3, Point3, Point3, Point3];

/** So weit links und rechts der Tour deckt Gelände einen Tunnel zu, m: Stellen, an denen Bore.sections es nennt. */
export const ACROSS = [-16, -8, 0, 8, 16] as const;
/** Tunnel innen: halbe Breite und Höhe, m. */
export const [BORE, VAULT] = [4.6, 5.2] as const;
/** Tunnel, durch den die Tour führt. */
export interface Bore {
  /** Alle 4 m: Ort und Höhe der Fahrbahn, Richtung nach rechts, Höhe des Geländes darüber an den Stellen ACROSS. */
  sections: [x: number, y: number, z: number, rx: number, rz: number, ...over: number[]][];
  /** Liegt am ersten und am letzten Querschnitt ein Portal? */
  portals: [boolean, boolean];
  /**
   * Der Boden läuft über den Tunnel hinweg, mit allem, was darauf steht; die Röhre bringt ihre eigene Fahrbahn mit.
   * Fehlt in Welten der Fassung 1: Dort liegt der Boden auf Höhe der Fahrbahn und das Gelände als Deckel darüber.
   */
  under?: true;
}

/** Gegenstand am Straßenrand. turn = Blickrichtung (sin = x, cos = z). look: siehe furniture.ts. */
export interface Furniture {
  kind: 'laterne' | 'ampel' | 'schild' | 'halt';
  x: number;
  y: number;
  z: number;
  turn: number;
  /** Laterne: Höhe, m. */
  high?: number;
  /** Schilder von oben nach unten; bei Ampeln das Licht. */
  look?: string[];
  /** Haltestelle mit Wartehäuschen. */
  roof?: boolean;
}

/** herbst kommt nur in erfundenen Landschaften vor. */
export type TreeKind = 'oak' | 'birch' | 'pine' | 'bush' | 'herbst';

/** Einzelnes Ding an der Strecke: erfunden (src/erfunden/, comic/felddinge.ts) oder aus der Karte (poi.ts). turn = Blickrichtung (sin = x, cos = z). size und text je nach Art, siehe comic/bauten.ts und comic/feldbauten.ts. */
export interface Bau {
  art: 'tor' | 'tafel' | 'zaun' | 'windrad' | 'ballon' | 'schaf' | 'kuh' | 'ballen' | 'stamm' | 'mensch' | 'fahne' | 'fels' | 'steg'
    | 'hochsitz' | 'strommast' | 'leitung' | 'silo' | 'kreuz' | 'denkmal' | 'bank' | 'tisch' | 'huette' | 'brunnen' | 'wegweiser' | 'infotafel' | 'vogelscheuche' | 'heuschober' | 'strohstapel' | 'scheite' | 'kuebel';
  x: number;
  y: number;
  z: number;
  turn: number;
  size?: number;
  text?: string;
  /** Zaun: Pfosten. Leitung: beide Masten, dann je Mast die Richtung nach rechts. */
  line?: Point3[];
}

export interface Block {
  bx: number;
  bz: number;
  /** Nummern der Kacheln, die es gibt: Zeile * BLOCK_TILES + Spalte. */
  tiles: number[];
  /** Höhen in cm, zeilenweise als Unterschied zum Vorgänger, mit einer Reihe Rand (BLOCK_CELLS + 3 je Seite). */
  heights: number[];
  /** Eckpunkte, die auf ein Ufer gerückt sind: Nummer (ohne Rand, BLOCK_CELLS + 1 je Seite), x, z. */
  moved: [at: number, x: number, z: number][];
  /** Wo Gras wächst, in 1 m: Längen abwechselnd ohne und mit. */
  green: number[];
  /** levels = Spiegel je Eckpunkt der Ringe: Flüsse fallen. level = der tiefste davon; in Welten vor Fassung 3 gilt er überall. */
  waters: { level: number; rings: Point2[][]; levels?: number[][] }[];
  /** Auch Platten der Nachbarn, die hier hineinreichen. Gezeichnet wird je Block, was in ihm liegt. */
  decks: Deck[];
  fills: Fill[];
  houses: House[];
  /** Nach Reihenfolge des Malens. */
  areas: { kind: string; rings: Point2[][] }[];
  strokes: Stroke[];
  /** Weiße Striche auf der Fahrbahn: Anfang, Ende und Breite, ohne Angabe 0,14 m. */
  dashes: [x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, wide?: number][];
  trees: [x: number, z: number, kind: TreeKind, size: number][];
  barriers: { kind: 'zaun' | 'mauer'; high: number; line: Point3[] }[];
  /** Fehlt in Welten, die vor Etappe 2 gerechnet wurden. */
  bores?: Bore[];
  /** Löcher im Boden vor Tunnelportalen: Nummer der Zelle (BLOCK_CELLS je Zeile) mal 2, plus 1 für ihr zweites Dreieck. */
  cut?: number[];
  /** Ampeln, Schilder, Laternen, Haltestellen. Fehlt in Welten vor Etappe 3. */
  furniture?: Furniture[];
  /** In echten Welten erst ab Fassung 4. */
  bauten?: Bau[];
}

/** Die befahrene Linie, alle step m ein Punkt. Auf Runden ist der letzte Punkt der erste. */
export interface PathData {
  step: number;
  xs: Float64Array;
  ys: Float64Array;
  zs: Float64Array;
  /** 1 = auf einer Brücke, 2 = im Tunnel. */
  bridge: Uint8Array;
  /** Linienmeter zu gleichmäßig verteilten Streckenmetern, Start und Ziel eingeschlossen. */
  along: Float64Array;
}

export interface WorldStats {
  houses: number;
  trees: number;
  /** Bytes in der Datenbank. */
  bytes: number;
  /** Rechenzeit ohne Warten auf das Netz, ms, und Dauer insgesamt, ms. */
  computeMs: number;
  totalMs: number;
  /** Anfragen an den Kartendienst und Höhenkacheln. */
  requests: number;
  tiles: number;
  /** Abstand zwischen Tour und gefahrener Linie, m: üblich und fast überall eingehalten. */
  offsets: [middle: number, most: number];
  /** Größte Abweichung der Fahrbahn vom Höhenprofil der App, m, und Zahl der Stellen mit zwei Höhen. */
  heightGap: number;
  /** Linie im Verhältnis zur Streckenlänge. */
  stretch: number;
  /** Stellen, an denen die Karte keinen passenden Weg hatte. */
  jumps: number;
  /** Anteil der Tour, an dem der Kartendienst weit und breit nichts kennt. Fehlt in älteren Welten. */
  blank?: number;
}

/** Eine neue Welt entsteht im jeweils freien Fach: Bis sie fertig ist, bleibt die alte fahrbar. */
export type Shelf = 'a' | 'b';

/** Kopf einer gespeicherten Welt. Er wird zuletzt geschrieben: Gibt es ihn, ist sie vollständig. */
export interface Head {
  id: string;
  version: number;
  /** Unter diesem Namen liegen die Blöcke. Fehlt in Welten der Fassung 1. */
  shelf?: Shelf;
  loadedAt: number;
  /** Länge der Strecke in der App, m. */
  length: number;
  loop: boolean;
  path: PathData;
  blocks: [bx: number, bz: number][];
  stats: WorldStats;
}

/** Was zum Fahren und Zeichnen einer Strecke nötig ist, echt oder erfunden. */
export type Kopf = Pick<Head, 'path' | 'length' | 'loop' | 'blocks'> & { /** Halbe Breite der Fahrbahn, wo sie überall gleich ist (erfundene Strecken), m. */ half?: number };

export const blockKey = (bx: number, bz: number): string => `${bx}/${bz}`;

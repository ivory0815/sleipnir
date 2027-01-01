import { Color, DataTexture, Group, LinearFilter, LinearMipmapLinearFilter, LinearSRGBColorSpace, Mesh, NoToneMapping, PerspectiveCamera, RGBAFormat, Scene, UnsignedShort5551Type, Vector3, WebGLRenderer, type BufferGeometry, type Material, type ShaderMaterial, type Texture } from 'three';
import { cellKey } from '../../real/geometry';
import { RealRoad } from '../../real/road';
import { BLOCK, HORIZON } from '../../real/types';
import { OpenWorld } from '../../real/worlds';
import type { CoursePoint } from '../../ride/course';
import { aheadOnRoad } from '../../ride/pacers';
import type { Route } from '../../ride/route';
import { ChaseCamera } from '../chaseCamera';
import type { GhostFrame, GhostRider } from '../ghostRider';
import type { RiderModel } from '../riderBody';
import type { Quality } from '../quality';
import type { Art, ComicBlock } from './bauer';
import { Fahrer, geist, ladeFahrer } from './fahrer';
import { createHimmel } from './himmel';
import { schriftMaterial } from './bauten';
import { LEBEN_REACH, lebenMaterial } from './leben';
import { luft, schildMaterial } from './kleinzeug';
import { randMaterial, tinteMaterial } from './linien';
import { bytesOf, geometryOf, meshOf } from './netz';
import { Schatten, WIRFT } from './schatten';
import { spuren, Tempomacher, type PacerFrame } from './tempomacher';
import { bodenMaterial, HAZE, SHIFT, shared, weltMaterial } from './stil';

export interface WorldFrame {
  /** Gesamtdistanz in m; auf Runden zählt sie weiter. */
  distance: number;
  speed: number;
  /** Kurbeldrehzahl; 0 = Beine stehen. */
  cadence: number;
  /** Leistung im Verhältnis zur FTP: Wie schwer der Fahrer aussieht. Ohne Angabe locker. */
  load?: number;
  /** Abfahrtshaltung, 0 bis 1. Ohne Angabe normal. */
  tuck?: number;
  /** Mitfahrer; null, solange es keinen gibt. */
  ghost?: GhostFrame | null;
  /** Tempomacher in der Reihenfolge ihrer Farben. */
  pacers?: readonly PacerFrame[];
}

export interface WorldInfo {
  drawCalls: number;
  triangles: number;
  pixelRatio: number;
}

/** Dahinter ist alles im Dunst verschwunden, m. */
const SIGHT = 640;
/** Näher werden Blöcke geholt, weiter weg wieder verworfen, m. Bis sie in Sicht kommen, ist auch ihr Boden gemalt. */
const LOAD = HORIZON + 250;
const DROP = LOAD + 120;
/** So viel früher als in Sichtweite wird der Boden gemalt, m. */
const EARLY = 110;
/** Umrisse auf Hoch: dasselbe Netz noch einmal, aufgeblasen. */
type Rand = 'rand' | 'lebenrand';
/** Bis hier wird gezeichnet, m. */
const REACH: Readonly<Record<Art | Rand, number>> = { leben: LEBEN_REACH, lebenrand: 45, fest: SIGHT, nah: SIGHT, weit: SIGHT, tafeln: 200, schrift: 260, tinte: 260, rand: 85, gras: 105 };
/** Näher stehen Bäume in ihrer feinen Fassung, m. Die Umrisse sind dieselben. */
const ROUND = 90;
/** Bildpunkte je m Boden nach Abstand. Weit weg sieht man den Boden so flach, dass mehr nichts brächte. */
const SHARP: readonly (readonly [away: number, points: number])[] = [[42, 32], [105, 16], [220, 8], [400, 4], [Infinity, 2]];
/** Gröber wird erst mit so viel mehr Abstand und erst, wenn ein Viertel genügt: weniger Arbeit, kein Hin und Her an der Grenze. */
const LAZY = 1.3;
/** Belegen die Bodenbilder mehr, geht Verkleinern vor, Bytes. */
const CROWDED = 140e6;
const textureBytes = (size: number): number => (size ** 2 * 2 * 4) / 3;
/** Kacheln, die zugleich beim Hintergrund bestellt sind: in der Fahrt und vor dem ersten Bild. */
const [ORDERS, FIRST_ORDERS] = [2, 6] as const;
/** Rechenzeit für neue Netze je Bild, ms. */
const BUDGET_MS = 2;
/** Fehlversuche, bis ein Block oder eine Kachel als verloren gilt. */
const TRIES = 3;
/** Ab diesem Abstand rückt der Ursprung um SHIFT nach: Weit weg von ihm wird die Grafik ungenau und zittert. */
const FAR = 4000;
/** Mehr Abstand als das zwischen zwei Bildern ist ein Sprung, keine Fahrt, m. */
const JUMP = 25;
/** Der Geist fährt links daneben, m. */
const GHOST_SIDE = -1.75;
/** Auf erfundenen Straßen fahren alle rechts der Mittellinie, m. Echte Linien liegen schon auf der richtigen Seite. */
const RIGHT = 1.5;

/** minFps: Darunter sinkt die Auflösung. finest = größte Kantenlänge der Bodenbilder, coarse = Bildpunkte je m im Verhältnis zu SHARP. */
const PRESETS = {
  niedrig: { maxPixelRatio: 1, minFps: 45, finest: 512, anisotropy: 2, coarse: 0.5 },
  mittel: { maxPixelRatio: 1.6, minFps: 50, finest: 768, anisotropy: 4, coarse: 1 },
  hoch: { maxPixelRatio: 2, minFps: 38, finest: 1024, anisotropy: 8, coarse: 1 },
} as const satisfies Record<Quality, unknown>;

interface Tile {
  mesh: Mesh<BufferGeometry, ShaderMaterial>;
  /** Lage im Block, wie der Hintergrund sie kennt. */
  x: number;
  z: number;
  side: number;
  /** Kantenlänge der Textur, 0 = noch keine. */
  size: number;
  ordered: boolean;
  tries: number;
}
interface Thing { mesh: Mesh; reach: number; /** Fassung eines Baums. */ look: 'nah' | 'weit' | null }
interface Live { bx: number; bz: number; group: Group; things: Thing[]; tiles: Tile[]; bytes: number }

/** Eine geöffnete Tour mit allem, was am Start zu sehen ist. */
export interface Offen { world: OpenWorld; road: RealRoad; first: ComicBlock[]; /** null = nicht ladbar: Die Fahrt läuft ohne sichtbaren Fahrer. */ model: RiderModel | null; /** Die echte Strecke ist geladen, ließ sich aber nicht öffnen. */ broken?: true }

const blockAway = (bx: number, bz: number, x: number, z: number): number => Math.hypot(Math.max(0, bx * BLOCK - x, x - (bx + 1) * BLOCK), Math.max(0, bz * BLOCK - z, z - (bz + 1) * BLOCK));

/**
 * Öffnet eine Strecke: die echte, wenn sie geladen ist, sonst ihre erfundene Landschaft. Lässt sich die echte nicht zeigen, gilt
 * die erfundene; real sagt, was es wurde, und note den Grund. Wirft, wenn dieser Browser keine von beiden zeigen kann.
 */
export async function openComic(course: Route, stufe: Quality, start: number, progress: (share: number) => void, note: (text: string) => void): Promise<Offen> {
  const world = await OpenWorld.open(course, stufe);
  if (world.problem) note(`Echte Strecke nicht lesbar: ${world.problem}`);
  try {
    return await load(world, course, start, progress, note);
  } catch (error) {
    if (!world.real) throw error;
    note(`Echte Strecke geht nicht: ${error instanceof Error ? error.message : String(error)}`);
    return { ...(await load(await OpenWorld.open(course, stufe, true), course, start, progress, note)), broken: true };
  }
}

async function load(world: OpenWorld, course: Route, start: number, progress: (share: number) => void, note: (text: string) => void): Promise<Offen> {
  try {
    const { head } = world;
    const road = new RealRoad(head.path, head.length, head.loop, course);
    const { x, z } = road.at(start);
    const near = head.blocks.filter(([bx, bz]) => blockAway(bx, bz, x, z) < LOAD);
    let done = 0;
    const [model, ...first] = await Promise.all([ladeFahrer().catch((error: unknown) => (note(`Fahrer nicht geladen: ${error instanceof Error ? error.message : String(error)}`), null)), ...near.map(async ([bx, bz]) => {
      const { result, problem } = await world.block(bx, bz);
      if (!result) throw new Error(`Ein Block am Start fehlt: ${problem ?? 'unbekannt'}`);
      progress(++done / near.length);
      return result;
    })]);
    return { world, road, first, model };
  } catch (error) {
    world.close();
    throw error;
  }
}

/** Die Welt der Fahrt, echt oder erfunden. Nur was um den Fahrer liegt, ist im Speicher; alles entsteht im Hintergrund (bauer.ts). */
export class ComicWorld {
  readonly renderer: WebGLRenderer;
  readonly minFps: number;
  private readonly scene = new Scene();
  private readonly camera = new PerspectiveCamera(47, 1, 0.3, 4000);
  private readonly chase = new ChaseCamera(this.camera);
  private readonly schatten: Schatten | null;
  private readonly sky: ReturnType<typeof createHimmel>;
  private readonly fahrer: Fahrer | null;
  private readonly ghost: GhostRider | null;
  private readonly pacers: readonly Tempomacher[];
  private readonly materials: Readonly<Record<Art | Rand, Material>>;
  private readonly preset: (typeof PRESETS)[Quality];
  private readonly world: OpenWorld;
  private readonly road: RealRoad;
  private readonly live = new Map<number, Live>();
  /** Angefragt, noch nicht da: Zahl der Versuche. Infinity = verloren. */
  private readonly asked = new Map<number, number>();
  private readonly existing: ReadonlySet<number>;
  private readonly work: { key: number; step: () => void }[] = [];
  /** Fertige Bodenbilder, die noch zur Grafikeinheit müssen. */
  private readonly painted: { live: Live; tile: Tile; size: number; pixels: Uint16Array<ArrayBuffer> }[] = [];
  private orders = 0;
  /** Belegt von Bodenbildern, Bytes. */
  private ground = 0;
  /** Je Punkt der Linie: liegt im Schatten? */
  private readonly shade: Uint8Array;
  /** Hier liegt der Ursprung der gezeichneten Welt, in m ab dem Start. */
  private readonly origin = { x: 0, z: 0 };
  private here = { x: 0, z: 0 };
  private last = NaN;
  private closed = false;
  /** So weit rechts der Linie fährt der Fahrer, m. */
  private readonly right: number;

  constructor(canvas: HTMLCanvasElement, private readonly course: Route, stufe: Quality, heightCm: number, { world, road, first, model }: Offen, start: number, withGhost: boolean, private readonly note: (text: string) => void, /** Farbe je Tempomacher. */ pacers: readonly string[] = []) {
    this.world = world;
    this.road = road;
    this.preset = PRESETS[stufe];
    this.minFps = this.preset.minFps;
    const hoch = stufe === 'hoch';
    this.renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, this.preset.maxPixelRatio));
    this.renderer.toneMapping = NoToneMapping;
    this.renderer.outputColorSpace = LinearSRGBColorSpace;
    this.renderer.setClearColor(new Color(...HAZE), 1);
    // Von Hand zurückgesetzt, damit die Zähler auch die Schattenkarten enthalten.
    this.renderer.info.autoReset = false;
    this.schatten = hoch ? new Schatten() : null;
    this.sky = createHimmel(hoch);
    const solid = weltMaterial(this.schatten);
    this.materials = { fest: solid, nah: solid, weit: solid, gras: weltMaterial(this.schatten, REACH.gras), tinte: tinteMaterial(), rand: randMaterial(), tafeln: schildMaterial(this.schatten), schrift: schriftMaterial(), leben: lebenMaterial(), lebenrand: lebenMaterial(true) };
    this.fahrer = model && new Fahrer(model, heightCm, this.schatten);
    this.ghost = model && withGhost ? geist(course, heightCm, model, GHOST_SIDE + (world.real ? 0 : RIGHT)) : null;
    this.pacers = model ? pacers.map((color) => new Tempomacher(course, heightCm, model, color, this.schatten)) : [];
    this.scene.add(this.sky.group, this.warmUp(), ...this.pacers.map(({ group }) => group));
    if (this.fahrer) this.scene.add(this.fahrer.group);
    if (this.ghost) this.scene.add(this.ghost.group);
    if (hoch) this.scene.add(luft());
    this.right = world.real ? 0 : RIGHT;
    this.existing = new Set(world.head.blocks.map(([bx, bz]) => cellKey(bx, bz)));
    this.shade = new Uint8Array(world.head.path.xs.length);
    this.centre(road.at(start));
    this.here = road.at(start);
    for (const block of first) this.enter(block);
    this.run(Infinity);
    this.update(0, { distance: start, speed: 0, cadence: 0 });
    this.renderer.compile(this.scene, this.camera);
  }

  /** Lage zu einem Streckenmeter in der gezeichneten Welt. */
  at(distance: number): CoursePoint {
    return this.toOrigin(this.road.at(distance));
  }

  /** Von der Linie auf die Spur des Fahrers. */
  private beside(point: CoursePoint): CoursePoint {
    point.x -= point.dirZ * this.right;
    point.z += point.dirX * this.right;
    return point;
  }

  private toOrigin(point: CoursePoint): CoursePoint {
    point.x -= this.origin.x;
    point.z -= this.origin.z;
    return point;
  }

  /** Malt den Boden in Sichtweite, bevor die Fahrt beginnt. alive = false bricht ab. */
  async prepare(progress: (share: number) => void, alive: () => boolean): Promise<void> {
    /** Kacheln in Sicht, die noch gar kein oder ein gröberes Bild haben. */
    const open = (): number => {
      let count = 0;
      for (const live of this.live.values()) for (const tile of live.tiles) if (tile.tries < TRIES && this.awayFrom(live, tile) < SIGHT && tile.size < this.wanted(this.awayFrom(live, tile), tile.side)) count++;
      return count;
    };
    for (let left = open(), all = Math.max(1, left); left > 0 && alive() && !this.renderer.getContext().isContextLost(); left = open()) {
      progress(1 - left / all);
      this.order(FIRST_ORDERS);
      this.show(Infinity);
      await new Promise((resolve) => setTimeout(resolve, 8));
    }
  }

  resize(width: number, height: number): void {
    if (width === 0 || height === 0) return;
    this.renderer.setSize(width, height, false);
    shared.view.value.set(width, height);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
  }

  setPixelRatio(ratio: number): void {
    this.renderer.setPixelRatio(ratio);
  }

  update(seconds: number, { distance, speed, cadence, load = 0.5, tuck = 0, ghost = null, pacers = [] }: WorldFrame): void {
    const jumped = !(Math.abs(distance - this.last) < JUMP);
    this.last = distance;
    shared.time.value += seconds;
    this.advance(distance);
    const { sunOnRider } = shared;
    const goal = this.shade[this.road.indexAt(distance)] ? 0 : 1;
    sunOnRider.value = jumped ? goal : sunOnRider.value + Math.max(-0.2, Math.min(0.2, goal - sunOnRider.value));
    const { x, z, height } = this.beside(this.at(distance));
    shared.rider.value.set(x, height, z);
    this.fahrer?.update(seconds, this, this.course, distance, this.right, { cadence, speed, load, tuck }, jumped);
    this.ghost?.update(seconds, this, distance, ghost);
    const ahead = pacers.map((pacer) => aheadOnRoad(this.course, pacer.distance, distance));
    const lanes = spuren(ahead);
    this.pacers.forEach((rider, index) => {
      const place = distance + (ahead[index] ?? 0);
      rider.update(seconds, this, place, ahead[index] ?? NaN, this.right + (lanes[index] ?? 0), pacers[index], this.shade[this.road.indexAt(place)] ? 0 : 1);
    });
    const view = this.road.from(distance);
    this.chase.update(seconds, { at: (place) => this.beside(this.toOrigin(view.at(place))) }, distance, speed, this.fahrer?.rider.lean ?? 0, jumped, tuck);
    this.camera.updateMatrixWorld();
    this.sky.group.position.copy(this.camera.position);
    this.sky.clouds.rotation.y += seconds * (this.schatten ? 0.006 : 0.0025);
    this.look();
  }

  render(): void {
    this.renderer.info.reset();
    if (this.schatten) {
      const { x, z, height, dirX, dirZ } = this.beside(this.at(this.last));
      this.schatten.render(this.renderer, this.scene, shared.sun.value, new Vector3(x, height, z), dirX, dirZ);
    }
    this.renderer.render(this.scene, this.camera);
  }

  info(): WorldInfo {
    const { calls, triangles } = this.renderer.info.render;
    return { drawCalls: calls, triangles, pixelRatio: this.renderer.getPixelRatio() };
  }

  /** Belegter Grafikspeicher in MB, für Prüfungen: Bodenbilder und Netze. open = noch ohne Bild, obwohl in Sicht. */
  memory(): { blocks: number; ground: number; meshes: number; open: number } {
    let [meshes, open] = [0, 0];
    for (const live of this.live.values()) {
      meshes += live.bytes;
      for (const tile of live.tiles) {
        if (tile.size === 0 && this.awayFrom(live, tile) < SIGHT) open++;
      }
    }
    return { blocks: this.live.size, ground: Math.round(this.ground / 1e6), meshes: Math.round(meshes / 1e6), open };
  }

  dispose(): void {
    this.closed = true;
    this.world.close();
    this.work.length = this.painted.length = 0;
    for (const live of [...this.live.values()]) this.leave(live);
    this.scene.traverse((object) => { if (object instanceof Mesh) (object.geometry as BufferGeometry).dispose(); });
    for (const material of Object.values(this.materials)) {
      ((material as ShaderMaterial).uniforms.map?.value as Texture | undefined)?.dispose();
      material.dispose();
    }
    this.fahrer?.dispose();
    this.ghost?.dispose();
    for (const rider of this.pacers) rider.dispose();
    this.schatten?.dispose();
    this.renderer.dispose();
    // iOS erlaubt nur wenige WebGL-Kontexte gleichzeitig.
    this.renderer.forceContextLoss();
  }

  /** Holt und verwirft Blöcke um den Fahrer. */
  private advance(distance: number): void {
    this.here = this.road.at(distance);
    const { here: { x, z }, origin } = this;
    if (Math.max(Math.abs(x - origin.x), Math.abs(z - origin.z)) > FAR) {
      this.centre(this.here);
      for (const live of this.live.values()) this.place(live);
      this.schatten?.shift();
    }
    for (const live of [...this.live.values()]) if (blockAway(live.bx, live.bz, x, z) > DROP) this.leave(live);
    for (let bx = Math.floor((x - LOAD) / BLOCK); bx <= (x + LOAD) / BLOCK; bx++) {
      for (let bz = Math.floor((z - LOAD) / BLOCK); bz <= (z + LOAD) / BLOCK; bz++) {
        const key = cellKey(bx, bz);
        if (this.existing.has(key) && !this.live.has(key) && !this.asked.has(key) && blockAway(bx, bz, x, z) < LOAD) void this.ask(bx, bz, 1);
      }
    }
    this.run(BUDGET_MS);
    this.order(ORDERS);
    this.show(1);
  }

  /** Was von hier aus zu sehen ist. */
  private look(): void {
    const { position } = this.camera;
    for (const { group, things, tiles } of this.live.values()) {
      const [dx, dz] = [group.position.x - position.x, group.position.z - position.z];
      const away = ({ geometry }: Mesh): number => { const { center, radius } = geometry.boundingSphere!; return Math.hypot(center.x + dx, center.z + dz) - radius; };
      for (const { mesh, reach, look } of things) {
        const far = away(mesh);
        mesh.visible = far < reach;
        // Die grobe Fassung wirft den Schatten auch dann, wenn die feine zu sehen ist: Unsichtbar ist sie nur für die Kamera.
        if (look && (look === 'nah') === (far < ROUND)) mesh.layers.enable(0);
        else if (look) mesh.layers.disable(0);
      }
      for (const { mesh, size } of tiles) mesh.visible = size > 0 && away(mesh) < SIGHT;
    }
  }

  /** Abstand der Kachel zum Fahrer. */
  private awayFrom({ bx, bz }: Live, { x, z, side }: Tile): number {
    const [u, v] = [this.here.x - bx * BLOCK - x, this.here.z - bz * BLOCK - z];
    return Math.hypot(Math.max(0, -u, u - side), Math.max(0, -v, v - side));
  }

  /** So groß soll die Textur einer Kachel sein. Große liegen nie direkt am Weg. */
  private wanted(away: number, side: number): number {
    const points = SHARP.find(([range]) => away < range)![1];
    return Math.min(side < 64 ? this.preset.finest : 512, Math.max(64, points * side * this.preset.coarse));
  }

  /** Bestellt Bodenbilder, die nächsten zuerst. Zu feine hinter dem Fahrer kommen dran, wenn sonst nichts fehlt oder der Platz knapp wird. */
  private order(most: number): void {
    while (this.orders < most) {
      let best: { live: Live; tile: Tile; size: number; turn: number } | null = null;
      const crowded = this.ground > CROWDED;
      for (const live of this.live.values()) {
        for (const tile of live.tiles) {
          if (tile.ordered || tile.tries >= TRIES) continue;
          const away = this.awayFrom(live, tile);
          if (away > SIGHT + EARLY) continue;
          const size = this.wanted(away, tile.side);
          const finer = size > tile.size;
          if (!finer && this.wanted(away / LAZY, tile.side) > tile.size / 4) continue;
          const turn = finer ? away : away + (crowded ? -1e4 : 1e4);
          if (!best || turn < best.turn) best = { live, tile, size, turn };
        }
      }
      if (!best) return;
      const { live, tile, size } = best;
      const { x, z, side } = tile;
      tile.ordered = true;
      this.orders++;
      void this.world.tile({ bx: live.bx, bz: live.bz, x, z, side, size }).then(({ result, problem }) => {
        this.orders--;
        if (this.closed) return;
        if (result) this.painted.push({ live, tile, size, pixels: result });
        else {
          tile.ordered = false;
          if (++tile.tries === TRIES) this.note(`Ein Stück Boden fehlt: ${problem ?? 'unbekannt'}`);
        }
      });
    }
  }

  /** Bringt fertige Bodenbilder zur Grafikeinheit. */
  private show(most: number): void {
    for (let i = 0; i < most; i++) {
      const next = this.painted.shift();
      if (!next) return;
      const { live, tile, size, pixels } = next;
      // Inzwischen vorbeigefahren
      if (this.live.get(cellKey(live.bx, live.bz)) !== live) continue;
      const texture = new DataTexture(pixels, size, size, RGBAFormat, UnsignedShort5551Type);
      texture.magFilter = LinearFilter;
      texture.minFilter = LinearMipmapLinearFilter;
      texture.generateMipmaps = true;
      texture.anisotropy = this.preset.anisotropy;
      texture.needsUpdate = true;
      this.renderer.initTexture(texture);
      // Liegt jetzt im Grafikspeicher.
      (texture.image as { data: unknown }).data = null;
      const { map } = tile.mesh.material.uniforms;
      (map!.value as Texture | null)?.dispose();
      map!.value = texture;
      this.ground += textureBytes(size) - textureBytes(tile.size);
      tile.size = size;
      tile.ordered = false;
    }
  }

  private async ask(bx: number, bz: number, tries: number): Promise<void> {
    const key = cellKey(bx, bz);
    this.asked.set(key, tries);
    const { result, problem } = await this.world.block(bx, bz);
    if (this.closed) return;
    if (result) {
      if (blockAway(bx, bz, this.here.x, this.here.z) > DROP) this.asked.delete(key);
      else this.enter(result);
    } else if (tries < TRIES) void this.ask(bx, bz, tries + 1);
    else {
      this.asked.set(key, Infinity);
      this.note(`Ein Block der Strecke fehlt: ${problem ?? 'unbekannt'}`);
    }
  }

  /** Nimmt einen Block auf, in kleinen Schritten, damit kein Bild stockt. */
  private enter({ bx, bz, netze, kacheln, schatten }: ComicBlock): void {
    const key = cellKey(bx, bz);
    const live: Live = { bx, bz, group: new Group(), things: [], tiles: [], bytes: 0 };
    live.group.matrixAutoUpdate = false;
    this.place(live);
    this.asked.delete(key);
    this.live.set(key, live);
    this.scene.add(live.group);
    for (const index of schatten) this.shade[index] = 1;
    const later = (step: () => void): void => void this.work.push({ key, step });
    for (const { x, z, side, netz } of kacheln) {
      later(() => {
        const mesh = meshOf(geometryOf(netz), bodenMaterial(null, new Vector3(x, z, side), this.schatten)) as Tile['mesh'];
        mesh.visible = false;
        live.tiles.push({ mesh, x, z, side, size: 0, ordered: false, tries: 0 });
        live.bytes += bytesOf(netz);
        live.group.add(mesh);
      });
    }
    for (const { art, netz } of netze) {
      later(() => {
        const geometry = geometryOf(netz);
        const add = (name: Art | Rand): Mesh => {
          const mesh = meshOf(geometry, this.materials[name]);
          mesh.visible = false;
          live.things.push({ mesh, reach: REACH[name], look: name === 'nah' || name === 'weit' ? name : null });
          live.group.add(mesh);
          return mesh;
        };
        const mesh = add(art);
        live.bytes += bytesOf(netz);
        if (!this.schatten) return;
        if (art === 'fest' || art === 'weit' || art === 'tafeln') mesh.layers.enable(WIRFT);
        if (art === 'nah') add('rand');
        if (art === 'leben') add('lebenrand');
      });
    }
  }

  private leave(live: Live): void {
    const key = cellKey(live.bx, live.bz);
    this.live.delete(key);
    for (let index = this.work.length - 1; index >= 0; index--) if (this.work[index]!.key === key) this.work.splice(index, 1);
    this.scene.remove(live.group);
    for (const { mesh } of live.things) mesh.geometry.dispose();
    for (const { mesh, size } of live.tiles) {
      this.ground -= textureBytes(size);
      mesh.geometry.dispose();
      (mesh.material.uniforms.map!.value as Texture | null)?.dispose();
      mesh.material.dispose();
    }
  }

  /** Arbeitet Anstehendes ab, mindestens einen Schritt. */
  private run(budget: number): void {
    const until = performance.now() + budget;
    for (let next = this.work.shift(); next; next = performance.now() < until ? this.work.shift() : undefined) next.step();
  }

  /** Ursprung auf ein Vielfaches von SHIFT in der Nähe. */
  private centre({ x, z }: { x: number; z: number }): void {
    this.origin.x = Math.round(x / SHIFT) * SHIFT;
    this.origin.z = Math.round(z / SHIFT) * SHIFT;
  }

  private place({ group, bx, bz }: Live): void {
    group.position.set(bx * BLOCK - this.origin.x, 0, bz * BLOCK - this.origin.z);
    group.updateMatrix();
    group.updateMatrixWorld(true);
  }

  /** Unsichtbare Vertreter: Alle Shader sind schon beim Start übersetzt, auch die von Dingen, die erst später kommen. */
  private warmUp(): Group {
    const group = new Group();
    const { geometry } = this.sky.clouds;
    for (const material of [...new Set(Object.values(this.materials)), bodenMaterial(null, new Vector3(0, 0, 1), this.schatten)]) group.add(new Mesh(geometry, material));
    group.visible = false;
    return group;
  }
}

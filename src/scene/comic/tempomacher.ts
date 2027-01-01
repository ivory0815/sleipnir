import { BufferAttribute, BufferGeometry, Color, Group, Mesh, SkinnedMesh, SRGBColorSpace, type ShaderMaterial } from 'three';
import { smooth } from '../../ride/draft';
import type { CoursePoint } from '../../ride/course';
import type { Route } from '../../ride/route';
import { HEAD } from '../figure';
import { createMotion } from '../moving';
import { Rider } from '../rider';
import { RiderBody, type RiderModel } from '../riderBody';
import { RiderShade } from '../riderShade';
import type { Schatten } from './schatten';
import { SHADE } from './sonne';
import { fahrerMaterial, shared, speichenMaterial, vec3 } from './stil';

export interface PacerFrame {
  /** Gesamtdistanz, m. */
  distance: number;
  speed: number;
  /** Leistung im Verhältnis zur eigenen FTP: Wie schwer er aussieht. */
  load: number;
}

/** So viel weiter links fährt, wer neben einem anderen ist, m. Drei nebeneinander bleiben so auf der Straße. */
const LANE = 0.85;
/** Bis zu diesem Abstand ganz daneben, ab dem zweiten hintereinander, m. */
const [BESIDE, IN_LINE] = [1.6, 3.2] as const;
/** Hinter der Kamera und in der Ferne wird nichts gezeichnet, m vor dem Fahrer. */
const [BEHIND, FAR] = [-6, 420] as const;
/** Weiter weg wird der Rand dünner und fällt weg, bevor er feiner als ein Bildpunkt ist: Er kostet so viele Dreiecke wie der Fahrer. */
const [RIM_FULL, RIM_REACH] = [9, 16] as const;
/** Rand um Rad und Körper, m. */
const [BIKE_RIM, SKIN_RIM] = [0.005, 0.009] as const;
/** Weiter weg ist der Schatten nur noch ein Strich, m. */
const SHADE_REACH = 70;
/** Größere Schritte zwischen zwei Bildern sind ein Sprung, m. */
const JUMP = 25;

/**
 * Seitlicher Ort je Tempomacher gegenüber dem Fahrer, rechts positiv. ahead = Abstände voraus. Vorn fahren sie in seiner
 * Spur; kommt man sich nahe, wird links überholt, und hinter ihm bleiben sie links, sonst führen sie durch die Kamera.
 */
export function spuren(ahead: readonly number[]): number[] {
  return ahead.map((own, index) => {
    const near = (gap: number): number => 1 - smooth(BESIDE, IN_LINE, Math.abs(gap));
    let lanes = own < 0 ? 1 : near(own);
    for (const other of ahead.slice(0, index)) lanes += near(own - other);
    return -lanes * LANE;
  });
}

const [SKIN, SHORTS, WHITE] = [new Color(0.62, 0.34, 0.2), new Color(0.03, 0.035, 0.07), new Color(0.9, 0.9, 0.85)];
const [FOOT_LEFT, FOOT_RIGHT] = [20, 21] as const;

/** Dasselbe Netz mit eigenen Farben je Ecke. paint bekommt die Helligkeit der Vorlage und ändert target, wo es etwas zu färben gibt. */
function painted(source: BufferGeometry, paint: (target: Color, index: number) => void): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setIndex(source.index);
  for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
  const old = source.getAttribute('color');
  const colors = new Float32Array(old.count * 3);
  const color = new Color();
  for (let index = 0; index < old.count; index++) {
    color.setRGB(old.getX(index), old.getY(index), old.getZ(index));
    paint(color, index);
    color.toArray(colors, index * 3);
  }
  return geometry.setAttribute('color', new BufferAttribute(colors, 3));
}

/** Trikot, Helm und Rahmen in der eigenen Farbe. Das einfache Netz des Geists kennt nur Helligkeiten: Jede steht für einen Stoff. */
function dressed({ geometry, inverses, frame, crank }: RiderBody, paint: Color): RiderBody {
  const joints = geometry.getAttribute('skinIndex');
  const body = painted(geometry, (color, index) => {
    const joint = joints.getX(index);
    const { r: grey } = color;
    if (joint === FOOT_LEFT || joint === FOOT_RIGHT) return;
    if (joint === HEAD) {
      if (grey > 0.75) color.copy(paint).lerp(WHITE, 0.06);
      else if (grey > 0.5) color.copy(SKIN);
    } else if (grey > 0.65) color.copy(WHITE);
    else if (grey > 0.45) color.copy(SKIN);
    else if (grey > 0.2) color.copy(paint);
    else color.copy(SHORTS);
  });
  // Am Rahmen ist nur der Lack blaugrün.
  const bike = painted(frame, (color) => { if (color.g > 0.06 && color.r < color.g * 0.6) color.copy(paint); });
  return new RiderBody(body, inverses, bike, crank);
}


/** Virtueller Mitfahrer als Comic-Figur: dieselbe Bewegung wie der eigene Fahrer, einfacheres Netz, eigene Farbe. */
export class Tempomacher {
  readonly group = new Group();
  private readonly rider: Rider;
  private readonly body: RiderBody;
  private readonly shade: RiderShade;
  private readonly materials: ShaderMaterial[];
  private readonly rims: Mesh[] = [];
  private readonly sun = { value: 1 };
  private placed = NaN;

  constructor(private readonly course: Route, heightCm: number, { ghost }: RiderModel, color: string, hoch: Schatten | null) {
    this.body = dressed(ghost, new Color().setStyle(color, SRGBColorSpace));
    const motion = createMotion();
    const [look, moving, bikeRim, skinRim] = (this.materials = [fahrerMaterial(null, 0, hoch, null, this.sun), speichenMaterial(motion), fahrerMaterial(null, BIKE_RIM, null, null, this.sun), fahrerMaterial(null, SKIN_RIM, null, null, this.sun)]) as [ShaderMaterial, ShaderMaterial, ShaderMaterial, ShaderMaterial];
    this.rider = new Rider(heightCm, { gloss: look, moving, body: look }, this.body, motion);
    const drawn: Mesh[] = [];
    this.rider.group.traverse((item) => { if (item instanceof Mesh && item.material === look) drawn.push(item); });
    for (const item of drawn) {
      let rim: Mesh;
      if (item instanceof SkinnedMesh) {
        const skin = new SkinnedMesh(item.geometry, skinRim);
        skin.bind(item.skeleton, item.bindMatrix);
        skin.frustumCulled = false;
        rim = skin;
      } else rim = new Mesh(item.geometry, bikeRim);
      item.add(rim);
      this.rims.push(rim);
    }
    this.shade = new RiderShade(shared.sun.value, this.sun, vec3(SHADE), heightCm / 180);
    this.group.add(this.rider.group, this.shade.mesh);
    this.group.visible = false;
  }

  /** place = Streckenmeter im Bild, side = Meter rechts der Linie, sunny: 1 = in der Sonne. Ohne frame unsichtbar. */
  update(seconds: number, road: { at(distance: number): CoursePoint }, place: number, ahead: number, side: number, frame: PacerFrame | undefined, sunny: number): void {
    this.group.visible = frame !== undefined && ahead > BEHIND && ahead < FAR;
    if (!frame || !this.group.visible) return;
    const jumped = !(Math.abs(place - this.placed) < JUMP);
    this.placed = place;
    this.sun.value = jumped ? sunny : this.sun.value + Math.max(-0.2, Math.min(0.2, sunny - this.sun.value));
    const edge = 1 - smooth(RIM_FULL, RIM_REACH, Math.abs(ahead));
    for (const rim of this.rims) rim.visible = edge > 0;
    this.materials[2]!.uniforms['rim']!.value = BIKE_RIM * edge;
    this.materials[3]!.uniforms['rim']!.value = SKIN_RIM * edge;
    const { speed, load } = frame;
    // Er tritt immer, am Berg langsamer. Die Trittfrequenz ist erfunden.
    this.rider.ride(seconds, road, this.course, place, side, { cadence: speed < 0.3 ? 0 : Math.min(92, 58 + speed * 4), speed, load }, jumped);
    this.shade.mesh.visible = Math.abs(ahead) < SHADE_REACH;
    if (this.shade.mesh.visible) this.shade.update(this.rider);
  }

  /** Lage und Haut der Netze gehören der Welt, eigen sind nur die Farben. */
  dispose(): void {
    this.rider.dispose();
    this.shade.dispose();
    this.body.geometry.dispose();
    this.body.frame.dispose();
    for (const material of this.materials) material.dispose();
  }
}

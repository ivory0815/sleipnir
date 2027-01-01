import { Group, Mesh, Object3D, Vector3, type Material } from 'three';
import type { CoursePoint } from '../ride/course';
import type { Route } from '../ride/route';
import { BOTTOM_BRACKET, chainLine, CRANK, FRONT_HUB, REAR_HUB, TEETH, WHEEL_RADIUS } from './bike';
import { Figure } from './figure';
import type { RiderBody } from './riderBody';
import { CrankMotion, Spring, Stance } from './motion';
import { createMotion, createMoving, type Motion } from './moving';
import { RIDER } from './tailor';

export { FRONT_HUB, REAR_HUB } from './bike';

/** Knöchel über und hinter der Pedalachse, im Schuh gemessen. */
const ANKLE_UP = 0.1;
const ANKLE_BACK = 0.115;
/** Mitte der Hüftgelenke im Sattel und im Wiegetritt. */
const SEATED = { y: 1.085, z: -0.255 };
const STANDING = { y: 1.112, z: -0.045 };
/** Handgelenk außen auf dem Griff. */
const GRIP = new Vector3(0.226, 0.988, 0.41);
/** So lange verwischt eine Aufnahme, s. */
const EXPOSURE = 1 / 90;
/** Weiter legt er sich nicht in die Kurve (25°), rad. */
const MAX_LEAN = 0.44;
/** So viel früher legt er sich hinein, wie die Feder nachhinkt, s: Er liegt richtig, wenn die Kurve da ist. */
const LEAN_PACE = 5.5;
const LEAN_LEAD = 2 / LEAN_PACE;
const TURN = Math.PI * 2;

const mix = (from: number, to: number, share: number): number => from + (to - from) * share;
const clamp = (value: number, limit: number): number => Math.max(-limit, Math.min(limit, value));

/** Werkstoffe: Rad, Bewegtes (moving.ts), Körper samt Kleidung. */
export type RiderMaterials = Readonly<Record<'gloss' | 'moving' | 'body', Material>>;

export interface RiderFrame {
  /** Gemessene Trittfrequenz, U/min. Darf springen. */
  cadence: number;
  speed: number;
  /** Leistung im Verhältnis zur FTP. */
  load: number;
  /** Abfahrtshaltung: 0 = normal, 1 = ganz geduckt. Ohne Angabe normal. */
  tuck?: number;
}

/** Kurvenlage im Gleichgewicht, rad. bend = Richtungsänderung je Meter. Läuft weich in die Grenze. */
export function leanFor(bend: number, speed: number): number {
  return MAX_LEAN * Math.tanh(Math.atan((bend * speed * speed) / 9.81) / MAX_LEAN);
}

/** Richtungsänderung zwischen zwei Punkten der Straße, links positiv, rad. */
export function headingChange(from: CoursePoint, to: CoursePoint): number {
  return Math.asin(clamp(from.dirZ * to.dirX - from.dirX * to.dirZ, 1));
}

/** Fahrer auf Rad. */
export class Rider {
  readonly group = new Group();
  /** Kippt im Wiegetritt um die Aufstandslinie der Reifen. */
  readonly bike = new Group();
  readonly figure: Figure;
  private readonly crankMesh: Mesh;
  /** Rechts, links. Nur Träger der Lage: Der Schuh steckt im Körper. */
  private readonly shoes = [new Object3D(), new Object3D()] as const;
  private readonly scale: number;

  private readonly crank = new CrankMotion();
  private readonly stance = new Stance();
  /** Wie schwer er tritt, 0 bis etwa 1,5. */
  private readonly push = new Spring(1.6);
  private readonly tilt = new Spring(LEAN_PACE);
  /** Folgt der Abfahrtshaltung. Beim eigenen Fahrer ist sie schon weich, beim Geist springt sie. */
  private readonly crouch = new Spring(3);
  private readonly gaze = new Spring(2.6);
  private breath = 0;

  private readonly to = new Vector3();
  private readonly pole = new Vector3();
  private readonly aim = new Vector3();
  private readonly palm = new Vector3();

  constructor(heightCm: number, { gloss, moving, body: skin }: RiderMaterials, body: RiderBody, private readonly motion: Motion = createMotion()) {
    this.scale = heightCm / 180;
    this.group.scale.setScalar(this.scale);
    this.group.rotation.order = 'YXZ';
    const { bike, group } = this;
    // Alles am Körper ist ein Netz, Rücklicht und Rahmen auch: vier Zeichenaufrufe.
    this.crankMesh = new Mesh(body.crank, gloss);
    this.crankMesh.position.copy(BOTTOM_BRACKET);
    bike.add(new Mesh(body.frame, gloss), this.crankMesh, new Mesh(createMoving([REAR_HUB, FRONT_HUB], chainLine()), moving));
    this.figure = new Figure(body.geometry, skin, RIDER);
    for (const [index, inverse] of body.inverses.entries()) this.figure.mesh.skeleton.boneInverses[index]!.copy(inverse);
    group.add(bike, this.figure.mesh);
    this.pose();
  }

  /** 0 = sitzt, 1 = steht im Wiegetritt. */
  get standing(): number {
    return this.stance.value;
  }

  /** Kurvenlage, rad. */
  get lean(): number {
    return this.tilt.value;
  }

  /** Fährt an der Stelle place, side Meter rechts der Mitte. snap = ohne Nachziehen, nach einem Sprung. */
  ride(seconds: number, road: { at(distance: number): CoursePoint }, course: Route, place: number, side: number, frame: RiderFrame, snap = false): void {
    const { group, tilt, gaze } = this;
    const { speed } = frame;
    const here = road.at(place);
    const grade = course.gradeAt(place);
    // Kurvenlage aus der Richtungsänderung auf 8 m; +x liegt links der Fahrtrichtung.
    const bend = place + speed * LEAN_LEAD;
    const lean = leanFor(headingChange(road.at(bend - 4), road.at(bend + 4)) / 8, speed);
    // Der Blick ist schon dort, wo die Straße in anderthalb Sekunden hinführt.
    const look = clamp(headingChange(here, road.at(place + 6 + speed * 1.5)) * 0.75, 0.5);
    if (snap) {
      tilt.snap(lean);
      gaze.snap(look);
      this.crouch.snap(frame.tuck ?? 0);
    }
    tilt.follow(lean, seconds);
    gaze.follow(look, seconds);
    this.update(seconds, frame, grade);
    group.position.set(here.x - here.dirZ * side, here.height + 0.02, here.z + here.dirX * side);
    group.rotation.set(-Math.atan(grade), Math.atan2(here.dirX, here.dirZ), -tilt.value);
  }

  /** Bewegung am Ort. */
  update(seconds: number, { cadence, speed, load, tuck = 0 }: RiderFrame, grade = 0): void {
    const { crank, motion } = this;
    crank.update(seconds, cadence);
    this.stance.update(seconds, load, grade, cadence);
    this.crouch.follow(tuck, seconds);
    this.push.follow(cadence > 0 ? Math.min(1.5, load) : 0, seconds);
    this.breath = (this.breath + seconds * (1.5 + Math.max(0, this.push.value) * 2.1)) % TURN;

    const spin = speed / (WHEEL_RADIUS * this.scale);
    motion.wheelTurn.value = (motion.wheelTurn.value + spin * seconds) % TURN;
    motion.wheelBlur.value = spin * EXPOSURE;
    // Gliederpaare je Radiant der Kurbel. Oben läuft die Kette nach vorn, gegen die Richtung von chainLine().
    const links = TEETH / 2 / TURN;
    motion.chainShift.value = -((crank.angle * links) % 1);
    motion.chainBlur.value = crank.rate * links * EXPOSURE;
    this.pose();
  }

  dispose(): void {
    this.figure.dispose();
  }

  /** Punkt des Rads nach dem Kippen. */
  private onBike(target: Vector3, roll: number): Vector3 {
    const { x, y } = target;
    const [sin, cos] = [Math.sin(roll), Math.cos(roll)];
    return target.set(x * cos - y * sin, x * sin + y * cos, target.z);
  }

  /** Lage von Schuh und Knöchel auf einer Seite; Ergebnis in to. Liefert die Neigung des Fußes. */
  private placeShoe(index: number, inset: number, roll: number, work: number): number {
    const { to, crank: { angle } } = this;
    const stand = this.standing;
    const side = index ? 1 : -1;
    const shoe = this.shoes[index]!;
    // Gleiche Drehung wie die Kurbel, der Arm zeigt nach side * y.
    const [forward, up] = [side * Math.sin(angle), side * Math.cos(angle)];
    // Vorn drückt die Ferse, hinten zieht sie hoch. Ohne Tritt stehen beide Füße fast waagerecht.
    const pitch = mix(0.12, 0.26 - 0.15 * forward - 0.05 * up, work) + stand * work * (0.13 - 0.05 * forward - 0.09 * up);
    this.onBike(shoe.position.set(side * 0.128, BOTTOM_BRACKET.y + CRANK * up, BOTTOM_BRACKET.z + CRANK * forward), roll);
    shoe.rotation.set(pitch, 0, roll);
    const [sin, cos] = [Math.sin(pitch), Math.cos(pitch)];
    this.onBike(to.set(-side * inset, ANKLE_UP * cos + ANKLE_BACK * sin, ANKLE_UP * sin - ANKLE_BACK * cos), roll).add(shoe.position);
    return pitch;
  }

  private pose(): void {
    const { crank: { angle, rate }, bike, crankMesh, to, figure } = this;
    const stand = this.standing;
    const sit = 1 - stand;
    const low = Math.min(1, Math.max(0, this.crouch.value)) * sit;
    /** Wie sehr er tritt, unabhängig von der Kraft: 0 beim Rollen. */
    const work = Math.min(1, rate / 6);
    const push = Math.max(0, this.push.value);
    const rock = work * (0.3 + 0.7 * push);
    /** Druck links positiv, Beine oben und unten. */
    const [side, over, twice] = [Math.sin(angle), Math.cos(angle), Math.cos(angle * 2)];
    // Das Rad kippt weg vom Bein, das gerade drückt.
    const roll = side * rock * (0.005 * sit + 0.075 * stand);
    bike.rotation.z = roll;
    crankMesh.rotation.x = angle;
    const breath = Math.sin(this.breath) * (0.006 + 0.009 * push);
    const { pole, aim, palm } = this;
    const { pose } = figure;
    // Im Sattel gibt das Becken dem tiefen Bein kaum nach, im Stehen deutlich; das Gewicht geht über das drückende Bein.
    const drop = over * rock * (0.016 * sit + 0.05 * stand);
    to.set(
      -Math.sin(roll) * SEATED.y * sit + side * rock * (0.003 * sit + 0.02 * stand),
      mix(SEATED.y, STANDING.y, stand) + twice * work * (0.0015 * sit + 0.012 * stand),
      mix(SEATED.z, STANDING.z, stand) + twice * work * 0.012 * stand - low * 0.03,
    );
    const effort = push * 0.035 * sit;
    const nod = twice * rock * (0.004 * sit + 0.02 * stand);
    pose.trunk(
      to, mix(0.66, 0.72, stand) + effort + nod + low * 0.13, [mix(0.19, 0.16, stand) + breath + low * 0.07, mix(0.17, 0.12, stand) + effort + low * 0.07, 0.16 - breath * 0.5], 0, 0,
      side * rock * (0.045 * sit + 0.09 * stand), -drop * 0.9 - side * rock * (0.03 * sit + 0.035 * stand), drop,
    );
    pose.look(this.gaze.value, 0.12 + 0.05 * stand + nod * 0.3, this.lean * 0.55 - side * rock * 0.012);
    for (const [index, hand] of ([-1, 1] as const).entries()) {
      const pitch = this.placeShoe(index, 0.004, roll, work);
      pose.leg(hand, to, pitch, pole.set(hand * 0.06, 0.2, 1));
      this.onBike(to.set(hand * GRIP.x, GRIP.y, GRIP.z), roll);
      pose.arm(
        hand, to, pole.set(hand * mix(0.62, 0.8, stand), -0.75, -0.3), aim.set(-hand * 0.05, -0.16, 1).normalize(),
        palm.set(-hand * 0.5, -0.85, 0).normalize(), 0.95, 0.22 + breath,
      );
    }
    figure.apply();
  }
}

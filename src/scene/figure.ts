import { Bone, BufferGeometry, Float32BufferAttribute, Matrix4, Quaternion, Skeleton, SkinnedMesh, Vector3, type Material } from 'three';

/*
 * Der Körper besteht aus starren Abschnitten, die an den Gelenken weich ineinander übergehen.
 * Nummern wie segment() in scripts/build-assets.mjs; links (+x) gerade, rechts eins mehr.
 */
const PELVIS = 0;
const SPINE = [1, 2, 3] as const;
const NECK = 4;
export const HEAD = 5;
const UPPER_ARM = 6;
const FOREARM = 8;
const HAND = 10;
const FINGERS = 12;
const TIPS = 14;
const THIGH = 16;
const CALF = 18;
const FOOT = 20;
const CLAVICLE = 22;
const SEGMENTS = 24;

type Point = readonly [x: number, y: number, z: number];

/** Gelenke in der Ruhehaltung (Arme seitlich, Handflächen nach unten), linke Seite. */
export interface Rest {
  pelvis: Point;
  spine: readonly [Point, Point, Point];
  neck: Point;
  head: Point;
  clavicle: Point;
  shoulder: Point;
  elbow: Point;
  wrist: Point;
  knuckle: Point;
  finger: Point;
  hip: Point;
  knee: Point;
  ankle: Point;
}

export const MAN: Rest = {
  pelvis: [0, 0.971, -0.036], spine: [[0, 1.072, -0.007], [0, 1.178, 0.004], [0, 1.311, 0.007]], neck: [0, 1.52, -0.041], head: [0, 1.6, -0.017],
  clavicle: [0.031, 1.495, 0.033], shoulder: [0.212, 1.455, -0.065], elbow: [0.463, 1.455, -0.073], wrist: [0.706, 1.455, -0.065],
  knuckle: [0.82, 1.45, -0.06], finger: [0.856, 1.448, -0.06], hip: [0.114, 0.971, -0.036], knee: [0.114, 0.542, -0.036], ankle: [0.114, 0.086, -0.088],
};
export const WOMAN: Rest = {
  pelvis: [0, 0.944, -0.052], spine: [[0, 1.055, -0.015], [0, 1.164, -0.002], [0, 1.291, -0.002]], neck: [0, 1.485, -0.041], head: [0, 1.55, -0.011],
  clavicle: [0.029, 1.43, 0.016], shoulder: [0.152, 1.418, -0.054], elbow: [0.392, 1.418, -0.059], wrist: [0.641, 1.418, -0.052],
  knuckle: [0.725, 1.415, -0.055], finger: [0.76, 1.415, -0.055], hip: [0.111, 0.944, -0.052], knee: [0.111, 0.535, -0.032], ankle: [0.111, 0.071, -0.077],
};

const X = new Vector3(1, 0, 0);
const Y = new Vector3(0, 1, 0);
const Z = new Vector3(0, 0, 1);

/** Haltung eines Körpers: je Abschnitt eine Matrix von der Ruhelage in die Pose. */
export class Pose {
  readonly segments = Array.from({ length: SEGMENTS }, () => new Matrix4());
  private readonly turns = Array.from({ length: SEGMENTS }, () => new Quaternion());
  private readonly from = new Vector3();
  private readonly to = new Vector3();
  private readonly joint = new Vector3();
  private readonly aim = new Vector3();
  private readonly side = new Vector3();
  private readonly basis = new Matrix4();
  private readonly restBasis = new Matrix4();
  private readonly turn = new Quaternion();

  constructor(readonly rest: Rest) {}

  /** Ort eines Punkts der Ruhelage nach der Bewegung eines Abschnitts. */
  place(target: Vector3, segment: number, point: Point, side = 1): Vector3 {
    return target.set(point[0] * side, point[1], point[2]).applyMatrix4(this.segments[segment]!);
  }

  /**
   * Rumpf: hip = Mitte der Hüftgelenke, dann Neigung von Becken, drei Wirbelabschnitten, Hals und Kopf
   * (nach vorn positiv, jeweils zusätzlich zum vorigen), dazu Drehung und seitliches Wiegen der Wirbelsäule.
   * roll = der ganze Rumpf kippt zur Seite.
   */
  trunk(hip: Vector3, tilt: number, spine: readonly [number, number, number], neck: number, head: number, twist = 0, sway = 0, roll = 0): void {
    const { rest, turns, turn } = this;
    turns[PELVIS]!.setFromAxisAngle(Z, roll).multiply(turn.setFromAxisAngle(X, tilt));
    this.fix(PELVIS, rest.pelvis, hip);
    let parent = PELVIS;
    const chain = [[SPINE[0], rest.spine[0], spine[0]], [SPINE[1], rest.spine[1], spine[1]], [SPINE[2], rest.spine[2], spine[2]], [NECK, rest.neck, neck], [HEAD, rest.head, head]] as const;
    for (const [segment, pivot, bend] of chain) {
      turns[segment]!.copy(turns[parent]!).multiply(turn.setFromAxisAngle(X, bend));
      // Kopf und Hals gleichen die Bewegung des Rückens aus: Der Blick bleibt ruhig.
      const share = segment === NECK || segment === HEAD ? -1.5 : 1;
      turns[segment]!.multiply(turn.setFromAxisAngle(Y, (twist * share) / 3)).multiply(turn.setFromAxisAngle(Z, (sway * share) / 3));
      this.fix(segment, pivot, this.place(this.to, parent, pivot));
      parent = segment;
    }
  }

  /** Richtet nach trunk() den Kopf aus, unabhängig vom Rücken: yaw = Blick zur Seite, pitch = nach unten. Der Hals nimmt den halben Weg. */
  look(yaw: number, pitch: number, roll: number): void {
    const { rest, turns, turn } = this;
    turns[HEAD]!.setFromAxisAngle(Y, yaw).multiply(turn.setFromAxisAngle(Z, roll)).multiply(turn.setFromAxisAngle(X, pitch));
    turns[NECK]!.copy(turns[SPINE[2]]!).slerp(turns[HEAD]!, 0.5);
    this.fix(NECK, rest.neck, this.place(this.to, SPINE[2], rest.neck));
    this.fix(HEAD, rest.head, this.place(this.to, NECK, rest.head));
  }

  /** Bein: Knöchel am Ziel, Fuß um pitch geneigt (Spitze nach unten positiv). pole = Richtung des Knies. */
  leg(side: 1 | -1, ankle: Vector3, pitch: number, pole: Vector3): void {
    const { rest, from, joint, turns } = this;
    const offset = side > 0 ? 0 : 1;
    this.place(from, PELVIS, rest.hip, side);
    this.solve(from, ankle, pole, distance(rest.hip, rest.knee), distance(rest.knee, rest.ankle));
    this.limb(THIGH + offset, rest.hip, rest.knee, Z, from, joint, pole, side);
    this.limb(CALF + offset, rest.knee, rest.ankle, Z, joint, ankle, pole, side);
    turns[FOOT + offset]!.setFromAxisAngle(X, pitch);
    this.fix(FOOT + offset, rest.ankle, ankle, side);
  }

  /**
   * Arm: Handgelenk am Ziel. pole = Richtung des Ellbogens, aim = Richtung der Hand, palm = wohin die Handfläche zeigt,
   * grip = Beugung der Finger, reach = Schulter nach vorn gezogen.
   */
  arm(side: 1 | -1, wrist: Vector3, pole: Vector3, aim: Vector3, palm: Vector3, grip: number, reach = 0): void {
    const { rest, from, joint, turns, turn } = this;
    const offset = side > 0 ? 0 : 1;
    turns[CLAVICLE + offset]!.copy(turns[SPINE[2]]!).multiply(turn.setFromAxisAngle(Y, -side * reach));
    this.place(this.to, SPINE[2], rest.clavicle, side);
    this.fix(CLAVICLE + offset, rest.clavicle, this.to, side);
    this.place(from, CLAVICLE + offset, rest.shoulder, side);
    this.solve(from, wrist, pole, distance(rest.shoulder, rest.elbow), distance(rest.elbow, rest.wrist));
    // In der Ruhelage zeigt der Ellbogen nach hinten.
    const back = Z.clone().negate();
    this.limb(UPPER_ARM + offset, rest.shoulder, rest.elbow, back, from, joint, pole, side);
    // Der Unterarm verdreht sich zur Hälfte mit der Hand. Handrücken = Gegenseite der Handfläche, dazu passt oben.
    const knuckles = palm.clone().negate();
    const thumb = new Vector3().crossVectors(aim, knuckles).multiplyScalar(side).normalize();
    const twist = pole.clone().normalize().add(thumb.clone().negate());
    this.limb(FOREARM + offset, rest.elbow, rest.wrist, back, joint, wrist, twist.lengthSq() > 0.05 ? twist : pole, side);
    this.limb(HAND + offset, rest.wrist, rest.knuckle, Y, wrist, this.to.copy(wrist).add(aim), knuckles, side);
    // Finger beugen sich um die Knöchelreihe zur Handfläche hin.
    for (const [segment, parent, pivot, bend] of [[FINGERS, HAND, rest.knuckle, grip], [TIPS, FINGERS, rest.finger, grip * 1.15]] as const) {
      turns[segment + offset]!.copy(turns[parent + offset]!).multiply(turn.setFromAxisAngle(Z, -side * bend));
      this.place(this.to, parent + offset, pivot, side);
      this.fix(segment + offset, pivot, this.to, side);
    }
  }

  /** Gelenk zwischen from und to auf der Seite von pole; Ergebnis in joint. */
  private solve(from: Vector3, to: Vector3, pole: Vector3, first: number, second: number): void {
    const { joint, aim, side } = this;
    aim.subVectors(to, from);
    const reach = Math.min(aim.length(), first + second - 0.001);
    aim.normalize();
    side.copy(pole).addScaledVector(aim, -pole.dot(aim)).normalize();
    const along = (first ** 2 - second ** 2 + reach ** 2) / (2 * reach);
    joint.copy(from).addScaledVector(aim, along).addScaledVector(side, Math.sqrt(Math.max(0, first ** 2 - along ** 2)));
  }

  /** Dreht einen Abschnitt so, dass seine Achse von from nach to zeigt und restUp nach up. */
  private limb(segment: number, restFrom: Point, restTo: Point, restUp: Vector3, from: Vector3, to: Vector3, up: Vector3, side: number): void {
    frame(this.restBasis, new Vector3((restTo[0] - restFrom[0]) * side, restTo[1] - restFrom[1], restTo[2] - restFrom[2]), restUp);
    frame(this.basis, new Vector3().subVectors(to, from), up);
    this.turns[segment]!.setFromRotationMatrix(this.basis.multiply(this.restBasis.transpose()));
    this.fix(segment, restFrom, from, side);
  }

  /** Matrix aus der Drehung und einem Punkt, dessen neue Lage bekannt ist. */
  private fix(segment: number, pivot: Point, at: Vector3, side = 1): void {
    const matrix = this.segments[segment]!.makeRotationFromQuaternion(this.turns[segment]!);
    const moved = new Vector3(pivot[0] * side, pivot[1], pivot[2]).applyMatrix4(matrix);
    matrix.setPosition(at.x - moved.x, at.y - moved.y, at.z - moved.z);
  }
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

function frame(target: Matrix4, along: Vector3, up: Vector3): Matrix4 {
  const y = along.normalize();
  const z = up.clone().addScaledVector(y, -up.dot(y)).normalize();
  return target.makeBasis(new Vector3().crossVectors(y, z), y, z);
}

/** Körper mit laufend veränderlicher Haltung. Als Kind einer Gruppe einhängen; pose danach mit apply() übernehmen. */
export class Figure {
  readonly mesh: SkinnedMesh;
  readonly pose: Pose;
  private readonly bones: Bone[];

  constructor(geometry: BufferGeometry, material: Material, rest: Rest) {
    this.pose = new Pose(rest);
    this.mesh = new SkinnedMesh(geometry, material);
    this.bones = this.pose.segments.map(() => {
      const bone = new Bone();
      bone.matrixAutoUpdate = false;
      this.mesh.add(bone);
      return bone;
    });
    this.mesh.bind(new Skeleton(this.bones, this.bones.map(() => new Matrix4())), new Matrix4());
    this.mesh.frustumCulled = false;
  }

  apply(): void {
    for (const [index, bone] of this.bones.entries()) {
      bone.matrix.copy(this.pose.segments[index]!);
      bone.matrixWorldNeedsUpdate = true;
    }
  }

  dispose(): void {
    this.mesh.skeleton.dispose();
  }
}

/** Fester Abguss einer Haltung als gewöhnliches Netz, für Zuschauer. Liefert auch die Ruhelage je Ecke. */
export function cast(source: BufferGeometry, pose: Pose): { geometry: BufferGeometry; rest: BufferGeometry } {
  const flat = source.toNonIndexed();
  const [position, joints, weights] = [flat.getAttribute('position'), flat.getAttribute('skinIndex'), flat.getAttribute('skinWeight')];
  const out = new Float32Array(position.count * 3);
  const [point, sum] = [new Vector3(), new Vector3()];
  for (let index = 0; index < position.count; index++) {
    sum.set(0, 0, 0);
    for (let slot = 0; slot < 4; slot++) {
      const weight = weights.getComponent(index, slot);
      if (weight === 0) continue;
      sum.addScaledVector(point.fromBufferAttribute(position, index).applyMatrix4(pose.segments[joints.getComponent(index, slot)]!), weight);
    }
    sum.toArray(out, index * 3);
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(out, 3));
  geometry.computeVertexNormals();
  return { geometry, rest: flat };
}

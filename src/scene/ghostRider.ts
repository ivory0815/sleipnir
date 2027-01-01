import { Mesh, MeshBasicMaterial, SkinnedMesh, type Material } from 'three';
import { aheadOnRoad } from '../ride/pacers';
import { tuckAt } from '../ride/physics';
import type { CoursePoint } from '../ride/course';
import type { Route } from '../ride/route';
import { createGhostMotion, createMotion } from './moving';
import { Rider } from './rider';
import type { RiderBody } from './riderBody';

const OPACITY = 0.62;
/** Größere Schritte zwischen zwei Bildern sind ein Sprung, m. */
const JUMP = 25;
/** Blendet aus, bevor er in die Kamera fährt, und in der Ferne, wo er nur noch ein Punkt wäre (m vor dem Fahrer). */
const [BEHIND_GONE, BEHIND_FULL, FAR_FULL, FAR_GONE] = [-2.6, -0.8, 260, 380];

export interface GhostFrame {
  /** Gesamtdistanz des Geists, m. */
  distance: number;
  speed: number;
}

/** Deckkraft nach dem Abstand zum Fahrer, voraus positiv. */
export function ghostOpacity(ahead: number): number {
  const ramp = (from: number, to: number): number => {
    const t = Math.min(1, Math.max(0, (ahead - from) / (to - from)));
    return t * t * (3 - 2 * t);
  };
  return OPACITY * ramp(BEHIND_GONE, BEHIND_FULL) * (1 - ramp(FAR_FULL, FAR_GONE));
}

/**
 * Durchsichtiger Mitfahrer ohne Schatten. Der Körper schreibt erst nur seine Tiefe,
 * sonst schienen Arme, Beine und Rücken durcheinander hindurch. Die dünnen Teile des Rads brauchen das nicht.
 */
export class GhostRider {
  private readonly rider: Rider;
  private readonly depth = new MeshBasicMaterial({ transparent: true, colorWrite: false });
  private readonly motion = createMotion();
  private readonly opacity = { value: 0 };
  private readonly moving = createGhostMotion(this.motion, { r: 0.5, g: 0.86, b: 1 }, this.opacity);
  private readonly own: { look: Material; rim: Material };
  private placed = Number.NaN;

  /** side = Meter rechts der Mitte. style = Fläche und Rand; beide lesen die Deckkraft selbst. */
  constructor(private readonly course: Route, heightCm: number, body: RiderBody, private readonly side: number, style: (opacity: { value: number }) => { look: Material; rim: Material }) {
    const { look, rim } = (this.own = style(this.opacity));
    this.rider = new Rider(heightCm, { gloss: look, moving: this.moving, body: look }, body, this.motion);
    const parts: Mesh[] = [];
    this.group.traverse((object) => {
      if (object instanceof Mesh) parts.push(object);
    });
    for (const part of parts) {
      part.renderOrder = 11;
      if (part.material !== look) continue;
      const copy = (material: Material, order: number): void => {
        let mesh: Mesh;
        if (part instanceof SkinnedMesh) {
          const skin = new SkinnedMesh(part.geometry, material);
          skin.bind(part.skeleton, part.bindMatrix);
          skin.frustumCulled = false;
          mesh = skin;
        } else mesh = new Mesh(part.geometry, material);
        mesh.renderOrder = order;
        part.add(mesh);
      };
      // Nach allem Undurchsichtigen und nach dem Himmel
      copy(this.depth, 10);
      copy(rim, 11);
    }
    this.group.visible = false;
  }

  get group() {
    return this.rider.group;
  }

  /** at = Gesamtdistanz des Fahrers im Bild. frame null = kein Geist. */
  update(seconds: number, road: { at(distance: number): CoursePoint }, at: number, frame: GhostFrame | null): void {
    const { group, course } = this;
    const ahead = frame ? aheadOnRoad(course, frame.distance, at) : 0;
    const opacity = frame ? ghostOpacity(ahead) : 0;
    group.visible = opacity > 0.004;
    if (!frame || !group.visible) return;
    this.opacity.value = opacity;
    const { speed } = frame;
    const place = at + ahead;
    const grade = course.gradeAt(place);
    // Trittfrequenz und Kraft sind nicht bekannt: Sie folgen Tempo und Steigung, steil bergab rollt er.
    const cadence = speed < 0.5 || grade < -0.04 ? 0 : Math.min(88, 52 + speed * 4);
    const load = Math.min(1.1, 0.55 + Math.max(0, grade) * 7);
    const jumped = !(Math.abs(place - this.placed) < JUMP);
    this.placed = place;
    this.rider.ride(seconds, road, course, place, this.side, { cadence, speed, load, tuck: cadence > 0 ? 0 : tuckAt(speed) }, jumped);
  }

  /** Die Netze gibt die Welt frei. */
  dispose(): void {
    this.rider.dispose();
    this.depth.dispose();
    this.moving.dispose();
    this.own.look.dispose();
    this.own.rim.dispose();
  }
}

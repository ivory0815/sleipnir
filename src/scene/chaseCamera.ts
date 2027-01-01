import { Vector3, type PerspectiveCamera } from 'three';
import type { CoursePoint } from '../ride/course';
import { Spring } from './motion';
import { headingChange } from './rider';

/** Kamera hinter dem Fahrer, über der Straße, und Blickpunkt vor ihm (m). */
const CAMERA = { behind: 4.35, height: 1.95, side: 0.66, ahead: 8, aim: 0, aimSide: 0.95 };
/** Nie dichter über der Straße, m. */
const CLEARANCE = 1.35;
/** Senkrechter Bildwinkel im Stand und bei Tempo. */
const FOV = { still: 47, fast: 57, fastSpeed: 16 };
const TURN = Math.PI * 2;

/**
 * Verfolger mit Trägheit. Der Ort hängt an der Straße, deshalb fährt sie nie durch Boden, Zäune oder Häuser;
 * träge sind nur kleine Abweichungen davon. Alle Federn sind kritisch gedämpft: Nichts schwingt nach, und die
 * Bildrate ändert nichts. Der Fahrer selbst ist fest, die Kamera reagiert nie auf Tritt oder Wiegetritt.
 */
export class ChaseCamera {
  /** 0 = Stand, 1 = schnell. */
  private readonly rush = new Spring(1.5);
  /** Tempo mit Verzug: Beim Beschleunigen fällt sie zurück, beim Bremsen rückt sie auf. */
  private readonly pace = new Spring(1.3);
  /** In Kurven pendelt sie nach innen, m. */
  private readonly drift = new Spring(1.8);
  /** Höhe des Fahrers über der Straße unter der Kamera: Kuppen und Rampen kommen verzögert an, m. */
  private readonly climb = new Spring(2.4);
  /** Duckt sich der Fahrer, geht sie ein Stück mit hinunter. */
  private readonly dip = new Spring(1.8);
  private readonly yaw = new Spring(5);
  private readonly pitch = new Spring(3.6);
  private readonly aim = new Vector3();

  constructor(private readonly camera: PerspectiveCamera) {}

  /** lean = Kurvenlage des Fahrers, tuck = Abfahrtshaltung (0 bis 1). snap = nach einem Sprung sofort an den neuen Ort. */
  update(seconds: number, road: { at(distance: number): CoursePoint }, distance: number, speed: number, lean: number, snap: boolean, tuck = 0): void {
    const { camera, aim } = this;
    const move = (spring: Spring, target: number): number => {
      if (snap) spring.snap(target);
      return spring.follow(target, seconds);
    };
    const rush = move(this.rush, Math.min(1, speed / FOV.fastSpeed));
    const surge = limit((speed - move(this.pace, speed)) * 0.16, 0.35);
    const back = CAMERA.behind + rush * 0.35 + surge;
    const here = road.at(distance);
    const behind = road.at(distance - back);
    const bend = headingChange(road.at(distance - 4), road.at(distance + 4)) / 8;
    const side = CAMERA.side + move(this.drift, limit(bend * speed * -1.7, 0.45));
    const height = here.height - move(this.climb, here.height - behind.height) + CAMERA.height - rush * 0.12 - move(this.dip, tuck) * 0.16;
    camera.position.set(behind.x - behind.dirZ * side, Math.max(height, behind.height + CLEARANCE), behind.z + behind.dirX * side);

    const target = road.at(distance + CAMERA.ahead);
    aim.set(target.x - target.dirZ * CAMERA.aimSide, target.height + CAMERA.aim, target.z + target.dirX * CAMERA.aimSide).sub(camera.position);
    const around = Math.atan2(aim.x, aim.z) - this.yaw.value;
    const yaw = move(this.yaw, this.yaw.value + around - Math.round(around / TURN) * TURN);
    const pitch = move(this.pitch, Math.atan2(aim.y, Math.hypot(aim.x, aim.z)));
    aim.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    camera.up.set(0, 1, 0);
    camera.lookAt(aim.add(camera.position));
    // Ein Hauch der Kurvenlage. Mehr wird auf dem Rad schnell unangenehm.
    camera.rotateZ(lean * 0.12);
    const fov = FOV.still + (FOV.fast - FOV.still) * rush;
    if (Math.abs(fov - camera.fov) > 0.01) {
      camera.fov = fov;
      camera.updateProjectionMatrix();
    }
  }
}

function limit(value: number, most: number): number {
  return Math.max(-most, Math.min(most, value));
}

import { Group, Mesh, SkinnedMesh, Vector3, type BufferGeometry } from 'three';
import type { Route } from '../../ride/route';
import { HEAD } from '../figure';
import { GhostRider } from '../ghostRider';
import { createMotion } from '../moving';
import { Rider, type RiderFrame } from '../rider';
import { disposeRider, type RiderModel } from '../riderBody';
import { loadRider } from '../riderModel';
import { RiderShade } from '../riderShade';
import { WIRFT_RAD, type Schatten } from './schatten';
import { SHADE } from './sonne';
import { fahrerMaterial, shared, speichenMaterial, vec3 } from './stil';

/** Größerer Kopf: die einzige Änderung an der Figur. */
const HEAD_SCALE = 1.22;

async function fetchFile(url: string): Promise<Response> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url.split('/').pop()} antwortet mit ${response.status}`);
  return response;
}

/** Der eigene Fahrer der App samt Rad, nur anders beleuchtet und mit dünnem Rand. */
export class Fahrer {
  readonly group = new Group();
  readonly rider: Rider;
  private readonly shade: RiderShade;

  constructor(private readonly model: RiderModel, heightCm: number, hoch: Schatten | null) {
    const { rider: body, ghost, color } = model;
    const motion = createMotion();
    const [bike, skin, moving] = [fahrerMaterial(null, 0, hoch), fahrerMaterial(color, 0, hoch), speichenMaterial(motion)];
    this.rider = new Rider(heightCm, { gloss: bike, moving, body: skin }, body, motion);
    const [bikeRim, skinRim] = [fahrerMaterial(null, 0.005), fahrerMaterial(null, 0.009)];
    const drawn: Mesh[] = [];
    this.rider.group.traverse((item) => { if (item instanceof Mesh && item.material !== moving) drawn.push(item); });
    // Der Rand hängt als Kind am selben Ort: So folgt er Kurbel und Wiegetritt von selbst. Für ihn genügt das einfache Netz des Geists.
    const simple = new Map([[body.geometry, ghost.geometry], [body.frame, ghost.frame], [body.crank, ghost.crank]]);
    for (const item of drawn) {
      if (item instanceof SkinnedMesh) {
        const rim = new SkinnedMesh(simple.get(item.geometry)!, skinRim);
        rim.bind(item.skeleton, item.bindMatrix);
        rim.frustumCulled = false;
        item.add(rim);
      } else item.add(new Mesh(simple.get(item.geometry)!, bikeRim));
      // Dieselben einfachen Netze werfen auf Hoch den Schatten.
      if (hoch) item.children.at(-1)!.layers.enable(WIRFT_RAD);
    }
    this.shade = new RiderShade(shared.sun.value, shared.sunOnRider, vec3(SHADE), heightCm / 180);
    this.shade.mesh.visible = !hoch;
    this.group.add(this.rider.group, this.shade.mesh);
  }

  update(seconds: number, road: Parameters<Rider['ride']>[1], course: Route, meter: number, side: number, frame: RiderFrame, jumped: boolean): void {
    this.rider.ride(seconds, road, course, meter, side, frame, jumped);
    this.shade.update(this.rider);
  }

  dispose(): void {
    this.rider.dispose();
    this.shade.dispose();
    disposeRider(this.model);
  }
}

/** Lädt Körper und Rad mit größerem Kopf. */
export async function ladeFahrer(): Promise<RiderModel> {
  const model = await loadRider(fetchFile, 4);
  for (const { geometry } of [model.rider, model.ghost]) growHead(geometry);
  return model;
}

/** Der Geist: dieselbe Figur in zwei Blautönen, durchscheinend, mit Rand. */
export function geist(course: Route, heightCm: number, { ghost }: RiderModel, side: number): GhostRider {
  return new GhostRider(course, heightCm, ghost, side, (opacity) => ({
    look: fahrerMaterial(null, 0, null, opacity), rim: fahrerMaterial(null, 0.007, null, opacity),
  }));
}

/** Vergrößert alles, was am Kopf hängt, vom Hals aus. */
function growHead(geometry: BufferGeometry): void {
  const [position, joints, weights] = [geometry.getAttribute('position'), geometry.getAttribute('skinIndex'), geometry.getAttribute('skinWeight')];
  const share = Array.from({ length: position.count }, (_, i) => {
    let sum = 0;
    for (let k = 0; k < 4; k++) if (joints.getComponent(i, k) === HEAD) sum += weights.getComponent(i, k);
    return sum;
  });
  const [low, high, point] = [new Vector3(Infinity, Infinity, Infinity), new Vector3(-Infinity, -Infinity, -Infinity), new Vector3()];
  share.forEach((part, i) => {
    if (part < 0.9) return;
    point.fromBufferAttribute(position, i);
    low.min(point);
    high.max(point);
  });
  const neck = low.clone().add(high).multiplyScalar(0.5).setY(low.y + (high.y - low.y) * 0.2);
  share.forEach((part, i) => {
    if (part === 0) return;
    point.fromBufferAttribute(position, i).sub(neck).multiplyScalar(1 + (HEAD_SCALE - 1) * part).add(neck);
    position.setXYZ(i, point.x, point.y, point.z);
  });
}

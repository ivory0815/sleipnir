import { BufferAttribute, BufferGeometry, LinearMipmapLinearFilter, Matrix4, Mesh, NoColorSpace, Texture, type Object3D } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import rider from '../../assets/fahrer/fahrer.glb?url';
import color from '../../assets/fahrer/farbe.webp?url';
import bike from '../../assets/fahrer/rad.glb?url';
import { RiderBody, type RiderModel } from './riderBody';

const FIELDS = { position: 'position', normal: 'normal', color: 'color', uv: 'uv', skinIndex: 'skinIndex', skinWeight: 'skinWeight' } as const;

/** Ganzzahlen der Datei als Kommazahlen in Metern. */
function unpack({ geometry: source, matrixWorld }: Mesh): BufferGeometry {
  const geometry = new BufferGeometry();
  const [scale] = matrixWorld.elements;
  for (const [from, to] of Object.entries(FIELDS)) {
    const attribute = (source as BufferGeometry).getAttribute(from);
    if (!attribute) continue;
    const { count, itemSize } = attribute;
    const values = to === 'skinIndex' ? new Uint8Array(count * itemSize) : new Float32Array(count * itemSize);
    for (let index = 0; index < count; index++) {
      for (let axis = 0; axis < itemSize; axis++) values[index * itemSize + axis] = attribute.getComponent(index, axis) * (to === 'position' ? scale! : 1);
    }
    geometry.setAttribute(to, new BufferAttribute(values, itemSize));
  }
  geometry.setIndex((source as BufferGeometry).index);
  return geometry;
}

async function parts(file: ArrayBuffer): Promise<Map<string, { geometry: BufferGeometry; extras: Record<string, unknown> }>> {
  const { scene } = await new GLTFLoader().parseAsync(file, '');
  scene.updateMatrixWorld(true);
  const found = new Map<string, { geometry: BufferGeometry; extras: Record<string, unknown> }>();
  scene.children.forEach((node: Object3D) => {
    if (node instanceof Mesh) found.set(node.name, { geometry: unpack(node), extras: node.userData });
  });
  return found;
}

/** Netze beider Dateien: Fahrer und Geist, jeweils mit Rahmen und Kurbel. */
export async function parseRider(riderFile: ArrayBuffer, bikeFile: ArrayBuffer): Promise<Pick<RiderModel, 'rider' | 'ghost'>> {
  const [figures, bikes] = await Promise.all([parts(riderFile), parts(bikeFile)]);
  const { bind } = figures.get('Fahrer')!.extras as { bind: readonly number[] };
  const inverses = Array.from({ length: bind.length / 16 }, (_, index) => new Matrix4().fromArray(bind, index * 16).invert());
  const body = (figure: string, bike: string): RiderBody =>
    new RiderBody(figures.get(figure)!.geometry, inverses, bikes.get(`Rahmen${bike}`)!.geometry, bikes.get(`Kurbel${bike}`)!.geometry);
  return { rider: body('Fahrer', ''), ghost: body('Geist', '_Geist') };
}

/** Lädt alles auf einmal; load holt eine Datei oder wirft. Das Farbbild gilt direkt für den Bildschirm. */
export async function loadRider(load: (url: string) => Promise<Response>, anisotropy: number): Promise<RiderModel> {
  const file = async (url: string): Promise<ArrayBuffer> => (await load(url)).arrayBuffer();
  const [bodies, picture] = await Promise.all([
    Promise.all([file(rider), file(bike)]).then(([first, second]) => parseRider(first, second)),
    load(color).then((response) => response.blob()).then((blob) => createImageBitmap(blob, { colorSpaceConversion: 'none' })),
  ]);
  const texture = new Texture(picture);
  texture.colorSpace = NoColorSpace;
  // Wie die glTF-Koordinaten: Ursprung oben links.
  texture.flipY = false;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.anisotropy = anisotropy;
  texture.needsUpdate = true;
  return { ...bodies, color: texture };
}

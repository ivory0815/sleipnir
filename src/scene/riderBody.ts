import type { BufferGeometry, Matrix4, Texture } from 'three';

/*
 * Geladener Fahrer samt Rad, gebaut von scripts/build-rider.py und build-bike.py. Körper, Kleidung, Helm,
 * Brille, Schuhe und Pedale sind ein einziges Netz. Es ist nicht in der Ruhelage gebunden, sondern mitten in der
 * Fahrhaltung: So beugen sich die Gelenke im Betrieb nur wenig und behalten ihre Form.
 */

/** Ein Körper mit den Umkehrmatrizen seiner Bindehaltung, je Abschnitt eine. */
export class RiderBody {
  constructor(readonly geometry: BufferGeometry, readonly inverses: readonly Matrix4[], readonly frame: BufferGeometry, readonly crank: BufferGeometry) {}
}

export interface RiderModel {
  rider: RiderBody;
  /** Einfachere Fassung für den Geist, Farben je Ecke. */
  ghost: RiderBody;
  color: Texture;
}

export function disposeRider({ rider, ghost, color }: RiderModel): void {
  for (const { geometry, frame, crank } of [rider, ghost]) for (const item of [geometry, frame, crank]) item.dispose();
  color.dispose();
}

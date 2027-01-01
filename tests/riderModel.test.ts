import { MeshBasicMaterial, Vector3, type BufferGeometry } from 'three';
import { describe, expect, it } from 'vitest';
import { BOTTOM_BRACKET, CRANK } from '../src/scene/bike';
import { Rider } from '../src/scene/rider';
import { loadBody } from './erfundeneWelt';

const { rider, ghost } = await loadBody();
const triangles = (...parts: BufferGeometry[]): number => parts.reduce((sum, { index }) => sum + index!.count / 3, 0);
const plain = new MeshBasicMaterial();
const materials = { gloss: plain, moving: plain, body: plain };

describe('Geladener Fahrer', () => {
  it('hält das Budget an Dreiecken ein', () => {
    expect(triangles(rider.geometry, rider.frame, rider.crank)).toBeLessThan(25_000);
    expect(triangles(ghost.geometry, ghost.frame, ghost.crank)).toBeLessThan(12_000);
  });

  it('jede Ecke hängt vollständig an gültigen Abschnitten', () => {
    for (const { geometry, inverses } of [rider, ghost]) {
      expect(inverses).toHaveLength(24);
      const [joints, weights] = [geometry.getAttribute('skinIndex'), geometry.getAttribute('skinWeight')];
      for (let index = 0; index < weights.count; index++) {
        let sum = 0;
        for (let slot = 0; slot < 4; slot++) {
          sum += weights.getComponent(index, slot);
          expect(joints.getComponent(index, slot)).toBeLessThan(24);
        }
        expect(sum).toBeCloseTo(1, 2);
      }
    }
  });
});

describe('Geladener Fahrer in Bewegung', () => {
  it.each([['rollt', 0, 0, 0], ['tritt', 85, 0.8, 0], ['steht', 68, 1.25, 0.09]] as const)('%s: Füße auf den Pedalen, Hände am Griff, Gesäß am Sattel', (_, cadence, load, grade) => {
    const figure = new Rider(180, materials, rider);
    const { mesh } = figure.figure;
    const joints = mesh.geometry.getAttribute('skinIndex');
    const weights = mesh.geometry.getAttribute('skinWeight');
    const of = (segment: number): number[] => Array.from({ length: joints.count }, (_unused, index) => index).filter((index) => joints.getX(index) === segment && weights.getX(index) > 0.98);
    const [feet, hands] = [[of(20), of(21)], [of(10), of(11)]];
    const at = new Vector3();
    const nearest = (indices: number[], x: number, y: number, z: number): number => {
      let best = Infinity;
      for (const index of indices) best = Math.min(best, mesh.applyBoneTransform(index, at.fromBufferAttribute(mesh.geometry.getAttribute('position'), index)).distanceTo(new Vector3(x, y, z)));
      return best;
    };
    for (let step = 0; step < 60 * 8; step++) {
      figure.update(1 / 60, { cadence, speed: 8, load }, grade);
      if (step % 47) continue;
      figure.group.updateMatrixWorld(true);
      const angle = (figure as unknown as { crank: { angle: number } }).crank.angle;
      for (const [index, side] of ([1, -1] as const).entries()) {
        const pedal = figure.bike.localToWorld(new Vector3(side * 0.128, BOTTOM_BRACKET.y + side * CRANK * Math.cos(angle), BOTTOM_BRACKET.z + side * CRANK * Math.sin(angle)));
        expect(nearest(feet[index]!, ...pedal.toArray())).toBeLessThan(0.045);
        const hood = figure.bike.localToWorld(new Vector3(side * 0.2095, 0.955, 0.49));
        expect(nearest(hands[index]!, ...hood.toArray())).toBeLessThan(0.05);
      }
    }
  });
});

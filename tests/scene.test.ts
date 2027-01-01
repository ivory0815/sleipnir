import { Vector3, MeshBasicMaterial, type Object3D } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { FJELL } from '../src/ride/routes';
import { BRIDGE_AT, STREAM_FROM } from '../src/erfunden/fjell';
import { beside, streamBend } from '../src/erfunden/gelaende';
import { inside } from '../src/real/geometry';
import type { ComicBlock } from '../src/scene/comic/bauer';
import { HEAD } from '../src/scene/figure';
import type { Quality } from '../src/scene/quality';
import { Rider } from '../src/scene/rider';
import { RIDER } from '../src/scene/tailor';
import { Abschnitt, loadBody, NOTHING_WRONG, triangles } from './erfundeneWelt';

const course = FJELL;
const world = new Abschnitt(course);
const { ground } = world;

describe('Boden der Fjellrunde', () => {
  it('trägt die Fahrbahn: kein Knick, keine Stufe, kein Wasser und nichts im Weg', () => {
    expect(world.audit()).toMatchObject(NOTHING_WRONG);
  });

  it('liegt außer an der Brücke genau auf Höhe der Strecke', () => {
    const wrong: string[] = [];
    for (let along = 1; along < course.length; along += 9) {
      if (Math.abs(along - BRIDGE_AT) < 16) continue;
      const point = course.at(along);
      for (const side of [-3.1, 0, 3.1]) {
        const { x, z } = beside(point, side);
        const gap = ground.at(x, z) - point.height;
        if (Math.abs(gap) > 0.08) wrong.push(`${along} m, seitlich ${side} m: ${gap.toFixed(2)} m`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('ist dort zu sehen, wo Dinge darauf gestellt werden', () => {
    const wrong: string[] = [];
    for (let along = 3; along < course.length; along += 41) {
      if (Math.abs(along - BRIDGE_AT) < 160) continue; // Wasser verdeckt den Grund
      for (const side of [-120, -70, -44, -30, -12, -5, 5, 12, 30, 44, 70, 120]) {
        const { x, z } = beside(course.at(along), side);
        const gap = ground.at(x, z) - world.land(x, z).height;
        if (Math.abs(gap) > 0.3) wrong.push(`${along} m, seitlich ${side} m: ${gap.toFixed(2)} m`);
      }
    }
    expect(wrong).toEqual([]);
  });

  it('umschließt See und Bach, und unter der Brücke steht Wasser', () => {
    for (let side = STREAM_FROM + 4; side < 0; side += 4) {
      for (const offset of [-10, 10]) {
        const { x, z } = beside(course.at(BRIDGE_AT + streamBend(side) + offset), side);
        expect(ground.at(x, z)).toBeGreaterThan(world.land(x, z).level > 0 ? world.land(x, z).level : world.water(x, z));
      }
    }
    const { x, z } = course.at(BRIDGE_AT);
    expect(world.water(x, z)).toBeGreaterThan(ground.at(x, z) + 0.2);
    expect(world.water(x, z)).toBeLessThan(course.heightAt(BRIDGE_AT) - 1);
  });
});

describe('Dinge an der Fjellrunde', () => {
  const drawn = {} as Record<Quality, ComicBlock[]>;
  beforeAll(async () => {
    for (const stufe of ['niedrig', 'mittel', 'hoch'] as const) drawn[stufe] = await world.drawn(stufe);
  }, 120_000);

  it.each(['niedrig', 'mittel', 'hoch'] as const)('stehen auf Stufe %s nicht auf der Fahrbahn', (stufe) => {
    expect(world.obstacles(drawn[stufe])).toEqual([]);
  }, 120_000);

  it('Bäume wachsen weder im Wasser noch in Häusern noch an der Fahrbahn', () => {
    const wrong: string[] = [];
    let count = 0;
    const houses = world.blocks.flatMap(({ houses }) => houses);
    expect(houses.length).toBeGreaterThan(15);
    for (const [x, z, kind] of world.blocks.flatMap(({ trees }) => trees)) {
      count++;
      if (world.water(x, z) > ground.at(x, z)) wrong.push(`${kind} im Wasser: ${x}/${z}`);
      if (world.land(x, z).road < (kind === 'bush' ? 6 : 6.5)) wrong.push(`${kind} an der Straße: ${x}/${z}`);
      if (houses.some(({ ring }) => inside([ring], x, z))) wrong.push(`${kind} im Haus: ${x}/${z}`);
    }
    expect(wrong).toEqual([]);
    expect(count).toBeGreaterThan(3000);
  });

  it('jeder nahe Baum hat auf jeder Stufe eine ferne Fassung am selben Ort', () => {
    for (const stufe of ['niedrig', 'mittel', 'hoch'] as const) {
      for (const { netze } of drawn[stufe]) {
        const [near, far] = ['nah', 'weit'].map((art) => new Map(netze.filter((own) => own.art === art).map(({ nummer, netz }) => [nummer, netz])));
        for (const [nummer, netz] of near!) {
          const other = far!.get(nummer)!;
          expect(Math.hypot(...netz.center.map((value, axis) => value - other.center[axis]!))).toBeLessThan(0.6);
          expect(Math.abs(netz.radius - other.radius)).toBeLessThan(0.6);
        }
      }
    }
  });

  it('niedrigere Stufen zeichnen weniger', () => {
    const all = (stufe: Quality): number => triangles(drawn[stufe], 'fest', 'nah', 'weit', 'gras', 'tinte', 'tafeln', 'schrift');
    expect(all('niedrig')).toBeLessThan(all('mittel') * 0.95);
    expect(all('mittel')).toBeLessThan(all('hoch') * 0.95);
  });
});

describe('Fahrer', () => {
  const plain = new MeshBasicMaterial();
  const materials = { gloss: plain, moving: plain, body: plain };

  it('bleibt bei jeder Kurbelstellung verbunden: Füße an den Pedalen, Hände am Griff, Blick nach vorn', async () => {
    const rider = new Rider(180, materials, (await loadBody()).rider);
    const { shoes } = rider as unknown as { shoes: Object3D[] };
    const { pose } = rider.figure;
    const [ankle, end, start, middle] = [new Vector3(), new Vector3(), new Vector3(), new Vector3()];
    const bend = (): number => (middle.clone().sub(start).angleTo(end.clone().sub(middle)) * 180) / Math.PI;
    for (let step = 0; step < 144; step++) {
      rider.update(1 / 60, { cadence: 50, speed: 8, load: 0.5 });
      for (const [index, side] of ([-1, 1] as const).entries()) {
        const offset = side > 0 ? 0 : 1;
        shoes[index]!.updateMatrix();
        ankle.set(0, 0.1, -0.115).applyMatrix4(shoes[index]!.matrix);
        pose.place(end, 18 + offset, RIDER.ankle, side);
        expect(Math.hypot(end.y - ankle.y, end.z - ankle.z)).toBeLessThan(0.004);
        pose.place(start, 16 + offset, RIDER.hip, side);
        pose.place(middle, 18 + offset, RIDER.knee, side);
        // Oberschenkel und Unterschenkel treffen sich im Knie.
        expect(pose.place(new Vector3(), 16 + offset, RIDER.knee, side).distanceTo(middle)).toBeLessThan(0.002);
        expect(bend()).toBeGreaterThan(12);
        expect(bend()).toBeLessThan(125);
        expect(middle.z).toBeGreaterThan((start.z + end.z) / 2);
        // Hand am Griff, Arm weder überstreckt noch eingeknickt
        pose.place(start, 6 + offset, RIDER.shoulder, side);
        pose.place(middle, 8 + offset, RIDER.elbow, side);
        pose.place(end, 10 + offset, RIDER.wrist, side);
        expect(end.distanceTo(new Vector3(side * 0.226, 0.988, 0.41))).toBeLessThan(0.008);
        expect(pose.place(new Vector3(), 8 + offset, RIDER.wrist, side).distanceTo(end)).toBeLessThan(0.003);
        expect(bend()).toBeGreaterThan(8);
        expect(bend()).toBeLessThan(80);
        expect(Math.abs(middle.x)).toBeGreaterThan(0.2);
      }
      const nose = pose.place(new Vector3(), HEAD, [0, 1.7, 0.1]).sub(pose.place(new Vector3(), HEAD, [0, 1.7, 0]));
      expect(nose.z).toBeGreaterThan(0.09);
      expect(Math.abs(nose.x)).toBeLessThan(0.02);
    }
  });
});

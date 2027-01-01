// Haltungen des Fahrers aus dem Code der App als Zahlen für scripts/build-rider.py: je Kurbelstellung die Matrix jedes
// Abschnitts, dazu die Gelenke der Ruhelage. So sitzt der gebaute Körper genau so, wie ihn die App bewegt.
//
//   node scripts/rider-poses.mjs <Ausgabe.json>
import { writeFileSync } from 'node:fs';
import { createServer } from 'vite';

const server = await createServer({ logLevel: 'error', server: { middlewareMode: true, watch: null, hmr: false }, appType: 'custom' });
try {
  const { BufferGeometry, Float32BufferAttribute, MeshBasicMaterial, Vector3 } = await server.ssrLoadModule('three');
  const { Rider } = await server.ssrLoadModule('/src/scene/rider.ts');
  const { RIDER } = await server.ssrLoadModule('/src/scene/tailor.ts');
  // Die Haltung hängt nur an den Gelenken: Ein Dreieck als Körper genügt.
  const body = new BufferGeometry().setIndex([0, 1, 2]);
  for (const [name, size] of [['position', 3], ['leaf', 4], ['skinIndex', 4], ['skinWeight', 4]]) body.setAttribute(name, new Float32BufferAttribute(new Array(size * 3).fill(0), size));
  const plain = new MeshBasicMaterial();
  const rider = new Rider(180, { gloss: plain, moving: plain, body: plain }, { geometry: body, frame: new BufferGeometry(), crank: new BufferGeometry(), inverses: [] });
  const take = (angle, stand, tuck) => {
    rider.crank.angle = angle;
    rider.crank.rate = 8;
    rider.stance.blend.snap(stand);
    rider.crouch.snap(tuck);
    rider.pose();
    return {
      angle, stand, tuck,
      segments: rider.figure.pose.segments.map(({ elements }) => [...elements]),
      shoes: rider.shoes.map((shoe) => { shoe.updateMatrix(); return [...shoe.matrix.elements]; }),
    };
  };
  // Bindehaltung: Rumpf und Arme ruhig, beide Beine gleich, auf halbem Weg zwischen gestreckt und gebeugt.
  const middle = () => {
    take(Math.PI / 2, 0, 0);
    rider.crank.rate = rider.push.value = rider.breath = 0;
    rider.crank.angle = Math.PI / 2;
    rider.pose();
    const { pose } = rider.figure;
    const pitch = 0.2;
    for (const side of [1, -1]) {
      const ankle = new Vector3(side * 0.124, 0.275 + 0.02 + 0.1 * Math.cos(pitch) + 0.115 * Math.sin(pitch), -0.08 + 0.04 + 0.1 * Math.sin(pitch) - 0.115 * Math.cos(pitch));
      pose.leg(side, ankle, pitch, new Vector3(side * 0.06, 0.2, 1));
    }
    return pose.segments.map(({ elements }) => [...elements]);
  };
  const round = Array.from({ length: 8 }, (_, step) => (step / 8) * Math.PI * 2);
  writeFileSync(process.argv[2], JSON.stringify({ rest: RIDER, bind: middle(), poses: [...round.map((angle) => take(angle, 0, 0)), take(Math.PI / 2, 1, 0), take(Math.PI / 2, 0, 1)] }));
} finally {
  await server.close();
}

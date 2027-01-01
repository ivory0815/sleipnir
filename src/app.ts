import { browserAudioEnv, RideAudio } from './audio/rideAudio';
import { Recorder } from './diagnostics/recorder';
import { browserOverpass } from './osm/overpass';
import { browserBluetooth } from './sensors/gatt';
import { KeepAwake } from './lib/keepAwake';
import type { WakeLockEnv } from './lib/wakeLock';
import { createCadenceSource, createHeartRateSource, createTrainerSource } from './sensors/bleSource';
import { createRideDemo, DemoTrainerSource } from './sensors/demoSource';
import type { TrainerControl } from './sensors/trainerControl';
import type { RideInput } from './ride/session';
import type { Settings } from './settings';
import type { SensorSource } from './sensors/types';
import { GhostFinder } from './ride/ghost';
import { SectorFinder } from './ride/sectors';
import { Worlds } from './real/worlds';
import { RouteLibrary } from './ride/routeLibrary';
import { RideStore } from './storage/rideStore';
import { RouteStore } from './storage/routeStore';
import { WorkoutStore } from './storage/workoutStore';
import { WorkoutLibrary } from './workout/library';


/** Womit eine Fahrt läuft. Trittfrequenzsensor und Pulsgurt sind Zugaben. */
export interface RideSensors {
  trainer: SensorSource;
  control: TrainerControl;
  cadence: SensorSource;
  heartRate: SensorSource;
}

/**
 * Alles, was genau einmal existiert und jeden Ansichtswechsel überlebt: die Sensoren mit
 * ihren Verbindungen, das Protokoll, die Display-Sperre, der Ton und die gespeicherten Fahrten.
 */
export function createServices(settings: Settings) {
  const { source: trainer, control } = createTrainerSource();
  const cadence = createCadenceSource();
  const heartRate = createHeartRateSource();
  const diagnosticDemo = new DemoTrainerSource('demo-diagnose', 'Demo-Rolle');
  const rideDemo = createRideDemo();
  const recorder = new Recorder([trainer, cadence, heartRate, diagnosticDemo, rideDemo.trainer, rideDemo.cadence, rideDemo.heartRate]);
  const keepAwake = new KeepAwake(
    {
      wakeLock: (navigator as unknown as { wakeLock?: WakeLockEnv['wakeLock'] }).wakeLock,
      bluetooth: browserBluetooth(),
      document,
    },
    (text) => recorder.note('Display', text),
  );

  const audio = new RideAudio(browserAudioEnv((text) => recorder.note('Ton', text)), settings);

  document.addEventListener('visibilitychange', () => {
    const visible = document.visibilityState === 'visible';
    recorder.note('Seite', visible ? 'sichtbar' : 'verdeckt');
    if (!visible) return;
    trainer.wake();
    cadence.wake();
    heartRate.wake();
  });

  const store = new RideStore();
  const library = new RouteLibrary(new RouteStore());
  const workouts = new WorkoutLibrary(new WorkoutStore());

  return { trainer, control, cadence, heartRate, diagnosticDemo, rideDemo, recorder, keepAwake, audio, store, ghosts: new GhostFinder(store), sectors: new SectorFinder(store), library, overpass: browserOverpass(), /** Echte Strecken 1:1. */ worlds: new Worlds((text) => recorder.note('Echte Strecke', text)), workouts };
}

export type Services = ReturnType<typeof createServices>;

export function readInput(recorder: Recorder, sensors: RideSensors): RideInput {
  const trainer = recorder.stateOf(sensors.trainer).values;
  // Eigene Sensoren gehen den Werten der Rolle vor, solange sie verbunden sind.
  const own = <K extends 'cadence' | 'heartRate'>(source: SensorSource, metric: K): number | null =>
    (source.status.state === 'connected' ? recorder.stateOf(source).values[metric] : trainer[metric]) ?? null;
  return {
    power: trainer.power ?? null,
    cadence: own(sensors.cadence, 'cadence'),
    heartRate: own(sensors.heartRate, 'heartRate'),
    connected: sensors.trainer.status.state === 'connected',
  };
}

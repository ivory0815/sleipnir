import { fed } from './feed';
import { Course } from '../src/ride/course';
import type { RideRecord } from '../src/ride/record';
import { RideRecorder, type RideSink } from '../src/ride/rideRecorder';
import { RideSession, type RideInput } from '../src/ride/session';
import { DEFAULT_SETTINGS } from '../src/settings';

export const RIDING: Omit<RideInput, 'power'> = { cadence: 80, heartRate: 130, connected: true };
/** 29.12.2026, 14:05:00,300 UTC */
export const START = Date.UTC(2026, 11, 29, 14, 5, 0, 300);

/** Fahrt mit Aufzeichnung und künstlicher Uhr. clock.now ist die monotone Uhr, clock.wall die Uhrzeit. */
export function createRecordedRide(sink: RideSink, options: { previous?: RideRecord; wall?: number } = {}) {
  const clock = { now: 5000, wall: options.wall ?? START };
  const session = new RideSession(new Course(), DEFAULT_SETTINGS, options.previous?.snapshot);
  const problems: string[] = [];
  const recorder = new RideRecorder(session, sink, {
    demo: false,
    clock: () => clock.wall,
    previous: options.previous ?? null,
    onProblem: (text) => problems.push(text),
  });
  const frame = (input: Omit<RideInput, 'power'> = RIDING): void => {
    session.advance(clock.now, fed(session, input));
    recorder.tick(clock.now, fed(session, input));
  };
  /** Zeit vergeht ohne Bilder, z. B. weil die Seite verdeckt ist. */
  const pass = (ms: number): void => {
    clock.now += ms;
    clock.wall += ms;
  };
  const run = (seconds: number, input: Omit<RideInput, 'power'> = RIDING, frameMs = 50): void => {
    for (let index = 0; index < Math.round((seconds * 1000) / frameMs); index++) {
      pass(frameMs);
      frame(input);
    }
  };
  frame();
  return { session, recorder, clock, problems, frame, pass, run };
}

/** 90 s Fahrt, 60 s Pause, 60 s Fahrt, davon 20 s ohne Puls. */
export function rideWithPause(sink: RideSink = { save: async () => {} }) {
  const ride = createRecordedRide(sink);
  ride.run(90);
  ride.session.pause();
  ride.run(60);
  ride.session.resume();
  ride.run(40, { ...RIDING, cadence: 95, heartRate: 151 });
  ride.run(20, { ...RIDING, heartRate: null });
  return ride;
}

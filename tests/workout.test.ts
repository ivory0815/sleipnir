import { fed } from './feed';
import 'fake-indexeddb/auto';
import { Decoder, Stream } from '@garmin/fitsdk';
import { describe, expect, it } from 'vitest';
import { createBackup, parseBackup } from '../src/export/backup';
import { createFit } from '../src/export/fit';
import { lapsOf } from '../src/export/laps';
import { FuelAdvisor } from '../src/ride/fuel';
import { closeRide, type RideRecord } from '../src/ride/record';
import { RideRecorder, type RideSink } from '../src/ride/rideRecorder';
import type { Route } from '../src/ride/route';
import { BUILT_IN, FJELL } from '../src/ride/routes';
import { RideSession, type PowerMode, type RideInput } from '../src/ride/session';
import { DEFAULT_SETTINGS, parseSettings, type Settings } from '../src/settings';
import { RideStore } from '../src/storage/rideStore';
import { WorkoutStore } from '../src/storage/workoutStore';
import { cueText, remaining } from '../src/ui/trainingPanel';
import { courseForWorkout } from '../src/workout/course';
import { addToGroup, copyOf, duplicateAt, insertAfter, itemAt, moveAt, newBlock, newGroup, newWorkout, removeAt, replaceAt } from '../src/workout/edit';
import { WorkoutLibrary } from '../src/workout/library';
import { checkWorkoutResult, fulfilment, ftpProposal, isComplete } from '../src/workout/result';
import { inBand, newWorkoutState, WorkoutRun, type WorkoutEvent } from '../src/workout/run';
import { TEMPLATES } from '../src/workout/templates';
import { checkWorkout, stepsOf, totalSeconds, workoutProblem, type BlockKind, type Workout, type WorkoutBlock } from '../src/workout/workout';

const START = Date.UTC(2026, 11, 29, 14, 5, 0, 300);
const block = (kind: BlockKind, seconds: number, percent: number, cadence: number | null = null): WorkoutBlock => ({ type: 'block', kind, seconds, target: { unit: 'ftp', value: percent }, cadence });
const plan = (...items: Workout['items']): Workout => ({ id: 'eigen-test', name: 'Probe', createdAt: 1, items });
/** 60 s bei 100 W, zweimal 40 s bei 200 W und 30 s bei 100 W, 50 s bei 90 W: zusammen 250 s. */
const SHORT = plan(block('warmup', 60, 50), { type: 'group', repeat: 2, blocks: [block('work', 40, 100), block('rest', 30, 50)] }, block('cooldown', 50, 45));

interface Options { mode?: PowerMode; previous?: RideRecord; sink?: RideSink; settings?: Partial<Settings>; wall?: number; route?: Route }

/** Trainingsfahrt mit künstlicher Uhr, verdrahtet wie in der Fahrtansicht. */
function ride(workout: Workout, { mode = 'erg', previous, sink = { save: async () => {} }, settings: extra = {}, wall = START, route = FJELL }: Options = {}) {
  const settings: Settings = { ...DEFAULT_SETTINGS, ...extra };
  const clock = { now: 5000, wall };
  const session = new RideSession(route, settings, previous?.snapshot);
  if (!previous) {
    session.workout = newWorkoutState(workout, settings.ftpWatts);
    session.mode = mode;
  }
  const recorder = new RideRecorder(session, sink, { demo: false, clock: () => clock.wall, previous: previous ?? null });
  const run = new WorkoutRun(session, session.workout!);
  const fuel = new FuelAdvisor(session, settings, run);
  const log: { event: WorkoutEvent; at: number; shown: number }[] = [];
  const hints: number[] = [];
  const frame = (input: Omit<RideInput, 'power'>): void => {
    const measured = fed(session, input);
    session.advance(clock.now, fed(session, measured));
    recorder.tick(clock.now, fed(session, measured));
    const event = run.update(input.cadence);
    if (event) log.push({ event, at: session.seconds, shown: run.current?.seconds ?? -1 });
    if (fuel.update()) hints.push(session.seconds);
  };
  const go = (seconds: number, cadence: number | null = 80, frameMs = 50): void => {
    for (let index = 0; index < Math.round((seconds * 1000) / frameMs); index++) {
      clock.now += frameMs;
      clock.wall += frameMs;
      frame({ cadence, heartRate: 130, connected: true });
    }
  };
  frame({ cadence: null, heartRate: 130, connected: true });
  return { session, recorder, run, log, hints, go, clock, state: session.workout! };
}

function decode(bytes: Uint8Array) {
  const decoder = new Decoder(Stream.fromByteArray(Array.from(bytes)));
  expect(decoder.checkIntegrity()).toBe(true);
  const times: number[] = [];
  const { messages, errors } = decoder.read({
    mesgListener: (_: number, message: object) => {
      if ('timestamp' in message) times.push((message.timestamp as Date).getTime());
    },
  });
  expect(errors).toEqual([]);
  expect(times).toEqual([...times].sort((a, b) => a - b));
  return messages as unknown as Record<string, Record<string, unknown>[]>;
}
const ms = (value: unknown): number => (value as Date).getTime();

describe('Trainings', () => {
  it('Vorlagen dauern 20 bis 60 min, beginnen und enden locker und liegen im erlaubten Bereich', () => {
    expect(new Set(TEMPLATES.map(({ id }) => id)).size).toBe(TEMPLATES.length);
    for (const template of TEMPLATES) {
      const steps = stepsOf(template, 200);
      expect(totalSeconds(steps)).toBeGreaterThanOrEqual(20 * 60);
      expect(totalSeconds(steps)).toBeLessThanOrEqual(60 * 60);
      expect([steps[0]!.kind, steps.at(-1)!.kind]).toEqual(['warmup', 'cooldown']);
      expect(checkWorkout({ ...template, id: 'eigen-x' })).toMatchObject({ items: template.items });
    }
  });

  it('löst Wiederholungen auf und rechnet Prozent mit der FTP, Watt nicht', () => {
    const steps = stepsOf(plan(block('warmup', 60, 50), { type: 'group', repeat: 2, blocks: [block('work', 40, 100), { ...block('rest', 30, 0), target: { unit: 'watts', value: 110 } }] }), 250);
    expect(steps.map(({ watts }) => watts)).toEqual([125, 250, 110, 250, 110]);
    expect(steps.map(({ round }) => round)).toEqual([null, [1, 2], [1, 2], [2, 2], [2, 2]]);
  });

  it('weist Beschädigtes ab', () => {
    expect(checkWorkout(SHORT)).toEqual(SHORT);
    for (const bad of [
      null, { ...SHORT, id: 'sweetspot' }, { ...SHORT, name: ' ' }, { ...SHORT, items: [] }, plan(block('work', 5, 100)), plan(block('work', 60, 300)),
      plan(block('work', 60, 100, 10)), plan({ type: 'group', repeat: 0, blocks: [block('work', 60, 100)] }), plan({ type: 'group', repeat: 2, blocks: [] }),
      plan({ ...block('work', 60, 100), kind: 'toString' as BlockKind }), { ...SHORT, items: 'x' },
    ]) expect(checkWorkout(bad)).toBeNull();
    expect(workoutProblem(plan({ type: 'group', repeat: 30, blocks: Array.from({ length: 7 }, () => block('work', 10, 100)) }))).toContain('200');
    expect(workoutProblem(plan(block('work', 7200, 50), block('work', 7200, 50), block('work', 10, 50)))).toContain('4 Stunden');
  });
});

describe('Editor', () => {
  const items = SHORT.items;
  it('ändert, verschiebt, verdoppelt und entfernt, ohne die Vorlage anzufassen', () => {
    const before = JSON.stringify(items);
    expect(replaceAt(items, [1, 0], block('work', 99, 90)).items[1]).toMatchObject({ blocks: [{ seconds: 99 }, { seconds: 30 }] });
    const down = moveAt(items, [0], 1);
    expect([down.items.map(({ type }) => type), down.path]).toEqual([['group', 'block', 'block'], [1]]);
    expect(moveAt(items, [0], -1)).toEqual({ items, path: [0] });
    expect(moveAt(items, [1, 0], 1).items[1]).toMatchObject({ blocks: [{ kind: 'rest' }, { kind: 'work' }] });
    const twice = duplicateAt(items, [1]);
    expect([twice.items.length, twice.path]).toEqual([4, [2]]);
    expect(twice.items[2]).toEqual(items[1]);
    expect(twice.items[2]).not.toBe(items[1]);
    const once = removeAt(items, [1, 1]);
    expect(once.path).toEqual([1, 0]);
    // Der letzte Block nimmt die Gruppe mit.
    expect(removeAt(once.items, [1, 0]).items.map(({ type }) => type)).toEqual(['block', 'block']);
    expect(removeAt([items[0]!], [0])).toEqual({ items: [], path: null });
    expect(JSON.stringify(items)).toBe(before);
  });

  it('fügt hinter der Auswahl ein, Gruppen nie in Gruppen', () => {
    expect(insertAfter(items, [1, 0], newBlock()).path).toEqual([1, 1]);
    expect(insertAfter(items, [1, 0], newGroup())).toMatchObject({ path: [2] });
    expect(insertAfter([], null, newBlock())).toMatchObject({ path: [0] });
    const added = addToGroup(items, 1, newBlock());
    expect(added.path).toEqual([1, 2]);
    expect(itemAt(added.items, [1, 2])).toEqual(newBlock());
    expect(itemAt(items, [0, 1])).toBeNull();
    expect(checkWorkout(newWorkout(5))).not.toBeNull();
  });
});

describe('Ablauf', () => {
  it('beginnt mit dem ersten Tritt und stellt die Ziele genau zum Wechsel ein', () => {
    const { session, run, state, go } = ride(SHORT);
    expect(session.targetWatts).toBe(100);
    go(20, null);
    expect(state.started).toBe(false);
    expect(run.left).toBe(60);
    go(59);
    expect([state.index, session.watts]).toEqual([0, 100]);
    go(1.5);
    expect([state.index, session.watts]).toEqual([1, 200]);
    go(40);
    expect([state.index, session.watts]).toEqual([2, 100]);
    go(200);
    expect(run.finished).toBe(true);
    expect(run.target).toBeNull();
    // Danach geht die Fahrt frei weiter.
    expect(session.running).toBe(true);
    expect(session.watts).toBe(90);
    // Jede Dauer stimmt genau, auch über viele Blöcke läuft nichts auseinander.
    for (const lap of state.laps) expect(lap.end - lap.start).toBeCloseTo(lap.planned, 6);
  });

  it('sagt jeden Wechsel 10 s vorher an und zählt 3, 2, 1', () => {
    const { log, go } = ride(SHORT);
    go(255);
    const expected = ['up', 'down', 'up', 'down', 'down', 'down'].flatMap((event, index) => (index < 5 ? [event, 'count', 'count', 'count', 'change'] : []));
    // Vorletzter Wechsel: 100 auf 90 W; der letzte beendet das Training.
    expect(log.map(({ event }) => event)).toEqual(['change', ...expected, 'down', 'count', 'count', 'count', 'change']);
    const [up, three, two, one, change] = log.slice(1, 6);
    expect(change!.at - up!.at).toBeCloseTo(10, 0);
    expect([up, three, two, one].map((entry) => entry!.shown)).toEqual([10, 3, 2, 1]);
  });

  it('nennt Ansage und Restzeit passend zum Modus', () => {
    const cue = { phase: 'soon', watts: 220, same: false, seconds: 8 } as const;
    expect(cueText(cue, true)).toBe('In 8 s: 220 W');
    expect(cueText({ ...cue, same: true }, true)).toBe('220 W bleibt');
    expect(cueText({ ...cue, watts: null }, true)).toBe('In 8 s geschafft');
    expect(cueText({ ...cue, phase: 'done' }, true)).toBe('Jetzt 220 W');
    expect(cueText({ ...cue, phase: 'done' }, false)).toBe('Fahr 220 W');
    expect(cueText({ ...cue, phase: 'done', same: true }, true)).toBe('Weiter mit 220 W');
    expect([remaining(59.2), remaining(0.1), remaining(0)]).toEqual(['1:00', '0:01', '0:00']);
  });

  it('steht in der Pause still, auch mitten im Countdown', () => {
    const { session, run, log, state, go } = ride(SHORT);
    go(54);
    expect(run.current).toMatchObject({ phase: 'soon', watts: 200 });
    const [left, events] = [run.left, log.length];
    session.pause();
    go(300);
    expect([run.left, log.length, state.index]).toEqual([left, events, 0]);
    session.resume();
    go(7);
    expect(state.index).toBe(1);
  });

  it('überspringt Blöcke, der nächste dauert trotzdem ganz', () => {
    const { session, run, state, go } = ride(SHORT);
    go(20);
    run.skip();
    expect([state.index, session.targetWatts, run.current?.phase]).toEqual([1, 200, 'done']);
    expect(run.left).toBe(40);
    expect(isComplete(state.laps[0]!)).toBe(false);
    for (let index = 0; index < 10; index++) run.skip();
    expect(run.finished).toBe(true);
    expect(state.laps).toHaveLength(6);
    const early = ride(SHORT);
    early.run.skip();
    expect(early.state).toMatchObject({ started: true, index: 1 });
  });

  it('ändert die Intensität in 5-%-Schritten zwischen 50 und 150 %, sofort und für alle weiteren Blöcke', () => {
    const { session, run, state, go } = ride(SHORT);
    go(5);
    run.changeIntensity(5);
    expect([state.intensity, session.targetWatts]).toEqual([105, 105]);
    go(57);
    expect(session.targetWatts).toBe(210);
    for (let index = 0; index < 20; index++) run.changeIntensity(5);
    expect([state.intensity, session.targetWatts]).toEqual([150, 300]);
    for (let index = 0; index < 40; index++) run.changeIntensity(-5);
    expect([state.intensity, session.targetWatts]).toEqual([50, 100]);
  });

  it('passt während der Ansage auch das Angesagte an', () => {
    const { session, run, go } = ride(SHORT);
    go(54);
    run.changeIntensity(10);
    expect(run.current).toMatchObject({ phase: 'soon', watts: 220 });
    go(8);
    expect(session.targetWatts).toBe(220);
  });

  it('hält einen langen Aussetzer der Anzeige aus', () => {
    const { state, go } = ride(plan(...Array.from({ length: 8 }, () => block('work', 10, 100))));
    go(40, 80, 1900);
    expect(state.laps.map(({ planned, start, end }) => Math.abs(end - start - planned) < 1e-6)).not.toContain(false);
    expect(state.index).toBe(Math.floor((state.laps.at(-1)!.end - state.laps[0]!.start) / 10));
  });
});

describe('Zielbereich', () => {
  it('erlaubt 10 %, mindestens 15 W', () => {
    expect([inBand(185, 200), inBand(179, 200), inBand(86, 100), inBand(84, 100)]).toEqual([true, false, true, false]);
  });

  it('Umschalten zwischen Strecke und ERG behält das Ziel', () => {
    const { session, run, go } = ride(SHORT, { mode: 'sim' });
    go(70, 75);
    session.mode = 'erg';
    run.modeChanged();
    expect(session.targetWatts).toBe(200);
    expect(cueText(run.current!, true)).toBe('Jetzt 200 W');
  });
});

describe('Trink-Erinnerungen im Training', () => {
  it('kommen in der Erholung und nie in eine Ansage hinein', () => {
    const { hints, state, go } = ride(plan(block('warmup', 300, 50), { type: 'group', repeat: 6, blocks: [block('work', 150, 100), block('rest', 150, 50)] }), { settings: { drinkMinutes: 5 } });
    go(2110);
    expect(hints.length).toBeGreaterThanOrEqual(3);
    for (const at of hints) {
      const lap = [...state.laps].find(({ start, end }) => at > start && at <= end)!;
      expect(lap.kind).toBe('rest');
      expect(lap.end - at).toBeGreaterThan(10);
    }
  });

  it('kommen in einem langen harten Block spätestens nach dem Aufschub', () => {
    const { hints, go } = ride(plan(block('work', 3600, 100)), { settings: { drinkMinutes: 5 } });
    go(600);
    expect(hints.length).toBe(1);
  });
});

describe('Wiederherstellung', () => {
  it('geht nach dem Neuladen im selben Block mit Restzeit, Intensität und Handkorrektur weiter', async () => {
    const store = new RideStore('training-absturz');
    const first = ride(SHORT, { mode: 'sim', sink: store });
    first.go(61);
    first.run.changeIntensity(-5);
    first.session.targetWatts += 5;
    first.go(14);
    await first.recorder.flush();
    const [meta] = await store.list();
    const previous = (await store.load(meta!.id))!;
    expect(previous.workout).toMatchObject({ name: 'Probe', blocks: 6, laps: [{ kind: 'warmup' }, { kind: 'work' }] });

    const again = ride(SHORT, { previous, sink: store, wall: previous.endedAt + 600_000, settings: { ftpWatts: 300 } });
    expect(again.state).toMatchObject({ index: 1, intensity: 95, ftpWatts: 200 });
    expect(Math.abs(again.run.left - first.run.left)).toBeLessThan(1.1);
    expect(again.session.targetWatts).toBe(first.session.targetWatts);
    expect(again.session.mode).toBe('sim');
    again.go(260);
    expect(again.run.finished).toBe(true);
    const record = again.recorder.finish();
    expect(record.workout!.laps.map(isComplete)).toEqual(Array(6).fill(true));
    expect(record.snapshot).toBeNull();
    const lap = record.workout!.laps[1]!;
    expect(lap.averageWatts).toBeGreaterThan(150);
    expect(await again.recorder.store()).toBe(true);
    expect((await store.load(record.id))!.workout).toEqual(record.workout);
  });

  it('kündigt einen im Countdown unterbrochenen Wechsel noch einmal an', () => {
    const first = ride(SHORT);
    first.go(55);
    const previous = { ...first.recorder.finish(), snapshot: JSON.parse(JSON.stringify(first.session.snapshot())) };
    const again = ride(SHORT, { previous });
    again.go(1);
    expect(again.run.current).toMatchObject({ phase: 'soon', watts: 200 });
  });

  it('eine Sicherung ist unabhängig vom weiteren Verlauf', () => {
    const { session, go } = ride(SHORT);
    go(70);
    const saved = session.snapshot();
    const text = JSON.stringify(saved);
    go(100);
    expect(JSON.stringify(saved)).toBe(text);
  });

  it('eine abgebrochene Fahrt behält ihr Training auch beim bloßen Speichern', () => {
    const { recorder, session, go } = ride(SHORT);
    go(80);
    const open: RideRecord = { ...recorder.finish(), state: 'active', snapshot: session.snapshot() };
    expect(closeRide(open).workout).toMatchObject({ laps: [{ kind: 'warmup' }, { kind: 'work' }] });
  });

  it('freie Fahrten tragen kein Training', () => {
    const session = new RideSession(FJELL, DEFAULT_SETTINGS);
    expect(session.snapshot()).not.toHaveProperty('workout');
  });
});

describe('Zielerfüllung', () => {
  it('misst die Zeit im Zielbereich und zählt ganze Blöcke', () => {
    const { recorder, run, session, go } = ride(SHORT);
    go(80);
    go(10, null);
    go(11);
    run.skip();
    session.targetWatts = 150;
    go(20);
    const { workout } = recorder.finish();
    const result = fulfilment(workout!);
    expect(result).toMatchObject({ blocks: 6, complete: 2 });
    // 101 s mit 10 s Stillstand im Ziel, dann 20 s mit falscher Wattzahl.
    expect(result.share).toBeCloseTo(91 / 121, 1);
    expect(workout!.laps[3]).toMatchObject({ averageWatts: 150, onTarget: 0, targetWatts: 200 });
  });

  const test = plan(block('warmup', 60, 50), block('test', 1200, 100), block('cooldown', 60, 45));
  it('schlägt nach einem ganzen Test 95 % der mittleren Leistung vor', () => {
    const { session, recorder, go } = ride(test);
    go(61);
    session.targetWatts = 230;
    go(1270);
    const record = recorder.finish();
    expect(ftpProposal(record)).toEqual({ averageWatts: expect.closeTo(230, 0), ftpWatts: 219, paused: false });
    expect(fulfilment(record.workout!).share).toBe(1);
  });

  it('schlägt nach Abbruch, bei zu kurzem Test und ohne Test nichts vor, eine Pause wird vermerkt', () => {
    const broken = ride(test);
    broken.go(900);
    expect(ftpProposal(broken.recorder.finish())).toBeNull();
    const brief = ride(plan(block('test', 600, 100)));
    brief.go(610);
    expect(ftpProposal(brief.recorder.finish())).toBeNull();
    const none = ride(SHORT);
    none.go(255);
    expect(ftpProposal(none.recorder.finish())).toBeNull();
    const rested = ride(test);
    rested.go(500);
    rested.session.pause();
    rested.go(120);
    rested.session.resume();
    rested.go(800);
    expect(ftpProposal(rested.recorder.finish())).toMatchObject({ paused: true });
  });
});

describe('FIT mit Runden', () => {
  function recorded(after = 30) {
    const parts = ride(SHORT);
    parts.go(5, null);
    parts.go(75);
    parts.session.pause();
    parts.go(45);
    parts.session.resume();
    parts.go(176 + after);
    return parts.recorder.finish();
  }

  it('eine Runde je Block, dazu die freie Fahrt danach; Summen und Zeiten passen zur ganzen Fahrt', () => {
    const record = recorded();
    const messages = decode(createFit(record));
    const laps = messages['lapMesgs']!;
    const [session] = messages['sessionMesgs']!;
    expect(laps.map(({ intensity }) => intensity)).toEqual(['warmup', 'interval', 'recovery', 'interval', 'recovery', 'cooldown', 'active']);
    expect(laps.map(({ messageIndex }) => messageIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(laps.map(({ lapTrigger }) => lapTrigger)).toEqual([...Array(6).fill('time'), 'sessionEnd']);
    expect(session).toMatchObject({ numLaps: 7, firstLapIndex: 0 });
    const sum = (key: string): number => laps.reduce((total, lap) => total + (lap[key] as number), 0);
    expect(sum('totalTimerTime')).toBeCloseTo(session!['totalTimerTime'] as number, 1);
    expect(sum('totalDistance')).toBeCloseTo(session!['totalDistance'] as number, 0);
    expect(Math.abs(sum('totalWork') - (session!['totalWork'] as number))).toBeLessThan(150);
    // Die Pause von 45 s liegt in der zweiten Runde.
    expect(laps[1]!['totalElapsedTime'] as number).toBeGreaterThan(84);
    expect(laps[1]!['totalTimerTime']).toBeCloseTo(40, 1);
    laps.forEach((lap, index) => {
      expect(lap['totalElapsedTime'] as number).toBeGreaterThanOrEqual(lap['totalTimerTime'] as number);
      if (index > 0) expect(ms(lap['startTime'])).toBe(ms(laps[index - 1]!['timestamp']));
    });
    expect(ms(laps[0]!['startTime'])).toBe(ms(session!['startTime']));
    expect(ms(laps.at(-1)!['timestamp'])).toBe(ms(session!['timestamp']));
    const watts = laps.map(({ avgPower }) => avgPower as number);
    [92, 200, 100, 200, 100, 90, 90].forEach((expected, index) => expect(Math.abs(watts[index]! - expected)).toBeLessThanOrEqual(5));
    expect(messages['recordMesgs']).toHaveLength(record.samples.length);
  });

  it('endet das Training mit der Fahrt oder wird abgebrochen, bleibt keine leere Runde', () => {
    const { go, recorder } = ride(SHORT);
    go(110);
    const laps = decode(createFit(recorder.finish()))['lapMesgs']!;
    expect(laps.map(({ lapTrigger }) => lapTrigger)).toEqual(['time', 'time', 'sessionEnd']);
  });

  it('mehrfaches Überspringen ergibt keine Runden ohne Dauer', () => {
    const { go, run, recorder } = ride(SHORT);
    go(20);
    run.skip();
    run.skip();
    run.skip();
    go(20);
    const record = recorder.finish();
    expect(record.workout!.laps).toHaveLength(4);
    const laps = decode(createFit(record))['lapMesgs']!;
    expect(laps.map(({ lapTrigger, intensity }) => [lapTrigger, intensity])).toEqual([['manual', 'warmup'], ['sessionEnd', 'interval']]);
  });

  it('ohne ersten Tritt oder ohne Training gibt es genau eine Runde', () => {
    const { go, recorder } = ride(SHORT);
    go(10, null);
    expect(lapsOf(recorder.finish())).toHaveLength(1);
    const { workout: _, ...free } = recorded();
    const [lap] = decode(createFit(free))['lapMesgs']!;
    expect(lap).not.toHaveProperty('intensity');
  });
});

describe('Strecke zum Training', () => {
  const pass = BUILT_IN.find(({ id }) => id === 'wolkenpass')!;
  const steps = stepsOf(TEMPLATES.find(({ id }) => id === 'schwelle')!, 200);

  it('macht eine zu kurze Strecke von A nach B zum Pendel, das nie endet', () => {
    const there = courseForWorkout(pass, steps);
    expect(there).toMatchObject({ id: pass.id, name: pass.name, loop: true, length: pass.length * 2 });
    for (const at of [0, 500, 3210, 9000, pass.length - 30]) {
      expect(there.heightAt(at)).toBeCloseTo(pass.heightAt(at), 0);
      expect(there.heightAt(2 * pass.length - at)).toBeCloseTo(pass.heightAt(at), 0);
      expect(there.plan(2 * pass.length - at).x).toBeCloseTo(pass.plan(at).x, 0);
    }
    for (let at = 0; at < there.length; at += 20) {
      expect(Math.abs(there.gradeAt(at))).toBeLessThan(0.16);
      const [a, b] = [there.at(at), there.at(at + 1)];
      expect(Math.hypot(b.x - a.x, b.z - a.z)).toBeLessThan(1.05);
    }
  });

  it('lässt Rundkurse und lange Strecken, wie sie sind', () => {
    expect(courseForWorkout(FJELL, steps)).toBe(FJELL);
    expect(courseForWorkout(pass, steps.slice(0, 1))).toBe(pass);
  });

  it('fährt über den Wendepunkt hinaus weiter', () => {
    const { session, run, go } = ride(plan(block('work', 7200, 150)), { route: courseForWorkout(pass, stepsOf(plan(block('work', 7200, 150)), 200)) });
    go(5400, 80, 200);
    expect(session.summary().distance).toBeGreaterThan(pass.length + 1000);
    expect([session.finished, run.finished]).toEqual([false, false]);
  });
});

describe('Speichern', () => {
  it('eigene Trainings: anlegen, ändern, kopieren, löschen', async () => {
    const store = new WorkoutStore('trainings-test');
    const library = new WorkoutLibrary(store);
    await library.load();
    const mine = newWorkout(10);
    await library.save(mine);
    await library.save({ ...mine, name: 'Dienstag' });
    const copy = copyOf(TEMPLATES[2]!, 20);
    expect(copy.name).toBe(`${TEMPLATES[2]!.name} (Kopie)`);
    await library.save(copy);
    await expect(library.save({ ...mine, items: [] })).rejects.toThrow('nicht vollständig');
    const fresh = new WorkoutLibrary(store);
    await fresh.load();
    expect(fresh.own.map(({ name }) => name)).toEqual(['Dienstag', copy.name]);
    expect(fresh.find('sweetspot')?.name).toBe(TEMPLATES[2]!.name);
    expect(fresh.find('')).toBeNull();
    await fresh.remove(mine.id);
    expect(await store.list()).toEqual([copy]);
  });

  it('Lesefehler werden gemeldet und beim nächsten Mal wiederholt', async () => {
    let broken = true;
    const library = new WorkoutLibrary({ list: async () => (broken ? Promise.reject(new Error('weg')) : [SHORT]), save: async () => {}, remove: async () => {} });
    await library.load();
    expect(library.problem).toContain('weg');
    broken = false;
    await library.load();
    expect([library.problem, library.own]).toEqual([null, [SHORT]]);
  });

  it('Backup trägt Trainings und Ergebnisse, die FIT-Datei bleibt bytegleich', () => {
    const { go, recorder } = ride(SHORT);
    go(255);
    const record = recorder.finish();
    const text = createBackup([record], DEFAULT_SETTINGS, START, [], [SHORT]);
    const backup = parseBackup(text);
    expect(backup).toMatchObject({ workouts: [SHORT], damagedWorkouts: 0 });
    expect(backup.rides).toEqual([record]);
    expect(createFit(backup.rides[0]!)).toEqual(createFit(record));
    const data = JSON.parse(text);
    data.workouts.push({ id: 'eigen-kaputt' });
    data.rides[0].workout.laps[0].end = 'x';
    const damaged = parseBackup(JSON.stringify(data));
    expect(damaged).toMatchObject({ workouts: [SHORT], damagedWorkouts: 1, damaged: 0 });
    // Ein kaputtes Ergebnis kostet nur die Auswertung, nicht die Fahrt.
    expect(damaged.rides[0]).not.toHaveProperty('workout');
    delete data.workouts;
    expect(parseBackup(JSON.stringify(data)).workouts).toEqual([]);
    expect(checkWorkoutResult({ ...record.workout, ftpWatts: 0 })).toBeNull();
  });

  it('Einstellungen: ohne Zutun freie Fahrt, Unsinn fällt zurück', () => {
    expect(DEFAULT_SETTINGS).toMatchObject({ workout: '', workoutMode: 'erg' });
    expect(parseSettings('{"workout":"sweetspot","workoutMode":"sim"}')).toMatchObject({ workout: 'sweetspot', workoutMode: 'sim' });
    expect(parseSettings('{"workout":5,"workoutMode":"x"}')).toMatchObject({ workout: '', workoutMode: 'erg' });
  });
});

import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { GrainStream, sliceBank, type GrainBank } from '../src/audio/grains';
import { birdsAt, brookAt, chainAccent, chainRate, CHAINRING_TEETH, freewheelRate, rideScene, volumeGain } from '../src/audio/mix';
import { RideAudio, silentScene, type SoundSettings } from '../src/audio/rideAudio';
import { GRAIN_FILES, LOOP_FILES } from '../src/audio/sounds';
import { BEWUCHS, FJELL_SPANS, WALD } from '../src/erfunden/bewuchs';
import { BRIDGE_AT } from '../src/erfunden/fjell';

/** Merkt sich Verbindungen und Aufträge; die Uhr stellt der Test. */
class FakeParam {
  value = 1;
  events: { value: number; at: number }[] = [];
  setTargetAtTime(value: number, at: number): void {
    if (!Number.isFinite(value) || !Number.isFinite(at)) throw new TypeError('nicht endlich');
    this.events.push({ value, at });
  }
  cancelScheduledValues(at: number): void {
    this.events = this.events.filter((event) => event.at < at);
  }
  get goal(): number {
    return this.events.at(-1)?.value ?? this.value;
  }
}
class FakeNode {
  outputs: FakeNode[] = [];
  gain = new FakeParam();
  frequency = new FakeParam();
  pan = new FakeParam();
  Q = new FakeParam();
  type = '';
  buffer: { duration: number } | null = null;
  loop = false;
  loopStart = 0;
  loopEnd = 0;
  startedAt: number | null = null;
  stopped = false;
  onended: (() => void) | null = null;
  constructor(readonly kind: string) {}
  connect(to: FakeNode): FakeNode {
    this.outputs.push(to);
    return to;
  }
  disconnect(): void {
    this.outputs = [];
  }
  start(at = 0): void {
    if (this.startedAt !== null) throw new Error('zweimal gestartet');
    this.startedAt = at;
  }
  stop(): void {
    this.stopped = true;
  }
}
class FakeContext extends EventTarget {
  state = 'suspended';
  currentTime = 0;
  sampleRate = 48_000;
  destination = new FakeNode('destination');
  nodes: FakeNode[] = [];
  buffers = 0;
  resumes = 0;
  closed = false;
  private make(kind: string): FakeNode {
    const node = new FakeNode(kind);
    this.nodes.push(node);
    return node;
  }
  createGain = () => this.make('gain');
  createBiquadFilter = () => this.make('filter');
  createStereoPanner = () => this.make('panner');
  createBufferSource = () => this.make('source');
  createMediaElementSource = (_element: unknown) => this.make('media');
  createBuffer(_channels: number, length: number, rate: number) {
    this.buffers++;
    const data = new Float32Array(length);
    return { duration: length / rate, sampleRate: rate, length, getChannelData: () => data };
  }
  decodeAudioData(data: ArrayBuffer, done: (buffer: unknown) => void) {
    const buffer = { duration: data.byteLength, sampleRate: 48_000, getChannelData: () => new Float32Array(48_000 * 3).fill(0.1) };
    done(buffer);
    return Promise.resolve(buffer);
  }
  async resume() {
    this.resumes++;
    this.state = 'running';
  }
  async suspend() {
    this.state = 'suspended';
  }
  async close() {
    this.closed = true;
    this.state = 'closed';
  }
  /** Laufende Quellen; ausgespielte melden sich wie im Browser ab. */
  playing(kind: 'loop' | 'short'): FakeNode[] {
    return this.nodes.filter((node) => node.kind === 'source' && node.outputs.length > 0 && !node.stopped && node.loop === (kind === 'loop'));
  }
  pass(seconds: number): void {
    this.currentTime += seconds;
    for (const node of this.playing('short')) {
      if (node.startedAt! + node.buffer!.duration < this.currentTime) node.onended?.();
    }
  }
}

async function setup(options: Partial<SoundSettings> = {}, load: (url: string) => Promise<ArrayBuffer> = async () => new ArrayBuffer(1)) {
  const settings: SoundSettings = { sound: true, signalVolume: 100, rideVolume: 100, ambienceVolume: 100, ...options };
  const contexts: FakeContext[] = [];
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' as DocumentVisibilityState });
  const notes: string[] = [];
  const audio = new RideAudio(
    {
      createContext() {
        const context = new FakeContext();
        contexts.push(context);
        return context as unknown as AudioContext;
      },
      load,
      document: page as unknown as Document,
      note: (text) => notes.push(text),
    },
    settings,
  );
  const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
  const ride = (seconds: number, speed = 8, cadence = 80, along = 1300): void => {
    for (let step = 0; step < seconds * 10; step++) {
      contexts.at(-1)!.pass(0.1);
      audio.update(rideScene(speed, cadence, along));
    }
  };
  return { audio, settings, contexts, page, notes, settle, ride };
}

/** Ein kurzer Impuls je Anschlag: Lage und Zahl lassen sich zählen. */
const impulses: GrainBank = { sampleRate: 48_000, grains: [Float32Array.of(1, 0, 0), Float32Array.of(1, 0, 0)] };

function onsets(stream: GrainStream, pieces: number, rate: number, frames = 7200): number[] {
  const found: number[] = [];
  const target = new Float32Array(stream.size(frames));
  for (let piece = 0; piece < pieces; piece++) {
    stream.render(target, frames, rate, rate);
    for (const [index, value] of target.entries()) if (value > 0) found.push(piece * frames + index);
  }
  return found;
}

describe('Anschläge', () => {
  it.each([12.5, 53.3, 79.4, 150])('%f je Sekunde: gleichmäßig, auch über Stückgrenzen', (rate) => {
    const times = onsets(new GrainStream(impulses), 100, rate);
    expect(Math.abs(times.length - 15 * rate)).toBeLessThanOrEqual(1);
    const gaps = times.slice(1).map((time, index) => time - times[index]!);
    for (const gap of gaps) expect(Math.abs(gap - 48_000 / rate)).toBeLessThanOrEqual(1);
  });

  it('gleitet zwischen zwei Raten ohne Sprung', () => {
    const stream = new GrainStream(impulses);
    const target = new Float32Array(stream.size(48_000));
    stream.render(target, 48_000, 40, 80);
    expect(stream.count).toBeGreaterThan(56);
    expect(stream.count).toBeLessThan(62);
  });

  it('wiederholt nie denselben Anschlag direkt', () => {
    const bank: GrainBank = { sampleRate: 1000, grains: [1, 2, 3].map((value) => Float32Array.of(value)) };
    const stream = new GrainStream(bank);
    const target = new Float32Array(stream.size(10_000));
    stream.render(target, 10_000, 20, 20);
    const picks = [...target].filter((value) => value > 0);
    expect(picks.length).toBeGreaterThan(190);
    expect(picks.every((value, index) => index === 0 || value !== picks[index - 1])).toBe(true);
  });

  it('schneidet die Datei in Anschläge', () => {
    const bank = sliceBank(new Float32Array(4800), 48_000, { slot: 0.05, length: 0.02, count: 9 });
    expect(bank.grains.map(({ length }) => length)).toEqual([960, 960]);
    expect(() => sliceBank(new Float32Array(10), 48_000, { slot: 0.05, length: 0.02, count: 9 })).toThrow();
  });
});

describe('Mischung', () => {
  it('Kettenglieder folgen der Trittfrequenz, zwei Betonungen je Umdrehung', () => {
    expect(chainRate(90)).toBe(1.5 * CHAINRING_TEETH);
    const accents = Array.from({ length: CHAINRING_TEETH }, (_, link) => chainAccent(link));
    expect(accents.filter((value) => value === Math.max(...accents)).length).toBe(2);
    expect(chainAccent(CHAINRING_TEETH + 3)).toBe(chainAccent(3));
  });

  it('Freilauf klickt nur beim Rollen ohne Treten, im Takt des Tempos', () => {
    expect(rideScene(8, 80, 0).levels.freewheel).toBe(0);
    expect(rideScene(8, 0, 0).levels).toMatchObject({ chain: 0 });
    expect(rideScene(8, 0, 0).levels.freewheel).toBeGreaterThan(0);
    expect(rideScene(0, 0, 0).levels).toMatchObject({ freewheel: 0, wind: 0, tyres: 0, chain: 0 });
    expect(freewheelRate(10)).toBeCloseTo(2 * freewheelRate(5));
  });

  it('Wind wächst mit dem Tempo, bleibt aber begrenzt', () => {
    const wind = (speed: number) => rideScene(speed, 80, 0).levels.wind;
    expect(wind(5)).toBeLessThan(wind(10));
    expect(wind(40)).toBe(wind(12.5));
  });

  it('auf schnellen Abfahrten wird der Wind heller, nicht lauter', () => {
    const at = (kmh: number) => rideScene(kmh / 3.6, 0, 0);
    expect(at(65).brightness).toBeGreaterThan(at(45).brightness + 2000);
    expect(at(200).brightness).toBeLessThan(12_000);
    expect(at(45.1).brightness - at(44.9).brightness).toBeLessThan(100);
    expect(at(65).levels).toEqual(at(45).levels);
    expect(at(65).freewheelRate).toBeGreaterThan(at(45).freewheelRate);
  });

  it('Vögel singen dort, wo Bäume stehen; das Wasser ist nur am Bach zu hören', () => {
    for (const [index, { kind, from }] of FJELL_SPANS.entries()) {
      const middle = (from + (FJELL_SPANS[index + 1]?.from ?? 5200)) / 2;
      if (BEWUCHS[kind].trees >= WALD) expect(birdsAt(middle), kind).toBeGreaterThanOrEqual(0.8);
      else expect(birdsAt(middle), kind).toBeLessThan(0.6);
    }
    expect(birdsAt(0)).toBe(birdsAt(5200));
    expect(brookAt(BRIDGE_AT)).toBe(1);
    expect(brookAt(BRIDGE_AT - 60)).toBeLessThan(0.4);
    expect(brookAt(1300)).toBe(0);
    for (let along = 0; along < 5200; along++) {
      expect(Math.abs(birdsAt(along + 1) - birdsAt(along))).toBeLessThan(0.02);
      expect(Math.abs(brookAt(along + 1) - brookAt(along))).toBeLessThan(0.05);
    }
  });

  it('Regler: 0 ist still, 100 ist voll', () => {
    expect([0, 100, 250].map(volumeGain)).toEqual([0, 1, 1]);
  });
});

describe('Ton der Fahrt', () => {
  it('öffnet den AudioContext erst mit dem Fingertipp', async () => {
    const { audio, contexts, settle, ride } = await setup();
    audio.update(silentScene());
    audio.signal('up');
    expect(contexts).toHaveLength(0);
    audio.start();
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.resumes).toBe(1);
    await settle();
    ride(1);
    expect(contexts[0]!.playing('loop').length).toBe(4);
    expect(audio.describe()).toBe('Ton läuft.');
  });

  it('spielt Schleifen genau zwischen den Nahtstellen', async () => {
    const { audio, contexts, settle, ride } = await setup();
    audio.start();
    await settle();
    ride(1, 8, 80, BRIDGE_AT);
    const lengths = contexts[0]!.playing('loop').map(({ loopStart, loopEnd }) => Number((loopEnd - loopStart).toFixed(6)));
    expect(lengths.sort()).toEqual([12, 14, 29, 37, 8]);
  });

  it('Kette liegt lückenlos kurz im Voraus bereit und verbraucht über eine lange Fahrt weder Knoten noch Puffer', async () => {
    const { audio, contexts, settle, ride } = await setup();
    audio.start();
    await settle();
    const [context] = contexts;
    ride(1800);
    const pieces = context!.nodes.filter((node) => node.kind === 'source' && !node.loop).map(({ startedAt }) => startedAt!);
    expect(pieces.length).toBeGreaterThan(11_000);
    for (let index = 1; index < pieces.length; index++) expect(pieces[index]! - pieces[index - 1]!).toBeCloseTo(0.15, 6);
    expect(context!.buffers).toBeLessThan(15);
    expect(context!.playing('short').length).toBeLessThan(6);
    const events = context!.nodes.flatMap(({ gain, frequency }) => [gain.events.length, frequency.events.length]);
    expect(Math.max(...events)).toBeLessThan(20);
  });

  it('ist in der Pause still und gibt danach die Schleifen frei', async () => {
    const { audio, contexts, settle, ride } = await setup();
    audio.start();
    await settle();
    ride(2);
    const [context] = contexts;
    const bed = context!.nodes[1]!;
    expect(bed.gain.goal).toBe(1);
    const count = context!.nodes.length;
    for (let step = 0; step < 30; step++) {
      context!.pass(0.1);
      audio.update(null);
    }
    expect(bed.gain.goal).toBe(0);
    expect(context!.playing('loop')).toEqual([]);
    expect(context!.playing('short')).toEqual([]);
    expect(context!.nodes.length).toBe(count);
    ride(1);
    expect(bed.gain.goal).toBe(1);
    expect(context!.playing('loop').length).toBe(4);
  });

  it('nimmt den Ton nach einer Unterbrechung wieder auf und spielt nichts Verspätetes', async () => {
    const { audio, contexts, page, settle, ride } = await setup();
    audio.start();
    await settle();
    ride(1);
    const [context] = contexts;
    page.visibilityState = 'hidden';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(context!.state).toBe('suspended');
    const nodes = context!.nodes.length;
    audio.update(rideScene(8, 80, 0));
    audio.signal('change');
    expect(context!.state).toBe('suspended');
    expect(context!.nodes.length).toBe(nodes);
    page.visibilityState = 'visible';
    page.dispatchEvent(new Event('visibilitychange'));
    expect(context!.state).toBe('running');
    context!.state = 'interrupted';
    page.dispatchEvent(new Event('pointerup'));
    expect(context!.state).toBe('running');
  });

  it('ersetzt einen Kontext, dessen Uhr steht', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const { audio, contexts, page, settle, ride } = await setup();
      audio.start();
      await settle();
      ride(1);
      vi.setSystemTime(Date.now() + 10_000);
      page.dispatchEvent(new Event('pointerup'));
      expect(contexts).toHaveLength(2);
      expect(contexts[0]!.closed).toBe(true);
      ride(1);
      expect(contexts[1]!.playing('loop').length).toBe(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('dämpft die Fahrgeräusche während eines Signals und lässt sie zurückkommen', async () => {
    const { audio, contexts, settle, ride } = await setup();
    audio.start();
    await settle();
    ride(1);
    const duck = contexts[0]!.nodes[0]!.gain;
    audio.signal('count');
    expect(duck.events.map(({ value }) => value)).toEqual([0.45, 1]);
    contexts[0]!.pass(1);
    audio.signal('count');
    expect(duck.events.map(({ value }) => value)).toEqual([0.45, 0.45, 1]);
  });

  it('ausgeschaltet entsteht gar kein AudioContext, einschalten geht mitten in der Fahrt', async () => {
    const { audio, contexts, settings, settle, ride } = await setup({ sound: false });
    audio.start();
    audio.signal('up');
    expect(contexts).toHaveLength(0);
    settings.sound = true;
    audio.settingsChanged();
    await settle();
    ride(1);
    expect(contexts[0]!.playing('loop').length).toBe(4);
    settings.sound = false;
    audio.settingsChanged();
    ride(3);
    expect(contexts[0]!.playing('loop')).toEqual([]);
  });

  it('regelt die drei Lautstärken getrennt', async () => {
    const { audio, contexts, settings, settle } = await setup({ rideVolume: 0 });
    audio.start();
    await settle();
    const [, , ride, ambience, signals] = contexts[0]!.nodes;
    expect([ride!.gain.goal, ambience!.gain.goal, signals!.gain.goal]).toEqual([0, 1, 1]);
    settings.ambienceVolume = 0;
    audio.settingsChanged();
    expect(ambience!.gain.goal).toBe(0);
    expect(signals!.gain.goal).toBe(1);
  });

  it('übernimmt Lautstärken, die zwischen zwei Fahrten geändert wurden', async () => {
    const { audio, contexts, settings, settle } = await setup();
    audio.start();
    await settle();
    settings.rideVolume = 0;
    audio.start();
    expect(contexts[0]!.nodes[2]!.gain.goal).toBe(0);
  });

  it('gibt am Ende alles frei und legt den Kontext schlafen', async () => {
    const { audio, contexts, settle, ride } = await setup();
    audio.start();
    await settle();
    ride(1);
    audio.end();
    await new Promise((resolve) => setTimeout(resolve, 900));
    contexts[0]!.pass(2);
    expect(contexts[0]!.playing('loop')).toEqual([]);
    expect(contexts[0]!.playing('short')).toEqual([]);
    expect(contexts[0]!.state).toBe('suspended');
    audio.start();
    ride(1);
    expect(contexts).toHaveLength(1);
    expect(contexts[0]!.playing('loop').length).toBe(4);
  });

  it('übersteht fehlende Dateien und fehlendes Web Audio', async () => {
    const broken = await setup({}, async (url) => {
      if (url.includes('wind') || url.includes('kette')) throw new Error('HTTP 404');
      return new ArrayBuffer(1);
    });
    broken.audio.start();
    await broken.settle();
    broken.ride(2);
    expect(broken.contexts[0]!.playing('loop').length).toBe(3);
    expect(broken.notes.filter((text) => text.includes('HTTP 404'))).toHaveLength(2);
    expect(broken.audio.describe()).toContain('2 Datei(en) fehlen');

    const notes: string[] = [];
    const none = new RideAudio(
      { createContext() { throw new Error('kein Web Audio'); }, load: async () => new ArrayBuffer(1), document: new EventTarget() as unknown as Document, note: (text) => notes.push(text) },
      { sound: true, signalVolume: 100, rideVolume: 100, ambienceVolume: 100 },
    );
    none.start();
    none.update(rideScene(8, 80, 0));
    none.signal('up');
    none.settingsChanged();
    none.end();
    expect(notes).toEqual(['Fehler: Error: kein Web Audio']);
  });
});

describe('Klangdateien', () => {
  it('Kette und Freilauf: WAV mit allen Anschlägen, ohne Übersteuern, an den Rändern still', () => {
    for (const [file, layout] of [['kette', GRAIN_FILES.chain.layout], ['freilauf', GRAIN_FILES.freewheel.layout]] as const) {
      const data = readFileSync(new URL(`../assets/sounds/${file}.wav`, import.meta.url));
      expect(data.readUInt32LE(24)).toBe(44_100);
      const samples = new Float32Array((data.length - 44) / 2).map((_, index) => data.readInt16LE(44 + index * 2) / 32_768);
      const { grains } = sliceBank(samples, 44_100, layout);
      expect(grains.length).toBe(layout.count);
      for (const grain of grains) {
        expect(Math.max(...grain.map(Math.abs))).toBeLessThan(0.75);
        expect(Math.max(...grain.map(Math.abs))).toBeGreaterThan(0.02);
        expect(Math.abs(grain[0]!)).toBeLessThan(0.002);
        expect(Math.abs(grain.at(-1)!)).toBeLessThan(0.002);
      }
    }
  });

  it('jede Schleife hat eine Datei und eine Lizenzzeile', () => {
    const licenses = readFileSync(new URL('../assets/LICENSES.md', import.meta.url), 'utf8');
    for (const { url } of LOOP_FILES) expect(licenses).toContain(url.split('/').at(-1)!.split('?')[0]!);
  });
});

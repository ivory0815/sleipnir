import { errorText } from '../lib/format';
import { GrainStream, sliceBank, type GrainBank } from './grains';
import { BED_SOUNDS, chainAccent, volumeGain, type BedSound, type GrainSound, type Scene } from './mix';
import { GRAIN_FILES, LOOP_FILES, LOOP_FROM, SIGNAL_FILES, type LoopFile, type SignalSound } from './sounds';

export interface SoundSettings {
  sound: boolean;
  signalVolume: number;
  rideVolume: number;
  ambienceVolume: number;
}

export interface AudioEnv {
  /** Wirft, wenn der Browser kein Web Audio hat. */
  createContext(): AudioContext;
  load(url: string): Promise<ArrayBuffer>;
  document: Pick<Document, 'visibilityState' | 'addEventListener'>;
  note(text: string): void;
}

/** So weit im Voraus liegen Kette und Freilauf bereit, s. Kürzere Hänger der Seite hört man nicht. */
const AHEAD_S = 0.3;
const PIECE_S = 0.15;
/** Fahrgeräusche während eines Signals. */
const DUCKED = 0.45;
const RESUME_EVERY_MS = 2000;
/** Erst nach dem Ausblenden werden Knoten freigegeben, s. */
const RELEASE_S = 1.5;

const GROUP: Readonly<Record<BedSound, 'ride' | 'ambience'>> = {
  wind: 'ride', tyres: 'ride', chain: 'ride', freewheel: 'ride', birds: 'ambience', brook: 'ambience',
};

/** Regelt einen Parameter weich nach. Kleine Änderungen sammeln sich, statt ständig neue Ereignisse zu erzeugen. */
class Glide {
  private target: number;
  constructor(private readonly param: AudioParam, value: number) {
    param.value = value;
    this.target = value;
  }
  to(value: number, now: number, seconds: number): void {
    if (value === this.target) return;
    if (value !== 0 && Math.abs(value - this.target) < 0.03 * Math.max(Math.abs(this.target), 0.02)) return;
    this.target = value;
    this.param.setTargetAtTime(value, now, seconds);
  }
}

/** Eine Schleife. Läuft nur, solange sie zu hören ist. */
class LoopVoice {
  private playing: { source: AudioBufferSourceNode; nodes: AudioNode[]; gain: Glide; filter: Glide | null } | null = null;
  private silentSince: number | null = null;

  constructor(
    private readonly context: AudioContext,
    private readonly output: AudioNode,
    private readonly file: LoopFile,
    private readonly buffer: AudioBuffer,
  ) {}

  update(level: number, brightness: number | null): void {
    const now = this.context.currentTime;
    if (level > 0) {
      this.silentSince = null;
      this.playing ??= this.start(brightness);
    } else if (this.playing) {
      this.silentSince ??= now;
      if (now - this.silentSince > RELEASE_S) return this.stop();
    }
    this.playing?.gain.to(level, now, 0.35);
    if (brightness !== null) this.playing?.filter?.to(brightness, now, 0.5);
  }

  stop(): void {
    if (!this.playing) return;
    this.playing.source.stop();
    for (const node of this.playing.nodes) node.disconnect();
    this.playing = null;
    this.silentSince = null;
  }

  private start(brightness: number | null) {
    const { context, file } = this;
    const source = context.createBufferSource();
    source.buffer = this.buffer;
    source.loop = true;
    source.loopStart = LOOP_FROM;
    source.loopEnd = LOOP_FROM + file.seconds;
    const gain = context.createGain();
    const nodes: AudioNode[] = [source, gain];
    let filter: Glide | null = null;
    if (brightness !== null) {
      const lowpass = context.createBiquadFilter();
      lowpass.type = 'lowpass';
      lowpass.Q.value = 0.5;
      filter = new Glide(lowpass.frequency, brightness);
      nodes.push(lowpass);
    }
    if (file.pan !== undefined && typeof context.createStereoPanner === 'function') {
      const panner = context.createStereoPanner();
      panner.pan.value = file.pan;
      nodes.push(panner);
    }
    nodes.reduce((from, to) => from.connect(to)).connect(this.output);
    const level = new Glide(gain.gain, 0);
    // Jede Fahrt beginnt an einer anderen Stelle.
    source.start(context.currentTime, LOOP_FROM + Math.random() * file.seconds);
    return { source, nodes, gain: level, filter };
  }
}

/** Reiht Anschläge in Stücken von 0,15 s kurz im Voraus aneinander. */
class GrainVoice {
  private readonly gain: GainNode;
  private readonly level: Glide;
  private readonly stream: GrainStream;
  private readonly frames: number;
  private readonly pool: { buffer: AudioBuffer; freeAt: number }[] = [];
  private next = 0;
  private rate = 0;

  constructor(private readonly context: AudioContext, output: AudioNode, bank: GrainBank, accent?: (index: number) => number) {
    this.gain = context.createGain();
    this.level = new Glide(this.gain.gain, 0);
    this.gain.connect(output);
    this.stream = new GrainStream(bank, accent);
    this.frames = Math.round(PIECE_S * context.sampleRate);
  }

  update(level: number, target: number): void {
    const now = this.context.currentTime;
    const active = level > 0 && target > 0;
    this.level.to(active ? level : 0, now, active ? 0.05 : 0.08);
    if (!active) {
      this.rate = 0;
      return;
    }
    if (this.next < now) this.next = now + 0.02;
    while (this.next < now + AHEAD_S) {
      const from = this.rate || target;
      // Der Sensor meldet sich einmal je Sekunde: Sprünge auf etwa eine halbe Sekunde verteilen.
      this.rate = from + (target - from) * 0.35;
      this.play(from, this.rate);
    }
  }

  stop(): void {
    this.gain.disconnect();
  }

  private play(from: number, to: number): void {
    const { context, frames, stream } = this;
    const buffer = this.take(stream.size(frames));
    stream.render(buffer.getChannelData(0), frames, from, to);
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.gain);
    source.onended = () => source.disconnect();
    source.start(this.next);
    this.next += frames / context.sampleRate;
  }

  /** Ausgespielte Puffer wiederverwenden, sonst entstünden bei 30 Minuten Fahrt über zehntausend. */
  private take(length: number): AudioBuffer {
    const { context, pool } = this;
    const freeAt = this.next + length / context.sampleRate + 0.5;
    const free = pool.find((entry) => entry.freeAt < context.currentTime);
    if (free) {
      free.freeAt = freeAt;
      return free.buffer;
    }
    const buffer = context.createBuffer(1, length, context.sampleRate);
    pool.push({ buffer, freeAt });
    return buffer;
  }
}

/** Dekodierte Dateien. Sie überleben einen neuen AudioContext. */
interface Library {
  loops: Map<LoopFile, AudioBuffer>;
  grains: Map<GrainSound, AudioBuffer>;
  signals: Map<SignalSound, AudioBuffer>;
}

/**
 * Der gesamte Ton der App. Alles hier ist Beiwerk: Keine Methode wirft, und ohne Web Audio, ohne
 * Dateien oder ohne Erlaubnis des Browsers bleibt es still.
 */
export class RideAudio {
  private context: AudioContext | null = null;
  private graph: { ride: Glide; ambience: Glide; signal: Glide; bed: Glide; duck: GainNode; signals: GainNode; output: Record<'ride' | 'ambience', GainNode> } | null = null;
  private readonly library: Library = { loops: new Map(), grains: new Map(), signals: new Map() };
  private loops: { file: LoopFile; voice: LoopVoice }[] = [];
  private grains = new Map<GrainSound, GrainVoice>();
  private loading = false;
  /** Fahrt oder Hörprobe läuft; nur dann darf etwas klingen. */
  private wanted = false;
  private lastResume = -Infinity;
  private closing: ReturnType<typeof setTimeout> | null = null;
  /** Letzter Fortschritt der Audiouhr, um einen hängenden Kontext zu erkennen. */
  private progress = { time: -1, at: 0 };
  private readonly reported = new Set<string>();

  constructor(private readonly env: AudioEnv, private readonly settings: SoundSettings) {
    env.document.addEventListener('visibilitychange', () =>
      this.safely(() => {
        if (!this.context) return;
        if (env.document.visibilityState === 'hidden') this.ignore(this.context.suspend());
        else this.resume(true);
      }),
    );
    // Nach Anruf oder Siri gibt iOS den Ton teils erst mit dem nächsten Fingertipp wieder frei.
    for (const type of ['pointerup', 'touchend'] as const) {
      env.document.addEventListener(type, () =>
        this.safely(() => {
          if (!this.active || !this.settings.sound || !this.context) return;
          if (this.stuck()) this.rebuild();
          else this.resume(true);
        }),
      );
    }
  }

  private get active(): boolean {
    return this.wanted;
  }

  /** Für die Anzeige. */
  describe(): string {
    if (!this.settings.sound) return 'Ton ist aus.';
    if (!this.context) return 'Ton startet mit dem nächsten Tippen.';
    if (this.loading) return 'Klänge werden geladen.';
    if (this.context.state !== 'running') return 'Der Browser hält den Ton an. Einmal tippen.';
    const missing = LOOP_FILES.length + Object.keys(GRAIN_FILES).length + Object.keys(SIGNAL_FILES).length - this.library.loops.size - this.library.grains.size - this.library.signals.size;
    return missing > 0 ? `Ton läuft, ${missing} Datei(en) fehlen.` : 'Ton läuft.';
  }

  /** Direkt aus einem Fingertipp aufrufen, sonst erlaubt iOS keinen Ton. Lädt beim ersten Mal die Klänge. */
  start(): void {
    this.safely(() => {
      this.wanted = true;
      if (this.closing !== null) clearTimeout(this.closing);
      this.closing = null;
      if (!this.settings.sound) return;
      if (!this.context) this.open();
      // Die Einstellungen können sich seit der letzten Fahrt geändert haben.
      this.applyVolumes();
      this.resume(true);
      void this.load();
    });
  }

  /** Ende der Fahrt oder der Hörprobe: ausblenden, dann alle Knoten freigeben. */
  end(): void {
    this.safely(() => {
      if (!this.wanted) return;
      this.wanted = false;
      this.quiet();
      if (this.closing !== null) clearTimeout(this.closing);
      this.closing = setTimeout(() => this.safely(() => {
        this.closing = null;
        this.release();
        if (this.context) this.ignore(this.context.suspend());
      }), 800);
    });
  }

  /** Nach jeder Änderung an Lautstärken oder Ein/Aus, direkt aus dem Tippen. */
  settingsChanged(): void {
    if (this.settings.sound && this.wanted) this.start();
    this.safely(() => this.applyVolumes());
  }

  /** Etwa zehnmal je Sekunde aufrufen. null = Pause: alles still. */
  update(scene: Scene | null): void {
    this.safely(() => {
      const { context, graph } = this;
      if (!context || !graph || !this.wanted) return;
      if (context.state !== 'running') return this.resume(false);
      this.watch();
      const audible = scene !== null && this.settings.sound;
      graph.bed.to(audible ? 1 : 0, context.currentTime, 0.12);
      for (const { file, voice } of this.loops) {
        const follows = file.sound === 'wind' || file.sound === 'tyres';
        voice.update(audible ? scene.levels[file.sound] : 0, follows ? (scene?.brightness ?? 1000) : null);
      }
      this.grains.get('chain')?.update(audible ? scene.levels.chain : 0, scene?.chainRate ?? 0);
      this.grains.get('freewheel')?.update(audible ? scene.levels.freewheel : 0, scene?.freewheelRate ?? 0);
    });
  }

  /** Signalton. Steht der Ton gerade, entfällt er: Später käme er zur falschen Zeit. */
  signal(sound: SignalSound): void {
    this.safely(() => {
      const { context, graph } = this;
      const buffer = this.library.signals.get(sound);
      if (!context || !graph || !buffer || !this.wanted || !this.settings.sound || this.settings.signalVolume === 0) return;
      if (context.state !== 'running') return;
      const now = context.currentTime;
      const source = context.createBufferSource();
      source.buffer = buffer;
      source.connect(graph.signals);
      source.onended = () => source.disconnect();
      source.start(now);
      // Fahrgeräusche treten kurz zurück. Über eine Sekunde lang, sonst pumpten sie im Countdown.
      const { gain } = graph.duck;
      gain.cancelScheduledValues(now);
      gain.setTargetAtTime(DUCKED, now, 0.03);
      gain.setTargetAtTime(1, now + 1.15, 0.3);
    });
  }

  private open(): void {
    const context = this.env.createContext();
    this.context = context;
    this.progress = { time: -1, at: Date.now() };
    const gain = (to: AudioNode): GainNode => {
      const node = context.createGain();
      node.connect(to);
      return node;
    };
    const duck = gain(context.destination);
    const bed = gain(duck);
    const output = { ride: gain(bed), ambience: gain(bed) };
    const signals = gain(context.destination);
    this.graph = {
      ride: new Glide(output.ride.gain, volumeGain(this.settings.rideVolume)),
      ambience: new Glide(output.ambience.gain, volumeGain(this.settings.ambienceVolume)),
      signal: new Glide(signals.gain, volumeGain(this.settings.signalVolume)),
      bed: new Glide(bed.gain, 0),
      duck, signals, output,
    };
    context.addEventListener('statechange', () => {
      if (this.context === context) this.report(`Zustand: ${context.state}`);
    });
    this.createVoices();
  }

  private applyVolumes(): void {
    const { context, graph, settings } = this;
    if (!context || !graph) return;
    const now = context.currentTime;
    const on = settings.sound ? 1 : 0;
    graph.ride.to(on * volumeGain(settings.rideVolume), now, 0.05);
    graph.ambience.to(on * volumeGain(settings.ambienceVolume), now, 0.05);
    graph.signal.to(on * volumeGain(settings.signalVolume), now, 0.05);
  }

  private quiet(): void {
    if (!this.context || !this.graph) return;
    this.graph.bed.to(0, this.context.currentTime, 0.12);
  }

  private release(): void {
    for (const { voice } of this.loops) voice.stop();
    for (const sound of ['chain', 'freewheel'] as const) this.grains.get(sound)?.update(0, 0);
  }

  /** Legt für alles Geladene Stimmen an, die noch fehlen. */
  private createVoices(): void {
    const { context, graph, library } = this;
    if (!context || !graph) return;
    for (const [file, buffer] of library.loops) {
      if (this.loops.some((entry) => entry.file === file)) continue;
      this.loops.push({ file, voice: new LoopVoice(context, graph.output[GROUP[file.sound]], file, buffer) });
    }
    for (const [sound, buffer] of library.grains) {
      if (this.grains.has(sound)) continue;
      const bank = sliceBank(buffer.getChannelData(0), buffer.sampleRate, GRAIN_FILES[sound].layout);
      this.grains.set(sound, new GrainVoice(context, graph.output[GROUP[sound]], bank, sound === 'chain' ? chainAccent : undefined));
    }
  }

  /** Nacheinander, damit das Laden der 3D-Welt nicht leidet. Signale zuerst. */
  private async load(): Promise<void> {
    if (this.loading) return;
    this.loading = true;
    const { library } = this;
    const fetchInto = async <K>(map: Map<K, AudioBuffer>, key: K, url: string): Promise<void> => {
      if (map.has(key)) return;
      try {
        const data = await this.env.load(url);
        if (!this.context) return;
        map.set(key, await decode(this.context, data));
        this.createVoices();
      } catch (error) {
        this.report(`${url.split('/').at(-1)} nicht geladen: ${errorText(error)}`);
      }
    };
    for (const [sound, url] of Object.entries(SIGNAL_FILES)) await fetchInto(library.signals, sound as SignalSound, url);
    for (const [sound, { url }] of Object.entries(GRAIN_FILES)) await fetchInto(library.grains, sound as GrainSound, url);
    for (const file of LOOP_FILES) await fetchInto(library.loops, file, file.url);
    this.loading = false;
  }

  private resume(now: boolean): void {
    const { context } = this;
    if (!context || !this.active || !this.settings.sound || context.state === 'running' || context.state === 'closed') return;
    if (this.env.document.visibilityState === 'hidden') return;
    const time = Date.now();
    if (!now && time - this.lastResume < RESUME_EVERY_MS) return;
    this.lastResume = time;
    this.ignore(context.resume());
  }

  /** Manche WebKit-Versionen melden nach einer Unterbrechung "running", obwohl die Uhr steht. */
  private watch(): void {
    const time = this.context!.currentTime;
    if (time !== this.progress.time) this.progress = { time, at: Date.now() };
  }

  private stuck(): boolean {
    const { context } = this;
    if (context?.state !== 'running') return false;
    this.watch();
    return Date.now() - this.progress.at > 3000;
  }

  private rebuild(): void {
    this.report('Audiouhr steht, neuer Kontext');
    const old = this.context;
    this.release();
    for (const voice of this.grains.values()) voice.stop();
    this.loops = [];
    this.grains = new Map();
    if (old) this.ignore(old.close());
    this.open();
    this.resume(true);
  }

  private ignore(promise: Promise<unknown> | undefined): void {
    promise?.catch((error: unknown) => this.report(errorText(error)));
  }

  private safely(action: () => void): void {
    try {
      action();
    } catch (error) {
      this.report(`Fehler: ${errorText(error)}`);
    }
  }

  /** Jede Meldung nur einmal, sonst füllte ein Dauerfehler das Protokoll. */
  private report(text: string): void {
    if (this.reported.has(text)) return;
    this.reported.add(text);
    this.env.note(text);
  }
}

function decode(context: AudioContext, data: ArrayBuffer): Promise<AudioBuffer> {
  return new Promise((resolve, reject) => {
    // Beide Formen: Ältere WebKit-Versionen kennen nur die Rückruffunktionen.
    const promise = context.decodeAudioData(data, resolve, (error) => reject(error ?? new Error('nicht dekodierbar')));
    promise?.catch(reject);
  });
}

export function browserAudioEnv(note: (text: string) => void): AudioEnv {
  return {
    createContext() {
      const scope = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
      const Constructor = scope.AudioContext ?? scope.webkitAudioContext;
      if (!Constructor) throw new Error('Dieser Browser hat kein Web Audio');
      // "ambient": Musik aus anderen Apps soll weiterlaufen. Nur neuere WebKit-Versionen kennen das.
      const { audioSession } = navigator as unknown as { audioSession?: { type: string } };
      if (audioSession) {
        try {
          audioSession.type = 'ambient';
        } catch {
          // Dann gilt die Vorgabe des Browsers.
        }
      }
      return new Constructor({ latencyHint: 'playback' });
    },
    async load(url) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.arrayBuffer();
    },
    document,
    note,
  };
}

/** Stille Szene, z. B. als Ausgangspunkt der Hörprobe. */
export function silentScene(): Scene {
  return {
    levels: Object.fromEntries(BED_SOUNDS.map((sound) => [sound, 0])) as Record<BedSound, number>,
    brightness: 1000,
    chainRate: 0,
    freewheelRate: 0,
  };
}

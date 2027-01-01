import { errorText } from '../lib/format';
import type { GhostRef } from './ghost';
import { closeEvents, type RideMeta, type RideRecord, type RideSample, type TimerEvent } from './record';
import type { RideInput, RideSession } from './session';
import { workoutResult } from '../workout/run';

/** Messpunkte je Datenbankeintrag. Gesichert wird immer nur der letzte, angefangene Block. */
export const CHUNK_SIZE = 60;

export interface SampleChunk {
  index: number;
  samples: RideSample[];
}

/** Ziel der Aufzeichnung. save() ist erst fertig, wenn die Daten wirklich gespeichert sind. */
export interface RideSink {
  save(meta: RideMeta, chunks: SampleChunk[]): Promise<void>;
}

export interface RideRecorderOptions {
  demo: boolean;
  /** Uhrzeit in ms. */
  clock?: () => number;
  /** Wiederhergestellte Fahrt, die weitergeht. */
  previous?: RideRecord | null;
  onProblem?: (text: string) => void;
}

const round = (value: number, digits: number): number => Number(value.toFixed(digits));

export function chunksOf(samples: readonly RideSample[], from = 0): SampleChunk[] {
  const chunks: SampleChunk[] = [];
  for (let index = from; index * CHUNK_SIZE < samples.length; index++) {
    chunks.push({ index, samples: samples.slice(index * CHUNK_SIZE, (index + 1) * CHUNK_SIZE) });
  }
  return chunks;
}

/**
 * Schreibt eine Fahrt mit: ein Messpunkt je Sekunde, jeder sofort in die Datenbank. Alles bleibt
 * zusätzlich im Arbeitsspeicher, damit der Export auch ohne funktionierende Datenbank geht.
 */
export class RideRecorder {
  /** Grund, falls das letzte Sichern gescheitert ist. Der nächste Messpunkt versucht es erneut. */
  problem: string | null = null;
  /** Uhrzeit der letzten erfolgreichen Sicherung. */
  savedAt: number | null = null;
  /** Mitfahrender Geist; wird mitgesichert. */
  ghost: GhostRef | null;

  private readonly id: string;
  private readonly demo: boolean;
  private readonly clock: () => number;
  private readonly onProblem: (text: string) => void;
  private readonly samples: RideSample[];
  private readonly events: TimerEvent[];
  private startedAt: number | null;
  /** Letzter aufgezeichneter Zeitpunkt; läuft nie rückwärts. */
  private lastAt: number;
  /**
   * Laufender Abschnitt. Innerhalb zählt nur die monotone Uhr, damit eine gestellte Uhrzeit
   * keine Lücke und keinen Rücksprung erzeugt. Jeder Abschnitt beginnt mit der echten Uhrzeit.
   */
  private segment: { epoch: number; now: number } | null = null;
  private skipped: number;
  private joules: number;
  private seconds: number;
  private done = false;

  private firstDirtyChunk = 0;
  private wanted = false;
  private writing: Promise<void> | null = null;

  constructor(
    private readonly session: RideSession,
    private readonly sink: RideSink,
    { demo, clock = Date.now, previous = null, onProblem = () => {} }: RideRecorderOptions,
  ) {
    this.demo = demo;
    this.clock = clock;
    this.onProblem = onProblem;
    this.ghost = previous?.ghost ?? null;
    this.id = previous?.id ?? newId(clock());
    this.samples = previous ? [...previous.samples] : [];
    this.events = previous ? closeEvents(previous) : [];
    this.startedAt = previous?.startedAt ?? null;
    this.lastAt = Math.max(previous?.endedAt ?? 0, this.events.at(-1)?.t ?? 0, (this.samples.at(-1)?.t ?? 0) * 1000);
    this.skipped = session.skippedSeconds;
    this.joules = session.joules;
    this.seconds = session.seconds;
  }

  /** Nach jedem session.advance() mit denselben Werten aufrufen. */
  tick(now: number, input: RideInput): void {
    if (this.done) return;
    const { session } = this;
    if (session.skippedSeconds !== this.skipped) {
      // Verdeckte Seite: Der alte Abschnitt endet, wo zuletzt gerechnet wurde.
      this.skipped = session.skippedSeconds;
      this.closeSegment();
    }
    if (!session.running) {
      this.closeSegment();
      return;
    }
    this.segment ??= this.openSegment(now);
    this.lastAt = Math.max(this.lastAt, this.segment.epoch + (now - this.segment.now));
    if (Math.floor(this.lastAt / 1000) <= (this.samples.at(-1)?.t ?? 0)) return;
    this.addSample(input);
    void this.flush();
  }

  /** Sofort sichern, z. B. wenn die Seite verdeckt wird. */
  flush(): Promise<void> {
    // Solange sich das Rad nicht bewegt hat, gibt es nichts zu retten.
    if (this.empty) return Promise.resolve();
    this.wanted = true;
    this.writing ??= this.drain().finally(() => {
      this.writing = null;
    });
    return this.writing;
  }

  get empty(): boolean {
    return this.samples.length === 0 || this.session.summary().distance <= 0;
  }

  /** Beendet die Aufzeichnung. Das Ergebnis steht sofort bereit, gespeichert wird mit store(). */
  finish(): RideRecord {
    if (!this.done) {
      this.closeSegment();
      this.done = true;
    }
    return { ...this.meta(), samples: this.samples };
  }

  /** Speichert die beendete Fahrt vollständig neu. false = gescheitert, Grund in problem. */
  async store(attempts = 3): Promise<boolean> {
    for (let attempt = 0; attempt < attempts; attempt++) {
      // Ein noch laufender Schreibvorgang könnte den Stand vor dem Beenden enthalten.
      await this.writing;
      this.firstDirtyChunk = 0;
      await this.flush();
      if (this.problem === null) return true;
    }
    return false;
  }

  private async drain(): Promise<void> {
    while (this.wanted) {
      this.wanted = false;
      const count = this.samples.length;
      try {
        await this.sink.save(this.meta(), chunksOf(this.samples, this.firstDirtyChunk));
        this.firstDirtyChunk = Math.floor(Math.max(0, count - 1) / CHUNK_SIZE);
        this.savedAt = this.clock();
        this.problem = null;
      } catch (error) {
        const text = errorText(error);
        if (text !== this.problem) this.onProblem(text);
        this.problem = text;
        return;
      }
    }
  }

  private meta(): RideMeta {
    const startedAt = this.startedAt ?? this.clock();
    return {
      id: this.id,
      state: this.done ? 'done' : 'active',
      demo: this.demo,
      course: this.session.course.name,
      courseId: this.session.course.id,
      startedAt,
      endedAt: Math.max(startedAt, this.lastAt),
      events: [...this.events],
      summary: this.session.summary(),
      snapshot: this.done ? null : this.session.snapshot(),
      ...(!this.done && this.ghost && { ghost: this.ghost }),
      ...(this.session.workout && { workout: workoutResult(this.session.workout, this.session.seconds, this.session.joules) }),
      ...(this.session.pacers && { pacers: this.session.pacers.result() }),
    };
  }

  private openSegment(now: number): { epoch: number; now: number } {
    const epoch = Math.max(this.clock(), this.lastAt);
    this.startedAt ??= epoch;
    const last = this.events.at(-1);
    // Unterbrechungen unter einer Sekunde sind keine Pause.
    if (last?.type === 'stop' && epoch - last.t < 1000) this.events.pop();
    else this.events.push({ t: epoch, type: 'start' });
    return { epoch, now };
  }

  private closeSegment(): void {
    if (!this.segment) return;
    this.segment = null;
    this.events.push({ t: this.lastAt, type: 'stop' });
    // Der letzte Punkt eines Abschnitts trägt den Endstand, sonst fehlten bis zu einer Sekunde Weg.
    const last = this.samples.at(-1);
    if (last && last.t === Math.floor(this.lastAt / 1000)) Object.assign(last, this.place());
    void this.flush();
  }

  private place(): Pick<RideSample, 'seconds' | 'speed' | 'distance' | 'grade' | 'height'> {
    const { session } = this;
    const { distance, seconds } = session.summary();
    return {
      seconds: round(seconds, 2),
      speed: round(session.speed, 3),
      distance: round(distance, 2),
      grade: round(session.course.gradeAt(distance), 4),
      height: round(session.course.heightAt(distance), 2),
    };
  }

  private addSample({ cadence, heartRate }: RideInput): void {
    const { session } = this;
    const seconds = session.seconds - this.seconds;
    const watts = seconds > 0 ? (session.joules - this.joules) / seconds : session.watts;
    this.seconds = session.seconds;
    this.joules = session.joules;
    this.samples.push({
      t: Math.floor(this.lastAt / 1000),
      watts: round(watts, 1),
      cadence: cadence === null ? null : round(cadence, 1),
      heartRate: heartRate === null ? null : Math.round(heartRate),
      ...this.place(),
    });
  }
}

function newId(now: number): string {
  return `${now.toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

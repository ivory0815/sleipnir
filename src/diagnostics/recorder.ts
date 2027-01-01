import { toHex } from '../lib/format';
import { RingBuffer } from '../lib/ringBuffer';
import type { Metric, SensorSource, ServiceInfo } from '../sensors/types';
import { nameOf, shortUuid } from '../sensors/uuids';
import { readEnvironment } from './environment';

export interface RawEntry {
  at: number;
  source: string;
  characteristic: string;
  hex: string;
  text: string;
}

export interface NoteEntry {
  at: number;
  source: string;
  text: string;
}

/** Aktueller Stand einer Quelle, gespeist aus deren Ereignissen. */
export interface SourceState {
  readonly source: SensorSource;
  readonly values: Partial<Record<Metric, number | null>>;
  services: ServiceInfo[];
  packets: number;
  lastPacketAt: number | null;
}

/** Sammelt alles, was am Ende im Diagnose-Protokoll steht. */
export class Recorder {
  readonly raw = new RingBuffer<RawEntry>(2000);
  readonly notes = new RingBuffer<NoteEntry>(500);
  readonly states: SourceState[];
  /** Ergebnisse der übrigen Tests, je Test ein Eintrag. */
  readonly results: Record<string, unknown> = {};
  readonly startedAt = Date.now();

  onRaw: (entry: RawEntry) => void = () => {};
  onChange: (state: SourceState) => void = () => {};

  constructor(sources: readonly SensorSource[]) {
    this.states = sources.map((source) => this.observe(source));
  }

  note(source: string, text: string): void {
    this.notes.push({ at: Date.now(), source, text });
  }

  stateOf(source: SensorSource): SourceState {
    const state = this.states.find((entry) => entry.source === source);
    if (!state) throw new Error(`Quelle ${source.id} wird nicht aufgezeichnet`);
    return state;
  }

  toJson(): string {
    const iso = (at: number | null): string | null => (at === null ? null : new Date(at).toISOString());
    return JSON.stringify(
      {
        format: 'indoor-cycling-diagnose',
        version: 1,
        seiteGeladen: iso(this.startedAt),
        exportiert: iso(Date.now()),
        umgebung: Object.fromEntries(readEnvironment().map(({ label, value }) => [label, value])),
        sensoren: this.states.map(({ source, values, services, packets, lastPacketAt }) => ({
          quelle: source.label,
          simuliert: source.kind === 'demo',
          status: { ...source.status, connectedSince: iso(source.status.connectedSince), nextRetryAt: iso(source.status.nextRetryAt) },
          werte: values,
          pakete: packets,
          letztesPaket: iso(lastPacketAt),
          dienste: services.map((service) => ({
            uuid: shortUuid(service.uuid),
            name: nameOf(service.uuid),
            characteristics: service.characteristics.map((entry) => ({
              uuid: shortUuid(entry.uuid),
              name: nameOf(entry.uuid),
              properties: entry.properties,
            })),
          })),
        })),
        tests: this.results,
        ereignisse: this.notes.toArray().map((entry) => ({ ...entry, at: iso(entry.at) })),
        rohdaten: this.raw.toArray().map((entry) => ({ ...entry, at: iso(entry.at) })),
        rohdatenVerworfen: this.raw.dropped,
      },
      null,
      2,
    );
  }

  private observe(source: SensorSource): SourceState {
    const state: SourceState = { source, values: {}, services: [], packets: 0, lastPacketAt: null };
    source.subscribe((event) => {
      switch (event.type) {
        case 'raw': {
          state.packets++;
          state.lastPacketAt = event.at;
          const entry: RawEntry = {
            at: event.at,
            source: source.label,
            characteristic: shortUuid(event.characteristic),
            hex: toHex(event.data),
            text: event.text,
          };
          this.raw.push(entry);
          this.onRaw(entry);
          break;
        }
        case 'measurement':
          state.values[event.measurement.metric] = event.measurement.value;
          break;
        case 'services':
          state.services = event.services;
          break;
        case 'info':
          this.note(source.label, event.text);
          break;
        case 'status':
          break;
      }
      this.onChange(state);
    });
    return state;
  }
}

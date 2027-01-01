import { BaseSource } from './baseSource';
import { cscProfile, encodeCsc } from './csc';
import { encodeIndoorBikeData, indoorBikeProfile, OPCODE } from './ftms';
import { heartRateProfile } from './heartRate';
import { TrainerControl } from './trainerControl';
import type { PacketDecoder, SensorProfile } from './types';

/**
 * Simuliert eine Kurbel mit den Zählern eines CSC-Sensors. Die Zähler starten kurz vor
 * dem Überlauf, damit die Demo diesen Fall in den ersten Sekunden mit abdeckt.
 */
export class CrankSimulator {
  private revolutions = 65_530;
  private eventTime = 60_000;
  /** Bruchteil der laufenden Umdrehung, 0 bis 1. */
  private phase = 0;
  private clock = 60_000;

  advance(ms: number, rpm: number): void {
    const ticks = ms * 1.024;
    const turned = this.phase + (rpm * ms) / 60_000;
    const completed = Math.floor(turned);
    if (completed > 0) {
      // Zeitpunkt der letzten vollendeten Umdrehung innerhalb des Schritts.
      const fraction = (completed - this.phase) / (turned - this.phase);
      this.eventTime = Math.round(this.clock + ticks * fraction) & 0xffff;
      this.revolutions = (this.revolutions + completed) & 0xffff;
    }
    this.phase = turned - completed;
    this.clock = (this.clock + ticks) % 65_536;
  }

  packet(): Uint8Array {
    return encodeCsc({ crank: { revolutions: this.revolutions, eventTime: this.eventTime } });
  }
}

/** Ablauf einer Demo: Dauer in s, Trittfrequenz. Wiederholt sich. */
export type DemoScript = readonly (readonly [seconds: number, rpm: number])[];

/** Für die Diagnose: deckt langsames Treten und Stillstand ab. */
const DIAGNOSTIC_SCRIPT: DemoScript = [
  [15, 70],
  [20, 90],
  [15, 105],
  [15, 25],
  [8, 0],
];

/** Für die Demo-Fahrt: gleichmäßiger, mit kurzer Rollphase. */
const RIDE_SCRIPT: DemoScript = [
  [20, 76],
  [50, 86],
  [60, 72],
  [40, 92],
  [40, 80],
  [7, 0],
];

export function demoCadence(seconds: number, script: DemoScript = DIAGNOSTIC_SCRIPT): number {
  let rest = seconds % script.reduce((sum, [duration]) => sum + duration, 0);
  for (const [duration, rpm] of script) {
    if (rest < duration) return rpm === 0 ? 0 : rpm + Math.sin(seconds * 0.7) * 2;
    rest -= duration;
  }
  return 0;
}

const PACKET_MS = 1000;
const TICK_MS = 250;

/** Erzeugt im Sekundentakt Rohpakete und schickt sie durch die echte Auswertung. */
abstract class SimulatedSource extends BaseSource {
  readonly kind = 'demo';

  private readonly decoder: PacketDecoder;
  private timers: ReturnType<typeof setInterval>[] = [];
  private startedAt = 0;
  private lastStepAt = 0;
  protected readonly deviceName: string = 'Simulierter Sensor';

  constructor(
    readonly id: string,
    readonly label: string,
    private readonly profile: SensorProfile,
  ) {
    super();
    this.decoder = profile.createDecoder();
  }

  protected abstract begin(): void;
  /** Nächstes Paket nach weiteren ms; seconds = Zeit seit dem Start. */
  protected abstract produce(ms: number, seconds: number): Uint8Array;

  async connect(): Promise<void> {
    this.stopTimers();
    this.decoder.reset();
    this.begin();
    this.startedAt = this.lastStepAt = Date.now();
    this.updateStatus({
      state: 'connected',
      deviceName: this.deviceName,
      connectedSince: this.startedAt,
      message: 'Simulierte Daten, kein echter Sensor',
    });
    this.info('Demo gestartet');
    this.timers = [
      setInterval(() => this.step(), PACKET_MS),
      setInterval(() => {
        const now = Date.now();
        this.emitMeasurements(this.decoder.tick(now), now);
      }, TICK_MS),
    ];
  }

  reconnect(): void {
    void this.connect();
  }

  disconnect(): void {
    if (this.timers.length === 0) return;
    this.stopTimers();
    this.clearMeasurements();
    this.updateStatus({ state: 'disconnected', connectedSince: null, message: null });
    this.info('Demo beendet');
  }

  private stopTimers(): void {
    for (const timer of this.timers.splice(0)) clearInterval(timer);
  }

  private step(): void {
    const now = Date.now();
    const data = this.produce(now - this.lastStepAt, (now - this.startedAt) / 1000);
    this.lastStepAt = now;
    const packet = this.decoder.decode(new DataView(data.buffer), now);
    this.emitMeasurements(packet.measurements, now);
    this.emit({ type: 'raw', at: now, characteristic: this.profile.characteristic, data, text: packet.text });
  }
}

export class DemoSource extends SimulatedSource {
  private simulator = new CrankSimulator();

  constructor(
    id = 'demo',
    label = 'Demo',
    private readonly script: DemoScript = DIAGNOSTIC_SCRIPT,
  ) {
    super(id, label, cscProfile);
  }

  protected begin(): void {
    this.simulator = new CrankSimulator();
  }

  protected produce(ms: number, seconds: number): Uint8Array {
    this.simulator.advance(ms, demoCadence(seconds, this.script));
    return this.simulator.packet();
  }
}

/** Puls, der der Trittfrequenz der Demo-Fahrt träge folgt. */
export class DemoHeartSource extends SimulatedSource {
  private bpm = 0;

  constructor() {
    super('demo-ride-heart', 'Demo-Puls', heartRateProfile);
  }

  protected begin(): void {
    this.bpm = 92;
  }

  protected produce(ms: number, seconds: number): Uint8Array {
    const target = 80 + demoCadence(seconds, RIDE_SCRIPT) * 0.72;
    this.bpm += (target - this.bpm) * (1 - Math.exp(-ms / 25_000));
    // 0x06: Hautkontakt erkannt, Wert als uint8.
    return Uint8Array.of(0x06, Math.round(this.bpm));
  }
}

/**
 * Simulierte Rolle samt Steuerung: Sie nimmt die Befehle der App wie eine echte an. Im ERG hält sie
 * die Zielleistung, sonst wächst die Leistung mit der vorgegebenen Steigung.
 */
export class DemoTrainerSource extends SimulatedSource {
  readonly control = new TrainerControl();
  protected override readonly deviceName = 'Simulierte Rolle';
  private power = 0;
  private grade = 0;
  private targetWatts: number | null = null;

  constructor(id = 'demo-trainer', label = 'Demo-Rolle', private readonly script: DemoScript = RIDE_SCRIPT) {
    super(id, label, indoorBikeProfile);
  }

  override async connect(): Promise<void> {
    await super.connect();
    this.control.attach({ write: async (data) => this.command(data), log: (text) => this.info(text) }, { sim: true, erg: true }, null);
  }

  override disconnect(): void {
    this.control.detach();
    super.disconnect();
  }

  protected begin(): void {
    this.power = 0;
    this.grade = 0;
    this.targetWatts = null;
  }

  protected produce(ms: number, seconds: number): Uint8Array {
    const cadence = demoCadence(seconds, this.script);
    const free = Math.max(40, 150 * (cadence / 82) + this.grade * 1800);
    const wanted = cadence === 0 ? 0 : (this.targetWatts ?? free);
    this.power = cadence === 0 ? 0 : this.power + (wanted - this.power) * (1 - Math.exp(-ms / 1500));
    return encodeIndoorBikeData({ speed: cadence * 0.35, cadence, power: this.power });
  }

  private command(data: Uint8Array): void {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const opcode = view.getUint8(0);
    if (opcode === OPCODE.setTargetPower) this.targetWatts = view.getInt16(1, true);
    else if (opcode === OPCODE.simulation) {
      this.targetWatts = null;
      this.grade = view.getInt16(3, true) / 10_000;
    }
    this.control.receive(new DataView(Uint8Array.of(OPCODE.response, opcode, 1).buffer));
  }
}

export function createRideDemo(): { trainer: DemoTrainerSource; cadence: DemoSource; heartRate: DemoHeartSource; control: TrainerControl } {
  const trainer = new DemoTrainerSource();
  // Der Trittfrequenzsensor bleibt aus: Die Rolle liefert die Trittfrequenz selbst.
  return { trainer, cadence: new DemoSource('demo-cadence', 'Demo-Trittfrequenz', RIDE_SCRIPT), heartRate: new DemoHeartSource(), control: trainer.control };
}

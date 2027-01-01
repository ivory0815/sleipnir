/*
 * Bewegungen ohne Ruck. Alles ist geschlossen gelöst statt in Schritten gerechnet: Bei 20, 30 und 60 Bildern
 * je Sekunde kommt dieselbe Bewegung heraus. Ohne Three.js, damit es sich prüfen lässt.
 */

const TURN = Math.PI * 2;

/** Folgt einem Ziel weich an- und auslaufend, ohne überzuschwingen (kritisch gedämpfte Feder). pace = Tempo, 1/s. */
export class Spring {
  rate = 0;

  constructor(private readonly pace: number, public value = 0) {}

  follow(target: number, seconds: number): number {
    const { pace } = this;
    const away = this.value - target;
    const push = this.rate + pace * away;
    const fade = Math.exp(-pace * seconds);
    this.value = target + (away + push * seconds) * fade;
    this.rate = (this.rate - pace * push * seconds) * fade;
    return this.value;
  }

  snap(value: number): void {
    this.value = value;
    this.rate = 0;
  }
}

/** So weich folgt die Kurbel einer neuen Trittfrequenz, 1/s. */
const CADENCE_PACE = 4.5;
/** Mindestens dieser Anteil des Tempos in 1/s bleibt zum Ausrollen: 90 U/min laufen in etwa einer Sekunde aus. */
const COAST = 4;

/**
 * Kurbel. Messwerte kommen im Sekundentakt und manchmal gebündelt; hier ändert sich nur das Tempo, und auch das
 * nur weich. Der Winkel springt nie und läuft nie rückwärts. Ohne Tritt rollt sie in die nächste Waagerechte aus.
 */
export class CrankMotion {
  /** 0 = linkes Pedal oben, wachsend in Tretrichtung. */
  angle = Math.PI / 2;
  /** Winkelgeschwindigkeit, rad/s. */
  rate = 0;
  private gain = 0;
  /** Ziel und Tempo des Ausrollens. */
  private rest: { angle: number; pace: number } | null = null;

  update(seconds: number, cadence: number): void {
    if (seconds <= 0) return;
    if (cadence > 0) this.pedal(seconds, (cadence / 60) * TURN);
    else this.coast(seconds);
    if (this.angle < TURN) return;
    this.angle -= TURN;
    if (this.rest) this.rest.angle -= TURN;
  }

  private pedal(seconds: number, goal: number): void {
    this.rest = null;
    const pace = CADENCE_PACE;
    const away = this.rate - goal;
    const push = this.gain + pace * away;
    const fade = Math.exp(-pace * seconds);
    const turned = goal * seconds + (away * (1 - fade)) / pace + (push * (1 - fade * (1 + pace * seconds))) / pace ** 2;
    this.angle += Math.max(0, turned);
    this.rate = Math.max(0, goal + (away + push * seconds) * fade);
    this.gain = (this.gain - pace * push * seconds) * fade;
  }

  private coast(seconds: number): void {
    if (!this.rest) {
      const angle = Math.ceil((this.angle + this.rate / COAST - Math.PI / 2 - 1e-6) / Math.PI) * Math.PI + Math.PI / 2;
      // Mit diesem Tempo wird sie von Anfang an nur langsamer und bleibt genau dort stehen.
      const pace = Math.min(COAST * 2, Math.max(1.6, (2 * this.rate) / Math.max(1e-6, angle - this.angle)));
      this.rest = { angle, pace };
    }
    const { angle, pace } = this.rest;
    const away = this.angle - angle;
    const push = this.rate + pace * away;
    const fade = Math.exp(-pace * seconds);
    this.angle = Math.max(this.angle, angle + (away + push * seconds) * fade);
    this.rate = Math.max(0, (this.rate - pace * push * seconds) * fade);
    this.gain = 0;
  }
}

/** Aufstehen und Hinsetzen: zwei Schwellen, damit es an der Grenze nicht hin und her geht. */
const RISE = { load: 0.95, grade: 0.045 };
const SIT = { load: 0.78, grade: 0.03 };
/** So lange muss es schwer sein, bevor er aufsteht, s. */
const RISE_AFTER = 2;
/** Mindest- und Höchstdauer im Stehen, danach so lange Sitzen, s. */
const STAND_MIN = 4;
const STAND_MAX = 24;
const SIT_MIN = 26;

/** Wiegetritt: 0 = sitzt, 1 = steht. */
export class Stance {
  private readonly blend = new Spring(2.6);
  private standing = false;
  private heavy = 0;
  private since = SIT_MIN;

  get value(): number {
    return Math.min(1, Math.max(0, this.blend.value));
  }

  /** load = Leistung im Verhältnis zur FTP. */
  update(seconds: number, load: number, grade: number, cadence: number): void {
    this.since += seconds;
    if (this.standing) {
      const easy = load < SIT.load || grade < SIT.grade;
      if (cadence <= 0 || (easy && this.since > STAND_MIN) || this.since > STAND_MAX) this.change(false);
    } else {
      this.heavy = cadence > 0 && load > RISE.load && grade > RISE.grade ? this.heavy + seconds : 0;
      if (this.heavy > RISE_AFTER && this.since > SIT_MIN) this.change(true);
    }
    this.blend.follow(this.standing ? 1 : 0, seconds);
  }

  private change(standing: boolean): void {
    this.standing = standing;
    this.since = this.heavy = 0;
  }
}

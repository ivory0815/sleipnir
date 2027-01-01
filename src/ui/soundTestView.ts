import type { Services } from '../app';
import { silentScene } from '../audio/rideAudio';
import { chainRate, freewheelRate, rideScene, type BedSound } from '../audio/mix';
import type { SignalSound } from '../audio/sounds';
import { saveSettings, VOLUME_FIELDS, type Settings, type VolumeSetting } from '../settings';
import { button, card, h, setText, slider, type View } from './dom';

const SIGNALS: readonly { sound: SignalSound; label: string }[] = [
  { sound: 'up', label: 'Ansage schwerer' },
  { sound: 'down', label: 'Ansage leichter' },
  { sound: 'count', label: 'Countdown' },
  { sound: 'change', label: 'Wechsel' },
  { sound: 'fuel', label: 'Trinken und Snack' },
];
const SOUNDS: readonly { sound: BedSound; label: string }[] = [
  { sound: 'wind', label: 'Fahrtwind' },
  { sound: 'tyres', label: 'Reifen' },
  { sound: 'chain', label: 'Kette' },
  { sound: 'freewheel', label: 'Freilauf' },
  { sound: 'birds', label: 'Waldvögel' },
  { sound: 'brook', label: 'Bach' },
];
/** Ablauf einer Ansage mit verkürztem Vorlauf, ms. */
const SEQUENCE: readonly (readonly [at: number, sound: SignalSound])[] = [
  [0, 'up'], [2500, 'count'], [3500, 'count'], [4500, 'count'], [5500, 'change'],
];
/** Mitten im Bergwald, dort sind die Vögel am lautesten. */
const FOREST_AT = 1300;
const BRIDGE_AT = 4230;

/** Hörprobe: jeder Klang einzeln oder mehrere zusammen, Tempo und Trittfrequenz von Hand. */
export function createSoundTestView({ audio }: Services, settings: Settings, onBack: () => void): View {
  const active = new Set<BedSound>();
  let speed = 25;
  let cadence = 80;
  let timer: ReturnType<typeof setInterval> | null = null;
  let sequence: ReturnType<typeof setTimeout>[] = [];

  function apply(): void {
    const scene = silentScene();
    // Freilauf und Kette schließen sich in der Fahrt aus, hier soll beides einzeln gehen.
    const pedalling = rideScene(speed / 3.6, cadence, FOREST_AT);
    const rolling = rideScene(speed / 3.6, 0, BRIDGE_AT);
    const from: Record<BedSound, number> = { ...pedalling.levels, freewheel: rolling.levels.freewheel, brook: rolling.levels.brook };
    const levels = Object.fromEntries(SOUNDS.map(({ sound }) => [sound, active.has(sound) ? from[sound] : 0])) as Record<BedSound, number>;
    audio.update({ ...scene, levels, brightness: pedalling.brightness, chainRate: chainRate(cadence), freewheelRate: freewheelRate(speed / 3.6) });
  }

  function stopSequence(): void {
    for (const entry of sequence) clearTimeout(entry);
    sequence = [];
  }

  const toggles = SOUNDS.map(({ sound, label }) => {
    const element = button(label, () => {
      audio.start();
      if (!active.delete(sound)) active.add(sound);
      render();
      apply();
    }, 'sound');
    return { sound, element };
  });
  function render(): void {
    for (const { sound, element } of toggles) {
      element.setAttribute('aria-pressed', String(active.has(sound)));
      element.classList.toggle('primary', active.has(sound));
    }
  }

  const status = h('p', { class: 'hint', role: 'status' });
  const signalButtons = SIGNALS.map(({ sound, label }) =>
    button(label, () => {
      audio.start();
      stopSequence();
      audio.signal(sound);
    }),
  );

  return {
    element: h(
      'div',
      { class: 'page home' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Ton testen'), h('div', { class: 'actions' }, button('Fertig', onBack, 'primary'))),
      status,
      h(
        'div',
        { class: 'grid' },
        h(
          'div',
          { class: 'stack' },
          card('Fahrgeräusche und Umgebung', h('div', { class: 'sound-buttons' }, ...toggles.map(({ element }) => element)),
            slider('Tempo', { min: 0, max: 60, value: speed, unit: 'km/h' }, (value) => {
              speed = value;
              apply();
            }),
            slider('Trittfrequenz', { min: 0, max: 120, value: cadence, unit: 'U/min' }, (value) => {
              cadence = value;
              apply();
            }),
            h('p', { class: 'hint' }, 'Antippen schaltet ein und aus, mehrere gehen zusammen. Der Freilauf klickt in der Fahrt nur, wenn du nicht trittst.'),
          ),
        ),
        h(
          'div',
          { class: 'stack' },
          card('Signale', h('div', { class: 'sound-buttons' }, ...signalButtons,
            button('Ganze Ansage', () => {
              audio.start();
              stopSequence();
              sequence = SEQUENCE.map(([at, sound]) => setTimeout(() => audio.signal(sound), at));
            }, 'sound-wide'),
          )),
          card('Lautstärke', ...volumeSliders(settings, () => audio.settingsChanged())),
        ),
      ),
    ),
    show() {
      audio.start();
      timer = setInterval(apply, 100);
      render();
    },
    hide() {
      if (timer !== null) clearInterval(timer);
      stopSequence();
      active.clear();
      audio.end();
    },
    tick() {
      setText(status, settings.sound ? audio.describe() : 'Der Ton ist in den Einstellungen ausgeschaltet.');
    },
  };
}

/** Regler; ändern die Einstellungen direkt und speichern. */
export function volumeSliders(settings: Settings, onChange: () => void, only?: readonly VolumeSetting[]): HTMLElement[] {
  return VOLUME_FIELDS.filter(({ key }) => !only || only.includes(key)).map(({ key, label }) =>
    slider(label, { min: 0, max: 100, step: 5, value: settings[key], unit: '%' }, (value) => {
      settings[key] = value;
      saveSettings(settings);
      onChange();
    }),
  );
}

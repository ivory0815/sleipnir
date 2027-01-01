import { formatNumber } from '../lib/format';
import { QUALITY_OPTIONS } from '../scene/quality';
import { DEFAULT_SETTINGS, FUEL_SWITCHES, GRAPHICS_SWITCHES, parseNumber, saveSettings, SETTING_FIELDS, type Settings } from '../settings';
import { button, card, checkbox, h, segmented, setText, type View } from './dom';
import { volumeSliders } from './soundTestView';

/** Zahl mit Komma, ohne überflüssige Nullen am Ende. */
function display(value: number, digits: number): string {
  return formatNumber(Number(value.toFixed(digits)), digits).replace(/,?0+$/, (zeros) => (digits > 0 ? '' : zeros));
}

/** Ändert das übergebene Objekt direkt und speichert nach jeder gültigen Eingabe. */
export function createSettingsView(settings: Settings, actions: { back(): void; testSound(): void }): View {
  const status = h('p', { class: 'hint', role: 'status' }, 'Änderungen werden sofort auf diesem Gerät gespeichert.');
  const save = (): void => {
    setText(
      status,
      saveSettings(settings)
        ? 'Gespeichert auf diesem Gerät.'
        : 'Der Browser hat das Speichern verweigert. Die Werte gelten nur bis zum Neuladen.',
    );
  };

  const inputs = SETTING_FIELDS.map(({ key, label, unit, min, max, digits, optional }) => {
    const input = h('input', { type: 'text', id: `setting-${key}` });
    input.inputMode = 'decimal';
    input.autocomplete = 'off';
    const error = h('p', { class: 'message field-error' });
    error.hidden = true;
    const fill = (): void => {
      input.value = optional && settings[key] === 0 ? '' : display(settings[key], digits);
      error.hidden = true;
      input.removeAttribute('aria-invalid');
    };
    input.addEventListener('change', () => {
      const empty = optional && input.value.trim() === '';
      const value = empty ? 0 : parseNumber(input.value);
      if (value === null || (!empty && (value < min || value > max))) {
        setText(
          error,
          `Bitte ${display(min, digits)} bis ${display(max, digits)} eingeben${optional ? ' oder leer lassen' : ''}.${optional && settings[key] === 0 ? '' : ` Es gilt weiter ${display(settings[key], digits)}.`}`,
        );
        error.hidden = false;
        input.setAttribute('aria-invalid', 'true');
        return;
      }
      settings[key] = Number(value.toFixed(digits));
      fill();
      save();
    });
    const caption = h('label', {}, label);
    caption.htmlFor = input.id;
    return {
      fill,
      element: h('div', { class: 'field' }, caption, h('div', { class: 'field-input' }, input, h('span', { class: 'unit' }, unit)), error),
    };
  });
  const field = (index: number): HTMLElement => inputs[index]!.element;

  const qualitySlot = h('div', {});
  const fuelSwitches = h('div', { class: 'checks' });
  const fuelDetails = h('div', { class: 'stack' });
  const soundSlot = h('div', { class: 'fields' });
  function fill(): void {
    for (const input of inputs) input.fill();
    fuelDetails.hidden = !settings.fuelReminders;
    fuelSwitches.replaceChildren(
      ...FUEL_SWITCHES.filter(({ key }) => key === 'fuelReminders' || settings.fuelReminders).map(({ key, label }) =>
        checkbox(label, settings[key], (on) => {
          settings[key] = on;
          save();
          if (key === 'fuelReminders') fill();
        }),
      ),
    );
    soundSlot.replaceChildren(
      checkbox('Ton an', settings.sound, (on) => {
        settings.sound = on;
        save();
      }),
      ...volumeSliders(settings, save),
    );
    qualitySlot.replaceChildren(
      segmented(QUALITY_OPTIONS, settings.quality, (value) => {
        settings.quality = value;
        save();
      }),
      ...GRAPHICS_SWITCHES.map(({ key, label }) =>
        checkbox(label, settings[key], (on) => {
          settings[key] = on;
          save();
        }),
      ),
    );
  }
  fuelDetails.append(
    h('div', { class: 'fields' }, field(9), field(10), field(11), field(12), field(13), field(14)),
    h(
      'details',
      {},
      h('summary', {}, 'Schweißrate selbst messen'),
      h(
        'ol',
        {},
        h('li', {}, 'Vor der Fahrt ohne Kleidung wiegen.'),
        h('li', {}, 'Eine Stunde wie üblich fahren. Merken, wie viel du trinkst, und bis zum Wiegen nicht zur Toilette gehen.'),
        h('li', {}, 'Abtrocknen und wieder ohne Kleidung wiegen.'),
        h('li', {}, 'Verlust in Gramm plus Getrunkenes in ml ergibt die Schweißrate in ml/h.'),
      ),
      h('p', { class: 'hint' }, 'Beispiel: 80,0 kg vorher, 79,4 kg nachher, 400 ml getrunken: 600 + 400 = 1000 ml/h.'),
    ),
    h('p', { class: 'hint' }, 'Ohne eigene Schweißrate rechnet die App je nach Anstrengung mit 500 bis 750 ml pro Stunde, mit ihr höchstens mit 1000. Elektrolyte kommen ab etwa 60 Minuten, Snacks erst bei Fahrten über 60 Minuten, bei harter Fahrt beides früher.'),
  );
  fill();

  return {
    element: h(
      'div',
      { class: 'page home' },
      h(
        'header',
        { class: 'topbar' },
        h('h1', {}, 'Einstellungen'),
        h('div', { class: 'actions' }, button('Fertig', actions.back, 'primary')),
      ),
      h(
        'div',
        { class: 'grid' },
        h(
          'div',
          { class: 'stack' },
          card(
            'Fahrer und Rad',
            h('div', { class: 'fields' }, field(0), field(1), field(2), field(3)),
            h('p', { class: 'hint' }, 'Die Größe verändert bisher nur die Figur. Die FTP bestimmt Leistungsbereiche und die Ziele der Trainings.'),
          ),
          card('Ton', soundSlot, button('Ton testen', actions.testSound)),
          card('Grafik', qualitySlot),
        ),
        h(
          'div',
          { class: 'stack' },
          card(
            'Rolle',
            h('div', { class: 'fields' }, field(8)),
            h('p', { class: 'hint' }, 'So viel von der Steigung der Strecke bekommt die Rolle. 100 % wie draußen, 0 % immer flach. Tempo und Höhenmeter rechnen immer mit der echten Steigung. In der Fahrt mit + und − änderbar.'),
          ),
          card(
            'Trinken und Essen',
            fuelSwitches,
            fuelDetails,
            h('p', { class: 'hint' }, 'Das sind grobe Richtwerte, keine medizinische Beratung. Trink nach Durst und nicht mehr, als du schwitzt.'),
          ),
          card(
            'Fahrphysik',
            h('div', { class: 'fields' }, field(4), field(5), field(6), field(7)),
            h('p', { class: 'hint' }, 'Gilt ab der nächsten Fahrt.'),
          ),
          h(
            'div',
            { class: 'actions' },
            button('Vorgaben wiederherstellen', () => {
              Object.assign(settings, DEFAULT_SETTINGS);
              fill();
              save();
            }),
          ),
          status,
        ),
      ),
    ),
    show() {
      fill();
    },
  };
}

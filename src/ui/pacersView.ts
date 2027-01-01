import { clampPacerWatts, MAX_PACERS, PACER_LOOKS, PACER_PRESETS, suggestWatts, wattsOf } from '../ride/pacers';
import { saveSettings, type Settings } from '../settings';
import { button, card, checkbox, h, segmented, setText, type View } from './dom';
import { pacerBadge } from './pacerView';
import { stepper } from './stepper';

/** Zahl und Watt der Tempomacher, Windschatten. */
export function createPacersView(settings: Settings, back: () => void): View {
  const status = h('p', { class: 'hint message', role: 'status' });
  status.hidden = true;
  const save = (): void => {
    const ok = saveSettings(settings);
    status.hidden = ok;
    if (!ok) setText(status, 'Der Browser speichert die Auswahl nicht, sie gilt bis zum Neuladen.');
    render();
  };
  const setWatts = (index: number, watts: number): void => {
    settings.pacerWatts = settings.pacerWatts.map((old, other) => (other === index ? watts : old));
    save();
  };

  const rows = PACER_LOOKS.map(({ name }, index) => {
    const share = h('span', { class: 'hint' });
    const watts = stepper(`Tempomacher ${name}`, [-25, -5, 5, 25], (by) => setWatts(index, clampPacerWatts(wattsOf(settings, index) + by)));
    const element = h('div', { class: 'pacer-choice' }, pacerBadge(index), h('div', { class: 'row-text' }, h('h3', {}, name), share), watts.element);
    return { element, share, watts };
  });
  const presets = h('div', { class: 'actions wide-actions' }, ...PACER_PRESETS.map(({ label, shares }) =>
    button(label, () => {
      settings.pacerWatts = shares.map((share) => suggestWatts(share, settings.ftpWatts));
      save();
    }),
  ));
  const details = h('div', { class: 'stack' }, h('p', { class: 'label' }, 'Vorschläge aus der FTP'), presets, ...rows.map(({ element }) => element));
  const draft = card('Windschatten',
    checkbox('Windschatten an', settings.draft, (on) => {
      settings.draft = on;
      save();
    }),
    h('p', {}, 'Dicht hinter einem Tempomacher spart der Fahrer bis zu einem Viertel des Luftwiderstands und fährt bei gleichen Watt schneller. Nach etwa 15 m ist davon fast nichts mehr übrig. Die Watt ändern sich nie.'),
    h('p', { class: 'hint' }, 'Im Flachen bleibst du mit bis zu etwa 7 % weniger Watt am Hinterrad, am Berg nur mit fast gleich viel. Fahrten mit Windschatten haben eigene Bestzeiten, für Geist und Segmente.'),
  );

  function render(): void {
    details.hidden = draft.hidden = settings.pacers === 0;
    for (const [index, { element, share, watts }] of rows.entries()) {
      element.hidden = index >= settings.pacers;
      const value = wattsOf(settings, index);
      watts.set(`${value} W`);
      setText(share, `${Math.round((value / settings.ftpWatts) * 100)} % FTP`);
    }
  }
  render();

  return {
    element: h('div', { class: 'page home' },
      h('header', { class: 'topbar' }, h('h1', {}, 'Tempomacher'), button('Fertig', back, 'primary')),
      status,
      h('div', { class: 'grid pacers' },
        card('Mitfahrer',
          segmented(Array.from({ length: MAX_PACERS + 1 }, (_, count) => ({ value: String(count), label: count === 0 ? 'Ohne' : String(count) })), String(settings.pacers), (value) => {
            settings.pacers = Number(value);
            save();
          }),
          h('p', { class: 'hint' }, 'Sie treten immer dieselben Watt, mit deinem Gewicht und Rad, und werden am Berg langsamer wie du. Los geht es mit deinem ersten Tritt.'),
          details,
        ),
        draft,
      ),
    ),
  };
}

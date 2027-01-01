import { bluetoothExtras } from '../diagnostics/environment';
import type { Recorder } from '../diagnostics/recorder';
import { formatDuration, formatNumber } from '../lib/format';
import { RuntimeClock, WakeLockController, type WakeLockEnv, type WakeLockState } from '../lib/wakeLock';
import { button, card, facts, h, setText, type View } from './dom';

const STATE: Readonly<Record<WakeLockState, { text: string; tone: string }>> = {
  unsupported: { text: 'Nicht unterstützt', tone: 'bad' },
  off: { text: 'Aus', tone: 'idle' },
  requesting: { text: 'Wird angefordert', tone: 'busy' },
  active: { text: 'Aktiv laut Browser', tone: 'good' },
  released: { text: 'Freigegeben', tone: 'busy' },
  error: { text: 'Abgelehnt', tone: 'bad' },
};

export function createDisplayView(recorder: Recorder): View {
  const clock = new RuntimeClock();
  const badge = h('span', { class: 'badge' });
  const detail = h('p', { class: 'message' });
  const time = h('output', { class: 'value large' }, '0:00');
  const details = facts({ gap: 'Längste Unterbrechung', hidden: 'Seite verdeckt' });

  const controller = new WakeLockController(
    { wakeLock: (navigator as unknown as { wakeLock?: WakeLockEnv['wakeLock'] }).wakeLock, document },
    (state, text) => {
      recorder.note('Display', `Wake Lock: ${STATE[state].text}${text ? ` (${text})` : ''}`);
      render();
    },
  );
  const supported = controller.state !== 'unsupported';

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') clock.hidden();
  });

  function finish(result: string): void {
    if (clock.startedAt === null) return;
    const runtimeMs = Date.now() - clock.startedAt;
    recorder.results['display'] = {
      ergebnis: result,
      laufzeitSekunden: Math.round(runtimeMs / 1000),
      laengsteUnterbrechungSekunden: Math.round(clock.longestGapMs / 1000),
      seiteVerdeckt: clock.hiddenCount,
      wakeLock: controller.state,
    };
    recorder.note('Display', `${result} nach ${formatDuration(runtimeMs)}`);
    setText(outcome, `Notiert: ${result} nach ${formatDuration(runtimeMs)}.`);
    clock.stop();
    void controller.disable();
    render();
  }

  const outcome = h('p', { class: 'hint' });
  const startWith = button(
    'Test mit Wake Lock',
    () => {
      clock.start(Date.now());
      setText(outcome, '');
      void controller.enable();
      render();
    },
    'primary',
  );
  startWith.disabled = !supported;
  const startWithout = button('Test ohne Wake Lock', () => {
    void controller.disable();
    clock.start(Date.now());
    setText(outcome, '');
    render();
  });
  const stayedOn = button('Display blieb an', () => finish('Display blieb an'));
  const wentOff = button('Display ging aus', () => finish('Display ging aus'));

  function render(): void {
    const now = Date.now();
    const { text, tone } = STATE[controller.state];
    setText(badge, text);
    badge.dataset['tone'] = tone;
    setText(
      detail,
      supported
        ? controller.detail
        : 'Dieser Browser bietet keine Screen Wake Lock API. Test ohne Wake Lock durchführen oder die iPad-Einstellung rechts nutzen.',
    );
    detail.hidden = !detail.textContent;
    const running = clock.startedAt !== null;
    if (clock.startedAt !== null) setText(time, formatDuration(now - clock.startedAt));
    details.set('gap', clock.longestGapMs < 2000 ? 'keine' : `${formatNumber(clock.longestGapMs / 1000)} s`);
    details.set('hidden', `${clock.hiddenCount}-mal`);
    stayedOn.disabled = wentOff.disabled = !running;
  }
  render();

  const extras = bluetoothExtras();
  return {
    element: h(
      'div',
      { class: 'grid' },
      h(
        'section',
        { class: 'card' },
        h('header', {}, h('h2', {}, 'Display bleibt an'), badge),
        time,
        detail,
        details.element,
        h('div', { class: 'actions' }, startWith, startWithout),
        h('div', { class: 'actions' }, stayedOn, wentOff),
        outcome,
      ),
      card(
        'So wird getestet',
        h(
          'ol',
          { class: 'steps' },
          h('li', {}, 'Am iPad unter Einstellungen, Anzeige & Helligkeit, Automatische Sperre eine kurze Zeit wählen, z. B. 2 Minuten.'),
          h('li', {}, 'Test starten und das iPad mindestens doppelt so lange nicht berühren.'),
          h('li', {}, 'Ergebnis antippen. Eine lange Unterbrechung spricht dafür, dass das Display aus war.'),
          h('li', {}, 'Zusätzlich einmal kurz in eine andere App wechseln: Der Status muss danach wieder auf Aktiv springen.'),
        ),
        h('p', {}, '„Aktiv laut Browser“ ist nur dessen Auskunft. Ob das Display wirklich an bleibt, zeigt allein dieser Test.'),
        h('h3', {}, 'Falls es nicht klappt'),
        h('p', {}, 'Vor dem Training Automatische Sperre auf „Nie“ stellen und danach zurücksetzen. Im Stromsparmodus sperrt iPadOS trotzdem früher.'),
        h('p', {}, 'Auch in den Einstellungen von Bluefy nachsehen, ob es dort eine Option für das Display gibt. Das ist hier nicht geprüft.'),
        h(
          'p',
          { class: 'hint' },
          extras.length > 0
            ? `Nicht standardisierte Funktionen in navigator.bluetooth (in diesem Test nicht benutzt): ${extras.join(', ')}`
            : 'Keine browsereigenen Zusatzfunktionen in navigator.bluetooth gefunden.',
        ),
      ),
    ),
    tick(now) {
      clock.tick(now);
      render();
    },
  };
}

import type { RawEntry, Recorder, SourceState } from '../diagnostics/recorder';
import { formatClock, formatDuration, formatNumber } from '../lib/format';
import type { DemoTrainerSource } from '../sensors/demoSource';
import { CONTROL_TEXT, type TrainerControl } from '../sensors/trainerControl';
import type { ConnectionState, Metric, SensorSource, SensorStatus } from '../sensors/types';
import { nameOf, shortUuid } from '../sensors/uuids';
import { button, card, facts, h, setText, type View } from './dom';

export const STATE_TEXT: Readonly<Record<ConnectionState, string>> = {
  idle: 'Nicht verbunden',
  choosing: 'Gerät auswählen',
  connecting: 'Verbinde',
  connected: 'Verbunden',
  reconnecting: 'Verbinde neu',
  disconnected: 'Getrennt',
  error: 'Nicht möglich',
};

const LOG_ROWS = 60;

export function stateTone(state: ConnectionState): string {
  if (state === 'connected') return 'good';
  if (state === 'error') return 'bad';
  return state === 'idle' || state === 'disconnected' ? 'idle' : 'busy';
}

function statusText(status: SensorStatus, now: number): string {
  const base = STATE_TEXT[status.state];
  if (status.state !== 'reconnecting' || status.nextRetryAt === null) return base;
  return `${base} in ${Math.max(0, Math.ceil((status.nextRetryAt - now) / 1000))} s`;
}

/** Karte eines Sensors: großer Wert, Status, Eckdaten, Knöpfe. */
function sensorCard(options: {
  title: string;
  unit: string;
  metric: Metric;
  size: 'large' | 'small';
  state: () => SourceState;
  buttons: (showAll: () => boolean) => HTMLButtonElement[];
  /** Quelle, auf die sich "Neu verbinden" und "Trennen" beziehen. */
  source: SensorSource;
}): { element: HTMLElement; render(now: number): void } {
  const value = h('output', { class: `value ${options.size}` }, '–');
  const badge = h('span', { class: 'badge' });
  const message = h('p', { class: 'message' });
  const details = facts({
    device: 'Gerät',
    duration: 'Verbunden seit',
    drops: 'Abbrüche',
    failed: 'Fehlversuche',
    battery: 'Batterie',
    packet: 'Letztes Paket',
  });

  const showAll = h('input', { type: 'checkbox' });
  const reconnect = button('Neu verbinden', () => options.source.reconnect());
  const disconnect = button('Trennen', () => options.state().source.disconnect());

  const element = h(
    'section',
    { class: `card sensor ${options.size}` },
    h('header', {}, h('h2', {}, options.title), badge),
    h('div', { class: 'reading' }, value, h('span', { class: 'unit' }, options.unit)),
    message,
    details.element,
    h('div', { class: 'actions' }, ...options.buttons(() => showAll.checked), reconnect, disconnect),
    h('label', { class: 'check' }, showAll, h('span', {}, 'Alle Geräte anzeigen, falls der Sensor in der Liste fehlt')),
  );

  return {
    element,
    render(now) {
      const state = options.state();
      const { status } = state.source;
      const reading = state.values[options.metric];
      setText(value, reading == null ? '–' : String(Math.round(reading)));
      setText(badge, state.source.kind === 'demo' ? 'Demo, simuliert' : statusText(status, now));
      badge.dataset['tone'] = state.source.kind === 'demo' ? 'demo' : stateTone(status.state);
      setText(message, status.message ?? '');
      message.hidden = !status.message;
      details.set('device', status.deviceName ?? '–');
      details.set('duration', status.connectedSince === null ? '–' : formatDuration(now - status.connectedSince));
      details.set('drops', String(status.drops));
      details.set('failed', String(status.failedAttempts));
      const battery = state.values.battery;
      details.set('battery', battery == null ? '–' : `${battery} %`);
      details.set(
        'packet',
        state.lastPacketAt === null ? '–' : `vor ${formatNumber(Math.max(0, now - state.lastPacketAt) / 1000, 1)} s`,
      );
      reconnect.disabled = options.source.status.deviceName === null || options.source.status.state === 'choosing';
      disconnect.disabled = !['connected', 'connecting', 'reconnecting'].includes(status.state);
    },
  };
}

export function createSensorsView(
  recorder: Recorder,
  sources: { trainer: SensorSource; control: TrainerControl; cadence: SensorSource; heartRate: SensorSource; demo: DemoTrainerSource },
  activeTrainer: () => SourceState,
): View {
  const { trainer, control, cadence, heartRate, demo } = sources;

  /** Die Demo hat ihre eigene Steuerung. */
  const activeControl = (): TrainerControl => (demo.status.state === 'connected' ? demo.control : control);
  const trainerCard = sensorCard({
    title: 'Rolle (FTMS)',
    unit: 'W',
    metric: 'power',
    size: 'large',
    source: trainer,
    state: activeTrainer,
    buttons: (showAll) => [
      button(
        'Rolle verbinden',
        () => {
          demo.disconnect();
          void trainer.connect({ showAllDevices: showAll() });
        },
        'primary',
      ),
      button('Demo starten', () => {
        trainer.disconnect();
        void demo.connect();
      }),
    ],
  });
  const controlState = h('p', { class: 'hint', role: 'status' });
  const controlCard = card(
    'Steuerung testen',
    controlState,
    h(
      'div',
      { class: 'actions' },
      button('5 % Steigung', () => activeControl().drive({ kind: 'sim', grade: 0.05, crr: 0.005, cw: 0.21 })),
      button('Flach', () => activeControl().drive({ kind: 'sim', grade: 0, crr: 0.005, cw: 0.21 })),
      button('ERG 100 W', () => activeControl().drive({ kind: 'erg', watts: 100 })),
      button('ERG 180 W', () => activeControl().drive({ kind: 'erg', watts: 180 })),
      button('Freigeben', () => activeControl().release()),
    ),
  );
  const cadenceCard = sensorCard({
    title: 'Trittfrequenz (optional)',
    unit: 'U/min',
    metric: 'cadence',
    size: 'small',
    source: cadence,
    state: () => recorder.stateOf(cadence),
    buttons: (showAll) => [button('Sensor verbinden', () => void cadence.connect({ showAllDevices: showAll() }), 'primary')],
  });
  const heartCard = sensorCard({
    title: 'Puls (optional)',
    unit: 'S/min',
    metric: 'heartRate',
    size: 'small',
    source: heartRate,
    state: () => recorder.stateOf(heartRate),
    buttons: (showAll) => [
      button('Pulsgurt verbinden', () => void heartRate.connect({ showAllDevices: showAll() }), 'primary'),
    ],
  });

  const services = h('div', { class: 'services' });
  const servicesCard = card('Gefundene Dienste', services);

  let paused = false;
  const log = h('ol', { class: 'log', 'aria-label': 'Rohdaten' });
  const emptyLog = h('p', { class: 'hint' }, 'Noch keine Pakete. Rolle verbinden oder Demo starten.');
  const pause = button('Anhalten', () => {
    paused = !paused;
    setText(pause, paused ? 'Weiter' : 'Anhalten');
    if (!paused) fillLog();
  });
  const clear = button('Leeren', () => {
    recorder.raw.clear();
    fillLog();
  });
  const logCard = h(
    'section',
    { class: 'card wide' },
    h('header', {}, h('h2', {}, 'Rohdaten'), h('div', { class: 'actions' }, pause, clear)),
    emptyLog,
    log,
  );

  function row(entry: RawEntry): HTMLElement {
    return h(
      'li',
      {},
      h('time', {}, formatClock(entry.at)),
      h('span', { class: 'source' }, `${entry.source} ${entry.characteristic}`),
      h('code', {}, entry.hex),
      h('span', {}, entry.text),
    );
  }
  function fillLog(): void {
    log.replaceChildren(...recorder.raw.last(LOG_ROWS).reverse().map(row));
    emptyLog.hidden = log.childElementCount > 0;
  }
  recorder.onRaw = (entry) => {
    if (paused) return;
    log.prepend(row(entry));
    while (log.childElementCount > LOG_ROWS) log.lastElementChild?.remove();
    emptyLog.hidden = true;
  };

  let shownServices: unknown[] = [];
  function renderServices(): void {
    const current = recorder.states.filter((state) => state.services.length > 0);
    const lists = current.map((state) => state.services);
    if (services.childElementCount > 0 && lists.length === shownServices.length && lists.every((list, index) => list === shownServices[index])) return;
    shownServices = lists;
    if (current.length === 0) {
      services.replaceChildren(h('p', { class: 'hint' }, 'Wird nach dem Verbinden gefüllt.'));
      return;
    }
    services.replaceChildren(
      ...current.flatMap((state) =>
        state.services.map((service) =>
          h(
            'div',
            { class: 'service' },
            h('h3', {}, `${nameOf(service.uuid)} `, h('code', {}, shortUuid(service.uuid)), ` · ${state.source.label}`),
            h(
              'ul',
              {},
              ...service.characteristics.map((entry) =>
                h(
                  'li',
                  {},
                  h('code', {}, shortUuid(entry.uuid)),
                  ` ${nameOf(entry.uuid)} `,
                  h('span', { class: 'props' }, entry.properties.join(', ') || 'keine Properties gemeldet'),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function render(now: number): void {
    trainerCard.render(now);
    cadenceCard.render(now);
    const { state, features } = activeControl();
    setText(controlState, `${CONTROL_TEXT[state]}${state === 'offline' ? '' : `. Steigung: ${features.sim ? 'ja' : 'nein'}, Zielleistung: ${features.erg ? 'ja' : 'nein'}`}`);
    heartCard.render(now);
    renderServices();
  }
  recorder.onChange = () => render(Date.now());
  render(Date.now());

  return {
    element: h(
      'div',
      { class: 'grid sensors' },
      h('div', { class: 'stack' }, trainerCard.element, controlCard),
      h('div', { class: 'stack' }, cadenceCard.element, heartCard.element, servicesCard),
      logCard,
    ),
    tick: render,
  };
}

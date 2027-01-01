import type { Services } from '../app';
import type { SourceState } from '../diagnostics/recorder';
import { createDisplayView } from './displayView';
import { button, h, setText, type View } from './dom';
import { createEnvironmentView } from './environmentView';
import { createExportView } from './exportView';
import { createSceneView } from './sceneView';
import { createSensorsView, STATE_TEXT, stateTone } from './sensorsView';

/** Diagnoseseite aus Schritt 2. Nutzt dieselben Sensoren wie die Fahrt. */
export function createDiagnosticsPage(services: Services, onBack: () => void): View {
  const { recorder, trainer, control, cadence, heartRate, diagnosticDemo: demo } = services;

  /** Die Demo ersetzt den Sensor, solange sie läuft. */
  const activeTrainer = (): SourceState => recorder.stateOf(demo.status.state === 'connected' ? demo : trainer);
  const currentCadence = (): number | null => (cadence.status.state === 'connected' ? recorder.stateOf(cadence) : activeTrainer()).values.cadence ?? null;

  const tabs: { id: string; label: string; view: View }[] = [
    { id: 'sensoren', label: 'Sensoren', view: createSensorsView(recorder, { trainer, control, cadence, heartRate, demo }, activeTrainer) },
    { id: 'display', label: 'Display', view: createDisplayView(recorder) },
    { id: '3d', label: '3D', view: createSceneView(recorder, currentCadence) },
    { id: 'export', label: 'Export', view: createExportView(recorder) },
    { id: 'umgebung', label: 'Umgebung', view: createEnvironmentView(recorder) },
  ];

  const miniCadence = h('strong', {}, '–');
  const miniState = h('span', { class: 'badge' });
  const buttons = tabs.map((tab) =>
    h('button', { type: 'button', role: 'tab', id: `tab-${tab.id}`, onclick: () => select(tab.id) }, tab.label),
  );
  const main = h('main', {});
  for (const tab of tabs) {
    tab.view.element.setAttribute('role', 'tabpanel');
    tab.view.element.setAttribute('aria-labelledby', `tab-${tab.id}`);
    tab.view.element.hidden = true;
    main.append(tab.view.element);
  }

  let selected = 'sensoren';
  function select(id: string): void {
    selected = id;
    for (const [index, tab] of tabs.entries()) {
      const active = tab.id === id;
      if (!active && !tab.view.element.hidden) tab.view.hide?.();
      const opened = active && tab.view.element.hidden;
      tab.view.element.hidden = !active;
      buttons[index]?.setAttribute('aria-selected', String(active));
      if (opened) tab.view.show?.();
    }
    main.scrollTop = 0;
  }

  return {
    element: h(
      'div',
      { class: 'page diagnostics' },
      h(
        'nav',
        {},
        button('Startseite', onBack),
        h('h1', {}, 'Diagnose'),
        h('div', { class: 'tabs', role: 'tablist' }, ...buttons),
        h('div', { class: 'mini' }, h('p', {}, miniCadence, ' U/min'), miniState),
      ),
      main,
    ),
    show() {
      select(selected);
    },
    hide() {
      control.release();
      demo.control.release();
      for (const { view } of tabs) {
        if (!view.element.hidden) view.hide?.();
        view.element.hidden = true;
        view.leave?.();
      }
    },
    tick(now) {
      for (const { view } of tabs) view.tick?.(now);
      const { source } = activeTrainer();
      const rpm = currentCadence();
      setText(miniCadence, rpm === null ? '–' : String(Math.round(rpm)));
      setText(miniState, source.kind === 'demo' ? 'Demo' : STATE_TEXT[source.status.state]);
      miniState.dataset['tone'] = source.kind === 'demo' ? 'demo' : stateTone(source.status.state);
    },
  };
}

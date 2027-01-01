import { downloadFile, shareFile, type ExportFile, type ExportResult } from '../lib/exporters';
import { errorText } from '../lib/format';
import { browserBluetooth } from '../sensors/gatt';
import { button, h, setText } from './dom';

/** Bluefy erkennt man an seiner Zusatzfunktion. Dort bewirkt Herunterladen nichts (am iPad geprüft). */
const DOWNLOAD_WORKS = typeof browserBluetooth()?.setScreenDimEnabled !== 'function';

/**
 * Tasten zum Teilen und, außerhalb von Bluefy, zum Herunterladen. create() läuft im Fingertipp
 * und muss sofort fertig sein: Nach einer Wartezeit verweigert iOS das Teilen.
 */
export function shareButtons(
  files: readonly { label: string; create: () => ExportFile }[],
  note: (text: string) => void,
): HTMLElement {
  const status = h('p', { class: 'hint', role: 'status' });
  status.hidden = true;
  const report = (name: string, { text }: ExportResult): void => {
    note(`${name}: ${text}`);
    setText(status, `${name}: ${text}`);
    status.hidden = false;
  };
  const run = (create: () => ExportFile, send: (file: ExportFile) => ExportResult | Promise<ExportResult>) => (): void => {
    try {
      const file = create();
      void Promise.resolve(send(file)).then((result) => report(file.name, result));
    } catch (error) {
      report('Export', { ok: false, text: errorText(error) });
    }
  };
  return h(
    'div',
    { class: 'share' },
    h(
      'div',
      { class: 'actions' },
      ...files.map(({ label, create }, index) => button(`${label} teilen`, run(create, shareFile), index === 0 ? 'primary' : '')),
      ...(DOWNLOAD_WORKS ? files.map(({ label, create }) => button(`${label} herunterladen`, run(create, downloadFile))) : []),
    ),
    status,
  );
}

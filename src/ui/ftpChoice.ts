import { saveSettings, type Settings } from '../settings';
import { confirmButton } from './confirmButton';
import { h, setText } from './dom';

/** Eine vorgeschlagene FTP übernehmen, erst nach Rückfrage. allowed false = nur anzeigen. */
export function createFtpChoice(settings: Settings, ftpWatts: number, allowed: boolean, onChange: () => void = () => {}): HTMLElement[] {
  const status = h('p', { role: 'status' });
  const slot = h('div', {});
  const render = (): void => {
    const same = Math.round(settings.ftpWatts) === ftpWatts;
    setText(status, same ? `Deine FTP steht auf ${ftpWatts} W.` : `Eingestellt sind ${Math.round(settings.ftpWatts)} W.`);
    slot.replaceChildren(
      ...(same || !allowed || ftpWatts < 50 || ftpWatts > 600
        ? []
        : [
            confirmButton(`FTP auf ${ftpWatts} W setzen`, `FTP von ${Math.round(settings.ftpWatts)} auf ${ftpWatts} W ändern?`, () => {
              settings.ftpWatts = ftpWatts;
              const saved = saveSettings(settings);
              render();
              if (!saved) setText(status, `FTP ${ftpWatts} W gilt nur bis zum Neuladen, der Browser speichert sie nicht.`);
              onChange();
            }, { yes: 'Ja, übernehmen', no: 'Nein' }),
          ]),
    );
  };
  render();
  return [status, slot];
}

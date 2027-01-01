import type { Recorder } from '../diagnostics/recorder';
import { copyText, createTestFit, downloadFile, shareFile, type ExportFile, type ExportResult } from '../lib/exporters';
import { errorText, formatClock, formatDateTime } from '../lib/format';
import { readRecord, writeRecord } from '../lib/storageTest';
import { button, card, h, setText, type View } from './dom';

interface Attempt {
  zeit: string;
  weg: string;
  datei: string;
  browserMeldung: string;
  angekommen: 'ja' | 'nein' | 'offen';
}

export function createExportView(recorder: Recorder): View {
  const attempts: Attempt[] = [];
  recorder.results['export'] = attempts;
  const list = h('ul', { class: 'attempts' });
  const emptyList = h('p', { class: 'hint' }, 'Noch nichts exportiert.');

  function protocol(): ExportFile {
    const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    return { name: `diagnose-${stamp}.json`, type: 'application/json', content: recorder.toJson() };
  }

  function report(way: string, file: string, result: ExportResult): void {
    const attempt: Attempt = {
      zeit: new Date().toISOString(),
      weg: way,
      datei: file,
      browserMeldung: result.text,
      angekommen: result.ok ? 'offen' : 'nein',
    };
    attempts.push(attempt);
    recorder.note('Export', `${way}, ${file}: ${result.text}`);
    const text = h('p', {}, h('strong', {}, `${way}, ${file}`), ` (${formatClock(Date.now())})`, h('br'), result.text);
    const item = h('li', { 'data-tone': result.ok ? 'busy' : 'bad' }, text);
    if (result.ok) {
      const confirm = (arrived: 'ja' | 'nein'): void => {
        attempt.angekommen = arrived;
        item.dataset['tone'] = arrived === 'ja' ? 'good' : 'bad';
        actions.replaceChildren(arrived === 'ja' ? 'Angekommen' : 'Nicht angekommen');
      };
      const actions = h(
        'div',
        { class: 'actions' },
        button('Ist angekommen', () => confirm('ja')),
        button('Fehlt', () => confirm('nein')),
      );
      item.append(actions);
    }
    list.prepend(item);
    emptyList.hidden = true;
  }

  const download = (file: ExportFile): void => report('Download', file.name, downloadFile(file));
  const share = (file: ExportFile): void => {
    void shareFile(file).then((result) => report('Teilen', file.name, result));
  };

  const textArea = h('textarea', { class: 'export-text', 'aria-label': 'Diagnose-Protokoll als Text' });
  textArea.readOnly = true;
  textArea.hidden = true;

  const storageStatus = h('p', {}, 'Wird gelesen');
  const pageLoadId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;

  function storageResult(text: string, result: string): void {
    setText(storageStatus, text);
    recorder.results['indexedDb'] = result;
    recorder.note('IndexedDB', text);
  }

  async function checkStorage(): Promise<void> {
    try {
      const record = await readRecord();
      if (!record) {
        storageResult('Noch kein Eintrag vorhanden. Erst schreiben, dann Seite neu laden.', 'kein Eintrag');
      } else if (record.pageLoadId === pageLoadId) {
        storageResult(`Geschrieben um ${formatDateTime(record.writtenAt)}. Jetzt Seite neu laden.`, 'geschrieben, Neuladen offen');
      } else {
        storageResult(`Bestanden: Eintrag vom ${formatDateTime(record.writtenAt)} nach dem Neuladen gelesen.`, 'nach Neuladen gelesen');
      }
    } catch (error) {
      storageResult(`Fehler: ${errorText(error)}`, `Fehler: ${errorText(error)}`);
    }
  }
  void checkStorage();

  return {
    element: h(
      'div',
      { class: 'grid' },
      h(
        'div',
        { class: 'stack' },
        card(
          'Diagnose-Protokoll (JSON)',
          h(
            'div',
            { class: 'actions' },
            button('Herunterladen', () => download(protocol()), 'primary'),
            button('Teilen', () => share(protocol())),
            button('Text kopieren', () => {
              void copyText(recorder.toJson()).then((result) => report('Zwischenablage', 'Protokoll', result));
            }),
            button('Text anzeigen', () => {
              textArea.value = recorder.toJson();
              textArea.hidden = false;
              textArea.focus();
              textArea.select();
            }),
          ),
          textArea,
          h('p', { class: 'hint' }, 'Enthält Gerätenamen, User-Agent, Adresse der App und Rohdaten.'),
        ),
        card(
          'Binäre Testdatei (.fit)',
          h('p', {}, 'Nur ein Bytemuster mit 1024 Byte, kein Training. Nicht bei Trainingsdiensten hochladen.'),
          h(
            'div',
            { class: 'actions' },
            button('Herunterladen', () => download(createTestFit()), 'primary'),
            button('Teilen', () => share(createTestFit())),
          ),
        ),
        card(
          'Speicher im Browser (IndexedDB)',
          storageStatus,
          h(
            'div',
            { class: 'actions' },
            button(
              'Eintrag schreiben',
              () => {
                void writeRecord({ writtenAt: Date.now(), pageLoadId }).then(checkStorage, (error: unknown) =>
                  storageResult(`Fehler: ${errorText(error)}`, `Fehler: ${errorText(error)}`),
                );
              },
              'primary',
            ),
            button('Seite neu laden', () => location.reload()),
          ),
          h('p', { class: 'hint' }, 'Neuladen trennt die Sensoren und leert das Protokoll. Vorher exportieren.'),
        ),
      ),
      card('Ergebnisse', emptyList, list),
    ),
  };
}

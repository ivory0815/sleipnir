import { errorText } from './format';

/** Exportwege. Jeder Weg meldet nur, was der Browser meldet, nicht ob die Datei ankam. */

export interface ExportFile {
  name: string;
  type: string;
  content: string | Uint8Array<ArrayBuffer>;
}

export interface ExportResult {
  ok: boolean;
  text: string;
}

export const TEST_FIT_NAME = 'TESTDATEI-kein-Training.fit';

/**
 * 1024 Byte: viermal alle Werte 0x00 bis 0xFF. Kein gültiges FIT, sondern ein Muster, an dem
 * man erkennt, ob der Weg Bytes verändert (Prüfsumme steht in der README).
 */
export function createTestFit(): ExportFile {
  return {
    name: TEST_FIT_NAME,
    type: 'application/octet-stream',
    content: Uint8Array.from({ length: 1024 }, (_, index) => index & 0xff),
  };
}

export function downloadFile(file: ExportFile): ExportResult {
  try {
    const url = URL.createObjectURL(new Blob([file.content], { type: file.type }));
    const link = document.createElement('a');
    if (!('download' in link)) {
      URL.revokeObjectURL(url);
      return { ok: false, text: 'Browser kennt das Download-Attribut nicht.' };
    }
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    // iOS liest den Blob teils erst nach der Rückfrage an den Nutzer.
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return { ok: true, text: 'Download angestoßen. Bitte nachsehen, ob die Datei angekommen ist.' };
  } catch (error) {
    return { ok: false, text: errorText(error) };
  }
}

/** Muss direkt aus dem Fingertipp heraus aufgerufen werden. */
export async function shareFile(file: ExportFile): Promise<ExportResult> {
  if (typeof navigator.share !== 'function') {
    return { ok: false, text: 'navigator.share ist nicht vorhanden.' };
  }
  try {
    const data = { files: [new File([file.content], file.name, { type: file.type })] };
    if (typeof navigator.canShare === 'function' && !navigator.canShare(data)) {
      return { ok: false, text: 'Browser lehnt das Teilen dieses Dateityps ab (canShare = false).' };
    }
    await navigator.share(data);
    return { ok: true, text: 'Teilen abgeschlossen. Bitte nachsehen, ob die Datei angekommen ist.' };
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { ok: false, text: 'Teilen abgebrochen.' };
    }
    return { ok: false, text: errorText(error) };
  }
}

export async function copyText(text: string): Promise<ExportResult> {
  if (typeof navigator.clipboard?.writeText !== 'function') {
    return { ok: false, text: 'Zwischenablage nicht verfügbar. Text anzeigen und von Hand kopieren.' };
  }
  try {
    await navigator.clipboard.writeText(text);
    return { ok: true, text: `${text.length} Zeichen kopiert.` };
  } catch (error) {
    return { ok: false, text: errorText(error) };
  }
}

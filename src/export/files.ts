import type { ExportFile } from '../lib/exporters';
import { fileStem, type RideRecord } from '../ride/record';
import { createFit } from './fit';
import { createTcx } from './tcx';

/** Mit diesem Typ kam die Testdatei am iPad bytegenau an; über das Format entscheidet die Endung. */
const TYPE = 'application/octet-stream';

export function fitFile(record: RideRecord): ExportFile {
  return { name: `${fileStem(record)}.fit`, type: TYPE, content: createFit(record) };
}

export function tcxFile(record: RideRecord): ExportFile {
  return { name: `${fileStem(record)}.tcx`, type: TYPE, content: createTcx(record) };
}

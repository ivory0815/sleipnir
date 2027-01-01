import { errorText } from './format';

export type Persistence = 'granted' | 'denied' | 'unsupported' | 'error';

export interface PersistenceResult {
  state: Persistence;
  text: string;
}

type StorageApi = Partial<Pick<StorageManager, 'persist' | 'persisted'>>;

/** Bittet den Browser, die Daten dauerhaft zu behalten, und meldet, was er geantwortet hat. */
export async function requestPersistence(
  storage: StorageApi | undefined = typeof navigator === 'undefined' ? undefined : navigator.storage,
): Promise<PersistenceResult> {
  if (typeof storage?.persist !== 'function') {
    return {
      state: 'unsupported',
      text: 'Dieser Browser kennt keine Zusage für dauerhaftes Speichern. Er könnte Fahrten von sich aus löschen, deshalb regelmäßig ein Backup machen.',
    };
  }
  try {
    const kept = (typeof storage.persisted === 'function' && (await storage.persisted())) || (await storage.persist());
    return kept
      ? {
          state: 'granted',
          text: 'Der Browser hat dauerhaftes Speichern zugesagt. Wer die App oder ihre Websitedaten löscht, löscht trotzdem alle Fahrten.',
        }
      : {
          state: 'denied',
          text: 'Der Browser hat dauerhaftes Speichern nicht zugesagt. Er könnte Fahrten bei Platzmangel löschen, deshalb regelmäßig ein Backup machen.',
        };
  } catch (error) {
    return { state: 'error', text: `Die Anfrage für dauerhaftes Speichern ist gescheitert (${errorText(error)}). Regelmäßig ein Backup machen.` };
  }
}

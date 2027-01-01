import type { Services } from '../app';
import { errorText, formatNumber } from '../lib/format';
import { requestPersistence } from '../lib/persistence';
import { LONGEST } from '../real/types';
import { MAX_BYTES } from '../ride/gpx';
import { Track, type Route } from '../ride/route';
import { isComplete, isCurrent, type Surroundings } from '../ride/surroundings';
import { saveSettings, type Settings } from '../settings';
import { RealError, type BuildProgress } from '../real/build';
import { confirmButton } from './confirmButton';
import { button, card, h, setText, type View } from './dom';
import { createProfile } from './profileView';

export const routeKind = (route: Route): string => (route.loop ? 'Rundkurs' : 'Von A nach B');

/** "8,0 km, 44 Höhenmeter je Runde" */
export function routeFacts(route: Route): string {
  return `${formatNumber(route.length / 1000, 1)} km, ${Math.round(route.ascent)} Höhenmeter${route.loop ? ' je Runde' : ''}`;
}

/** Steilster Anstieg über je 100 m. */
export function steepest(route: Route): number {
  let most = 0;
  for (let at = 0; at + 100 <= route.length; at += 50) most = Math.max(most, (route.heightAt(at + 100) - route.heightAt(at)) / 100);
  return most;
}

/** Verlangt die Lizenz der Kartendaten (ODbL). */
export const MAP_CREDIT = '© OpenStreetMap-Mitwirkende';

export const surroundingsOf = (route: Route): Surroundings | null => (route instanceof Track ? (route.data.surroundings ?? null) : null);

/** Auch die Höhendaten wollen genannt sein. */
const HEIGHT_CREDIT =
  'Höhen: Terrain Tiles von Mapzen. Europa: Copernicus-Daten, gefördert von der Europäischen Union (EU-DEM), Österreich © offene Daten Österreichs (DGM), Norwegen © Kartverket, Großbritannien © Environment Agency 2015. Übrige Welt: U.S. Geological Survey, NOAA und andere';

/** Auswahl der Strecke und GPX-Import. */
export function createRoutesView({ library, recorder, overpass, worlds, keepAwake }: Services, settings: Settings, back: () => void): View {
  const list = h('ul', { class: 'routes' });
  const status = h('p', { class: 'hint', role: 'status' });
  status.hidden = true;
  const say = (text: string, bad = false): void => {
    setText(status, text);
    status.classList.toggle('message', bad);
    status.hidden = text === '';
  };

  function choose(route: Route): void {
    settings.course = route.id;
    if (!saveSettings(settings)) say('Der Browser speichert die Auswahl nicht, sie gilt bis zum Neuladen.');
    for (const item of list.querySelectorAll<HTMLElement>('.route')) item.setAttribute('aria-pressed', String(item.dataset['route'] === route.id));
  }

  function row(route: Route): HTMLElement {
    const climb = steepest(route);
    const item = h(
      'button',
      { type: 'button', class: 'route', 'aria-pressed': String(route.id === library.chosen(settings.course).id), 'data-route': route.id },
      h('strong', {}, route.name),
      h('span', { class: 'route-kind' }, routeKind(route)),
      createProfile(route).element,
      h('span', { class: 'route-facts' }, `${routeFacts(route)}${climb >= 0.01 ? `, bis ${formatNumber(climb * 100, 0)} %` : ', flach'}`),
    );
    item.addEventListener('click', () => choose(route));
    if (!library.isImported(route)) return h('li', {}, item);
    return h('li', {}, item, h('div', { class: 'actions' }, ...surroundingsRow(route), confirmButton('Löschen', 'Strecke löschen? Fahrten bleiben.', () => {
      library.remove(route).then(
        () => {
          // Scheitert das, liegt nur Unbenutztes herum.
          void worlds.remove(route.id).catch(() => recorder.note('Echte Strecke', 'Löschen gescheitert'));
          if (settings.course === route.id) choose(library.chosen(''));
          render();
          say(`„${route.name}“ ist gelöscht.`);
        },
        (error: unknown) => say(`Löschen gescheitert: ${errorText(error)}`, true),
      );
    })));
  }

  // --- Echte Umgebung ---
  /** Läuft gerade eine Abfrage, dann für diese Strecke. Beim Verlassen der Seite endet sie: In der Fahrt gibt es kein Netz. */
  let loading: { id: string; controller: AbortController; real?: boolean } | null = null;
  /** Ladebalken der echten Strecke, steht bei der Strecke, die gerade lädt. */
  const bar = Object.assign(h('progress', { class: 'load-bar', 'aria-label': 'Fortschritt beim Laden der echten Strecke' }), { max: 1 });

  function surroundingsRow(route: Route): (HTMLElement | false)[] {
    const parts = surroundingsParts(route);
    return loading?.real && loading.id === route.id ? [...parts, bar] : parts;
  }

  function surroundingsParts(route: Route): (HTMLElement | false)[] {
    if (!(route instanceof Track)) return [];
    const loaded = worlds.loaded;
    const real = loaded.worlds.get(route.id);
    if (real) {
      const size = formatNumber(real.bytes / 1e6, 1);
      const [older, started] = [loaded.older.has(route.id), loaded.started.has(route.id)];
      const reload = loading?.id === route.id ? button('Abbrechen', () => loading?.controller.abort()) : button(started ? 'Echte Strecke weiterladen' : 'Echte Strecke neu laden', () => void loadReal(route, ''));
      if (loading && loading.id !== route.id) reload.disabled = true;
      return [
        h('p', { class: 'hint route-map' }, `Echte Strecke 1:1, ${real.houses} Häuser, ${size} MB, ${MAP_CREDIT}`),
        older && h('p', { class: 'hint route-map' }, 'Neu geladen ist sie besser: Bodenwellen sind geglättet, Flüsse liegen im Ufer, und Häuser und Mauern stehen nicht mehr im Weg. Bis dahin bleibt sie, wie sie ist.'),
        (older || started || loading?.id === route.id) && reload,
        started && loading === null && confirmButton('Geholtes verwerfen', 'Die schon geholten Karten löschen? Die echte Strecke bleibt.', () => dropStarted(route)),
        confirmButton('Echte Strecke löschen', `${size} MB freigeben? Die Strecke bleibt, mit der bisherigen Umgebung.`, () => dropReal(route)),
      ];
    }
    if (route.data.origin && loading?.id !== route.id) {
      const [started, outdated] = [loaded.started.has(route.id), loaded.outdated.has(route.id)];
      const load = button(started ? 'Echte Strecke weiterladen' : outdated ? 'Echte Strecke neu laden' : 'Echte Strecke laden', () => void loadReal(route, ''));
      load.disabled = loading !== null;
      return [
        ...oldRow(route),
        outdated && h('p', { class: 'hint route-map' }, 'Die echte Strecke stammt aus einer anderen Fassung der App.'),
        load,
        started && loading === null && confirmButton('Geholtes verwerfen', 'Die schon geholten Karten löschen?', () => dropReal(route)),
      ];
    }
    return oldRow(route);
  }

  /** Verwirft das angefangene Neuladen, die fertige Strecke bleibt. */
  function dropStarted(route: Track): void {
    worlds.discard(route.id).then(
      () => {
        render();
        say('Die geholten Karten sind gelöscht.');
      },
      (error: unknown) => say(`Löschen gescheitert: ${errorText(error)}`, true),
    );
  }

  /** Gibt den Platz der echten Strecke frei, auch den eines abgebrochenen Versuchs. */
  function dropReal(route: Track): void {
    worlds.remove(route.id).then(
      () => {
        render();
        say(`Die echte Strecke zu „${route.name}“ ist gelöscht. Sie lässt sich wieder laden.`);
      },
      (error: unknown) => say(`Löschen gescheitert: ${errorText(error)}`, true),
    );
  }

  function oldRow(route: Track): (HTMLElement | false)[] {
    const { origin, surroundings } = route.data;
    const complete = surroundings !== undefined && isComplete(surroundings);
    const note = complete
      ? `Echte Umgebung, ${MAP_CREDIT}`
      : surroundings
        ? `Umgebung nur zum Teil geladen, ${MAP_CREDIT}`
        : origin
          ? 'Erfundene Landschaft'
          : 'Erfundene Landschaft. Für die echte Umgebung dieselbe Datei noch einmal importieren.';
    const load = loading?.id === route.id
      ? button('Abbrechen', () => loading?.controller.abort())
      : button(complete ? 'Häuser und Abzweige laden' : surroundings ? 'Rest der Umgebung laden' : 'Echte Umgebung laden', () => void loadSurroundings(route, ''));
    if (loading && loading.id !== route.id) load.disabled = true;
    return [h('p', { class: 'hint route-map' }, note), origin !== undefined && !(surroundings && isCurrent(surroundings)) && load];
  }

  /** Lädt die Tour 1:1. Scheitert es, bleibt die bisherige Umgebung; fehlt auch die, wird sie nachgeholt. */
  async function loadReal(route: Track, before: string): Promise<void> {
    if (loading) return;
    const own = (loading = { id: route.id, controller: new AbortController(), real: true });
    bar.value = 0;
    const report = (text: string, bad = false): void => say([before, text].filter(Boolean).join(' '), bad);
    const stages: Readonly<Record<BuildProgress['stage'], string>> = { karte: 'Karte wird geholt', hoehen: 'Höhen werden geholt', welt: 'Gelände und Häuser werden gerechnet' };
    let fallback = false;
    keepAwake.enable();
    try {
      render();
      const { houses, bytes, blank = 0 } = await worlds.build(route.data, own.controller.signal, ({ stage, share, waiting }) => {
        bar.value = share;
        report(`Echte Strecke: ${stages[stage]}, ${Math.floor(share * 100)} %. ${waiting ? 'Der Kartendienst ist ausgelastet, gleich kommt der nächste Versuch.' : 'Bitte so lange auf dieser Seite bleiben.'}`);
      });
      void requestPersistence().then(({ state }) => recorder.note('Speichern', `Dauerhaftes Speichern: ${state}`));
      const empty = Math.round((blank * route.length) / 1000);
      report(`Die echte Strecke ist geladen: ${houses} Häuser, ${formatNumber(bytes / 1e6, 1)} MB.${empty > 0 ? ` Auf ${empty} km kennt der Kartendienst keine Wege, dort bleibt das Land leer.` : ''}`);
    } catch (error) {
      const kind = error instanceof RealError ? error.kind : null;
      const kept = worlds.loaded.worlds.has(route.id);
      if (kind === 'aborted') report(kept ? 'Abgebrochen. Die echte Strecke bleibt, wie sie war, und lässt sich später weiterladen.' : 'Abgebrochen. Die Strecke ist mit der bisherigen Umgebung fahrbar, die echte lässt sich später weiterladen.');
      else {
        const later = kind === 'long' || kind === 'blank' ? '' : worlds.loaded.started.has(route.id) ? ' Die geholten Karten sind gespeichert: „Echte Strecke weiterladen“ macht dort weiter.' : ' Später lässt sich die echte Strecke noch einmal laden.';
        before = [before, `${error instanceof Error ? error.message : String(error)} ${kept ? 'Die schon geladene echte Strecke bleibt, wie sie war.' : 'Es bleibt bei der bisherigen Umgebung.'}${later}`].filter(Boolean).join(' ');
        say(before, true);
        // Ist der Kartendienst selbst nicht zu erreichen, hätte auch die bisherige Umgebung keine Aussicht.
        const known = surroundingsOf(route);
        fallback = !kept && !(known && isCurrent(known)) && !['offline', 'busy', 'missing', 'place', 'blank'].includes(kind ?? '');
      }
    } finally {
      loading = null;
      keepAwake.disable();
      render();
    }
    if (fallback) await loadSurroundings(route, before);
  }

  /** before = was schon gemeldet ist und stehen bleiben soll. */
  async function loadSurroundings(route: Track, before: string): Promise<void> {
    if (loading) return;
    const own = (loading = { id: route.id, controller: new AbortController() });
    const known = surroundingsOf(route);
    const report = (text: string, bad = false): void => say([before, text].filter(Boolean).join(' '), bad);
    try {
      render();
      const { surroundings, complete, problem } = await overpass.load(route.data, own.controller.signal, (share, waiting) =>
        report(`Umgebung aus OpenStreetMap wird geladen, ${Math.round(share * 100)} %. ${waiting ? 'Der Kartendienst ist ausgelastet, gleich kommt der nächste Versuch.' : 'Bitte so lange auf dieser Seite bleiben.'}`),
      );
      const saved = surroundings && (await library.addSurroundings(route.id, surroundings));
      if (problem && problem.kind !== 'aborted') recorder.note('Umgebung', `${route.name}: ${problem.message}`);
      const lost = saved?.problem ? ` Speichern gescheitert, das gilt nur bis zum Neuladen: ${saved.problem}` : '';
      if (complete) report(`Die Umgebung ist geladen.${lost}`, lost !== '');
      else {
        const rest = known && isComplete(known) ? 'Die bisherige Umgebung bleibt, wo die neue fehlt.' : saved ? 'Ein Teil der Umgebung ist geladen, der Rest bleibt erfunden.' : 'Die Landschaft bleibt vorerst erfunden.';
        report(`${problem?.kind === 'aborted' ? 'Abgebrochen.' : (problem?.message ?? '')} ${rest} Die Strecke ist fahrbar, die Umgebung lässt sich später nachladen.${lost}`, problem?.kind !== 'aborted');
      }
    } catch (error) {
      recorder.note('Umgebung', `${route.name}: ${errorText(error)}`);
      report(`Die Umgebung ließ sich nicht laden: ${errorText(error)} Die Strecke ist mit erfundener Landschaft fahrbar.`, true);
    } finally {
      loading = null;
      render();
    }
  }

  function render(): void {
    list.replaceChildren(...library.routes.map(row));
  }

  async function read(file: File): Promise<void> {
    if (file.size > MAX_BYTES) throw new Error(`Die Datei ist zu groß, höchstens ${MAX_BYTES / 1e6} MB.`);
    say(`„${file.name}“ wird gelesen.`);
    // Lange Touren rechnen kurz: vorher den Text wirklich anzeigen.
    const bytes = new Uint8Array(await file.arrayBuffer());
    await new Promise((resolve) => setTimeout(resolve, 30));
    const { route, notes } = await library.importFile(bytes, file.name, Date.now());
    choose(route);
    render();
    const text = [`„${route.name}“ ist gewählt: ${routeKind(route)}, ${routeFacts(route)}.`, ...notes].join(' ');
    say(text);
    list.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
    const known = surroundingsOf(route);
    if (route.data.origin) {
      if (!(await worlds.refresh()).worlds.has(route.id)) await loadReal(route, text);
      return;
    }
    if (route.data.origin && !(known && isCurrent(known))) await loadSurroundings(route, text);
  }

  // Ohne accept: iPadOS kennt GPX nicht überall und graute die Dateien sonst aus.
  const input = h('input', { type: 'file', 'aria-label': 'GPX-Datei' });
  input.hidden = true;
  input.addEventListener('change', () => {
    const file = input.files?.[0];
    if (file) {
      read(file).catch((error: unknown) => {
        const text = error instanceof Error ? error.message : String(error);
        recorder.note('GPX', `${file.name}: ${text}`);
        say(`„${file.name}“ lässt sich nicht importieren. ${text}`, true);
      });
    }
    input.value = '';
  });

  return {
    element: h(
      'div',
      { class: 'page home' },
      h(
        'header',
        { class: 'topbar' },
        h('h1', {}, 'Strecken'),
        h('div', { class: 'actions' }, button('GPX importieren', () => input.click()), input, button('Fertig', back, 'primary')),
      ),
      status,
      list,
      card(
        'GPX importieren',
        h('p', {}, 'Touren aus Komoot, Strava, Garmin oder dem Radcomputer als GPX in „Dateien“ sichern und hier auswählen. Höhen und Kurven werden geglättet, Steigungen auf 15 % begrenzt.'),
        h('p', { class: 'hint' }, `Beim Import lädt die App die Tour 1:1: Straßen, Gelände, Häuser, Wald und Wasser am echten Ort, bis ${LONGEST / 1000} km Länge. Das dauert bei langen Touren einige Minuten. Abgebrochenes lässt sich weiterladen. In der Fahrt ist kein Netz nötig. Ältere Importe: „Echte Strecke laden“.`),
        h('p', { class: 'hint' }, `${HEIGHT_CREDIT}.`),
        h('p', { class: 'hint' }, `Wald, Felder, Wasser, Häuser, Kirchen, Abzweige und Brücken kommen beim Import aus OpenStreetMap, dafür geht der Verlauf der Tour an einen öffentlichen Kartendienst (in der Vorgabe overpass-api.de), die ungefähre Gegend an AWS (Höhenkacheln). Wie Häuser, Bäume und Berge aussehen, ist erfunden. Kartendaten: ${MAP_CREDIT}, Lizenz ODbL, openstreetmap.org/copyright`),
      ),
    ),
    hide() {
      loading?.controller.abort();
    },
    show() {
      render();
      void Promise.all([library.load(), worlds.refresh()]).then(() => {
        render();
        if (library.problem) say(`Importierte Strecken sind nicht lesbar: ${library.problem}`, true);
      });
    },
  };
}

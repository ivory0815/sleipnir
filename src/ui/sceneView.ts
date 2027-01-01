import { WEBGL_AVAILABLE } from '../diagnostics/environment';
import type { Recorder } from '../diagnostics/recorder';
import { FJELL } from '../ride/routes';
import { errorText, formatNumber } from '../lib/format';
import { FrameStats } from '../lib/frameStats';
import { QUALITY_OPTIONS, type Quality } from '../scene/quality';
import type { ComicWorld } from '../scene/comic/welt';
import { button, card, facts, h, segmented, setText, type View } from './dom';

/** Der Test fährt die Fjellrunde ab dem Dorf, mit einem Fahrer dieser Größe, cm. */
const HEIGHT = 180;
/** Fahrtempo ohne Sensor, m/s. */
const IDLE_SPEED = 7;

export function createSceneView(recorder: Recorder, cadence: () => number | null): View {
  const stage = h('div', { class: 'stage' });
  const overlay = h('div', { class: 'stage-message' });
  const details = facts({
    fps: 'Bilder pro Sekunde (5 s)',
    worst: 'Langsamstes Bild (5 s)',
    fpsTotal: 'Mittel seit Start',
    worstTotal: 'Langsamstes seit Start',
    load: 'Dreiecke / Zeichenaufrufe',
    size: 'Auflösung',
    cadence: 'Trittfrequenz',
  });

  let quality: Quality = 'mittel';
  let scene: ComicWorld | null = null;
  let stats = new FrameStats();
  let frameRequest = 0;
  let lastFrame: number | null = null;
  let distance = 0;
  let visible = false;
  let running = false;
  /** Steigt bei jedem Start; verspätete Ladevorgänge verwerfen sich damit selbst. */
  let loadId = 0;

  const toggle = button('Starten', () => (running ? stop() : void start()), 'primary');
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => resize());
  observer?.observe(stage);

  function showMessage(text: string): void {
    setText(overlay, text);
    overlay.hidden = text === '';
  }

  function resize(): void {
    scene?.resize(stage.clientWidth, stage.clientHeight);
  }

  async function start(): Promise<void> {
    stop();
    running = true;
    setText(toggle, 'Stoppen');
    showMessage('Szene wird geladen');
    const id = ++loadId;
    try {
      const note = (text: string): void => recorder.note('3D', text);
      const { ComicWorld, openComic } = await import('../scene/comic/welt');
      const open = await openComic(FJELL, quality, 0, () => {}, note);
      if (id !== loadId) return open.world.close();
      const canvas = document.createElement('canvas');
      canvas.addEventListener('webglcontextlost', () => {
        if (scene?.renderer.domElement !== canvas) return;
        recorder.note('3D', 'WebGL-Kontext verloren');
        stop();
        showMessage('Der Browser hat die 3D-Grafik beendet (Kontext verloren). Bitte neu starten, eventuell mit niedrigerer Qualität.');
      });
      const built = new ComicWorld(canvas, FJELL, quality, HEIGHT, open, 0, false, note);
      stage.prepend(canvas);
      built.resize(stage.clientWidth, stage.clientHeight);
      await built.prepare((share) => { if (id === loadId) showMessage(`Boden wird gemalt, ${Math.round(share * 100)} %`); }, () => id === loadId);
      if (id !== loadId) {
        canvas.remove();
        built.dispose();
        return;
      }
      scene = built;
      distance = 0;
      stats = new FrameStats();
      resize();
      showMessage('');
      recorder.note('3D', `Gestartet, Qualität ${quality}`);
      resume();
    } catch (error) {
      if (id !== loadId) return;
      stop();
      recorder.note('3D', `Fehler: ${errorText(error)}`);
      showMessage(`Die 3D-Szene konnte nicht gestartet werden. ${errorText(error)}`);
    }
  }

  function stop(): void {
    loadId++;
    pause();
    const current = scene;
    scene = null;
    if (current) {
      saveResult(current);
      current.renderer.domElement.remove();
      current.dispose();
    }
    running = false;
    setText(toggle, 'Starten');
    showMessage('Gestoppt');
  }

  function saveResult(current: ComicWorld): void {
    const summary = stats.summary();
    if (!summary) return;
    const results = (recorder.results['grafik'] ??= {}) as Record<string, unknown>;
    results[quality] = {
      fpsMittel: Number(summary.fpsTotal.toFixed(1)),
      langsamstesBildMs: Number(summary.worstTotalMs.toFixed(1)),
      bilder: summary.frames,
      ...current.info(),
    };
  }

  function resume(): void {
    if (!scene || !visible || document.visibilityState !== 'visible' || frameRequest !== 0) return;
    frameRequest = requestAnimationFrame(loop);
  }

  function pause(): void {
    cancelAnimationFrame(frameRequest);
    frameRequest = 0;
    lastFrame = null;
    stats.pause();
  }

  function loop(now: number): void {
    if (!scene) return;
    frameRequest = requestAnimationFrame(loop);
    stats.frame(now);
    const seconds = lastFrame === null ? 0 : Math.min(0.1, (now - lastFrame) / 1000);
    lastFrame = now;
    const rpm = cadence();
    // Grobe Kopplung nur für den Test: 90 U/min entsprechen etwa 32 km/h.
    const speed = rpm === null ? IDLE_SPEED : rpm * 0.1;
    distance += speed * seconds;
    scene.update(seconds, { distance, speed, cadence: rpm ?? 80 });
    scene.render();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') resume();
    else pause();
  });

  if (WEBGL_AVAILABLE) {
    showMessage('Bereit');
  } else {
    toggle.disabled = true;
    showMessage('Dieser Browser stellt kein WebGL 2 bereit. Ohne WebGL ist keine 3D-Strecke möglich. Bitte iPadOS und Bluefy aktualisieren und in den Einstellungen prüfen, ob WebGL abgeschaltet ist.');
  }
  stage.append(overlay);

  return {
    element: h(
      'div',
      { class: 'grid scene' },
      stage,
      card(
        '3D-Test',
        h('p', { class: 'label' }, 'Grafikqualität'),
        segmented<Quality>(
          QUALITY_OPTIONS,
          quality,
          (value) => {
            const wasRunning = running;
            // Erst stoppen: das Ergebnis gehört noch zur alten Qualität.
            if (wasRunning) stop();
            quality = value;
            if (wasRunning) void start();
          },
        ),
        h('div', { class: 'actions' }, toggle),
        details.element,
        h('p', { class: 'hint' }, 'Je Qualität mindestens 30 s laufen lassen, möglichst bei verbundenem Sensor.'),
      ),
    ),
    show() {
      visible = true;
      resize();
      resume();
    },
    hide() {
      visible = false;
      pause();
    },
    leave() {
      // Nicht nur anhalten: Fahrt und Test sollen sich den WebGL-Speicher nicht teilen.
      if (running) stop();
    },
    tick() {
      if (!visible) return;
      const rpm = cadence();
      details.set('cadence', rpm === null ? 'keine Daten, festes Tempo' : `${Math.round(rpm)} U/min`);
      const summary = stats.summary();
      if (!scene || !summary) return;
      saveResult(scene);
      const { triangles, drawCalls, pixelRatio } = scene.info();
      details.set('fps', formatNumber(summary.fps, 1));
      details.set('worst', `${formatNumber(summary.worstMs, 1)} ms`);
      details.set('fpsTotal', formatNumber(summary.fpsTotal, 1));
      details.set('worstTotal', `${formatNumber(summary.worstTotalMs, 1)} ms`);
      details.set('load', `${triangles.toLocaleString('de-DE')} / ${drawCalls}`);
      const { width, height } = scene.renderer.domElement;
      details.set('size', `${width} × ${height} (${formatNumber(pixelRatio, 1)}×)`);
    },
  };
}

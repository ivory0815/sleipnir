import 'fake-indexeddb/auto';
import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { AdaptiveResolution } from '../src/lib/adaptiveResolution';
import { createTestFit } from '../src/lib/exporters';
import { formatDuration, toHex } from '../src/lib/format';
import { FramePacer } from '../src/lib/framePacer';
import { FrameStats } from '../src/lib/frameStats';
import { RingBuffer } from '../src/lib/ringBuffer';
import { readRecord, writeRecord } from '../src/lib/storageTest';
import { KeepAwake } from '../src/lib/keepAwake';
import { RuntimeClock, WakeLockController } from '../src/lib/wakeLock';

describe('RingBuffer', () => {
  it('begrenzt die Länge und zählt Verworfenes', () => {
    const buffer = new RingBuffer<number>(3);
    for (let value = 1; value <= 5; value++) buffer.push(value);
    expect(buffer.toArray()).toEqual([3, 4, 5]);
    expect(buffer.last(2)).toEqual([4, 5]);
    expect(buffer.dropped).toBe(2);
  });
});

describe('FrameStats', () => {
  it('liefert Mittel und schlechtesten Frame', () => {
    const stats = new FrameStats(1000);
    expect(stats.summary()).toBeNull();
    for (const now of [0, 10, 20, 70, 80]) stats.frame(now);
    expect(stats.summary()).toMatchObject({ fps: 50, worstMs: 50, worstTotalMs: 50, frames: 4 });
  });

  it('vergisst Ausreißer außerhalb des Fensters, merkt sich aber den Gesamtwert', () => {
    const stats = new FrameStats(100);
    stats.frame(0);
    stats.frame(80);
    for (let now = 90; now <= 300; now += 10) stats.frame(now);
    expect(stats.summary()).toMatchObject({ worstMs: 10, worstTotalMs: 80 });
  });

  it('zählt Pausen nicht als langsamen Frame', () => {
    const stats = new FrameStats();
    stats.frame(0);
    stats.frame(16);
    stats.pause();
    stats.frame(60_000);
    stats.frame(60_016);
    expect(stats.summary()).toMatchObject({ worstTotalMs: 16, frames: 2 });
  });
});

describe('Formate', () => {
  it('formatiert Dauer und Hex', () => {
    expect(formatDuration(65_900)).toBe('1:05');
    expect(formatDuration(3_700_000)).toBe('1:01:40');
    expect(toHex(new Uint8Array([2, 255, 16]))).toBe('02 FF 10');
  });
});

describe('Testdatei', () => {
  it('entspricht Größe und Prüfsumme aus der README', () => {
    const { content, name } = createTestFit();
    expect(name).toMatch(/^TESTDATEI.*\.fit$/);
    expect(content).toHaveLength(1024);
    expect(createHash('sha256').update(content).digest('hex')).toBe(
      '785b0751fc2c53dc14a4ce3d800e69ef9ce1009eb327ccf458afe09c242c26c9',
    );
  });
});

describe('IndexedDB-Test', () => {
  it('schreibt und liest den Eintrag', async () => {
    expect(await readRecord()).toBeNull();
    await writeRecord({ writtenAt: 1, pageLoadId: 'a' });
    await writeRecord({ writtenAt: 2, pageLoadId: 'b' });
    expect(await readRecord()).toEqual({ writtenAt: 2, pageLoadId: 'b' });
  });
});

class FakeSentinel extends EventTarget {
  released = false;
  async release(): Promise<void> {
    this.released = true;
    this.dispatchEvent(new Event('release'));
  }
}

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = 'visible';
  set(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    this.dispatchEvent(new Event('visibilitychange'));
  }
}

describe('WakeLockController', () => {
  function setup() {
    const sentinels: FakeSentinel[] = [];
    const request = vi.fn(async () => {
      const sentinel = new FakeSentinel();
      sentinels.push(sentinel);
      return sentinel;
    });
    const page = new FakeDocument();
    const controller = new WakeLockController(
      { wakeLock: { request }, document: page as unknown as Document },
      () => {},
    );
    return { controller, request, sentinels, page };
  }

  it('meldet fehlende Unterstützung und bleibt dabei', async () => {
    const controller = new WakeLockController({ document: new FakeDocument() as unknown as Document }, () => {});
    await controller.enable();
    await controller.disable();
    expect(controller.state).toBe('unsupported');
  });

  it('fordert nach der Rückkehr zur Seite neu an', async () => {
    const { controller, request, sentinels, page } = setup();
    await controller.enable();
    expect(controller.state).toBe('active');
    page.set('hidden');
    await sentinels[0]?.release();
    expect(controller.state).toBe('released');
    page.set('visible');
    await vi.waitFor(() => expect(controller.state).toBe('active'));
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('fordert nach dem Abschalten nicht mehr an', async () => {
    const { controller, request, sentinels, page } = setup();
    await controller.enable();
    await controller.disable();
    expect(sentinels[0]?.released).toBe(true);
    expect(controller.state).toBe('off');
    page.set('visible');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('zeigt eine Ablehnung an', async () => {
    const { controller, request } = setup();
    request.mockRejectedValueOnce(new DOMException('nein', 'NotAllowedError'));
    await controller.enable();
    expect(controller.state).toBe('error');
    expect(controller.detail).toContain('NotAllowedError');
  });
});

describe('KeepAwake', () => {
  it('nutzt Bluefys Funktion, auch nach der Rückkehr, und gibt sie wieder frei', () => {
    const page = new FakeDocument();
    const setScreenDimEnabled = vi.fn();
    const keepAwake = new KeepAwake({ document: page as unknown as Document, bluetooth: { setScreenDimEnabled } }, () => {});
    page.set('visible');
    expect(setScreenDimEnabled).not.toHaveBeenCalled();
    keepAwake.enable();
    page.set('visible');
    keepAwake.disable();
    page.set('visible');
    expect(setScreenDimEnabled.mock.calls).toEqual([[false], [false], [true]]);
  });

  it('übersteht fehlende und fehlschlagende Funktionen', () => {
    const document = new FakeDocument() as unknown as Document;
    const none = new KeepAwake({ document }, () => {});
    none.enable();
    expect(none.describe()).toContain('nicht verhindern');
    const notes: string[] = [];
    const broken = new KeepAwake(
      { document, bluetooth: { setScreenDimEnabled: () => { throw new Error('kaputt'); } } },
      (text) => notes.push(text),
    );
    broken.enable();
    expect(notes.join()).toContain('kaputt');
    expect(broken.describe()).toContain('nicht verhindern');
  });
});

describe('RuntimeClock', () => {
  it('erkennt Unterbrechungen', () => {
    const clock = new RuntimeClock();
    clock.start(0);
    clock.tick(250);
    clock.tick(30_250);
    clock.tick(30_500);
    expect(clock.longestGapMs).toBe(30_000);
  });
});

describe('FramePacer', () => {
  /** Abstände der gezeichneten Bilder bei einer Anzeige mit so vielen Takten je Sekunde. */
  function gaps(hertz: number, fps: number | null): number[] {
    const pacer = new FramePacer();
    const drawn: number[] = [];
    for (let frame = 0; frame < hertz * 2; frame++) if (pacer.due((frame * 1000) / hertz, fps)) drawn.push((frame * 1000) / hertz);
    return drawn.slice(1).map((now, index) => Math.round(now - drawn[index]!));
  }

  it('zeichnet an 60- und 120-Hz-Anzeigen alle 33 ms, ohne Ausreißer', () => {
    expect(new Set(gaps(60, 30))).toEqual(new Set([33]));
    expect(new Set(gaps(120, 30))).toEqual(new Set([33]));
  });

  it('lässt ohne Begrenzung jedes Bild durch', () => {
    expect(gaps(60, null)).toHaveLength(119);
  });
});

describe('AdaptiveResolution', () => {
  /** fpsAt liefert die Bildrate zur Pixeldichte. Ergebnis: alle Änderungen. */
  function simulate(fpsAt: (ratio: number) => number, seconds = 120): number[] {
    const control = new AdaptiveResolution(2);
    const changes: number[] = [];
    let ratio = 2;
    for (let now = 0; now < seconds * 1000; now += 1000 / fpsAt(ratio)) {
      const next = control.frame(now);
      if (next !== null) changes.push((ratio = next));
    }
    return changes;
  }

  it('lässt eine gute Bildrate in Ruhe', () => {
    expect(simulate(() => 60)).toEqual([]);
    expect(simulate(() => 52)).toEqual([]);
  });

  it('senkt schrittweise, bis es reicht', () => {
    const changes = simulate((ratio) => Math.min(60, 140 / ratio ** 2));
    expect(changes).toEqual([1.6]);
    expect(simulate((ratio) => Math.min(60, 90 / ratio ** 2)).at(-1)).toBeCloseTo(1.28, 1);
  });

  it('nimmt das Ziel der Stufe: 30 bis 40 Bilder sind auf Hoch in Ordnung', () => {
    const run = (fps: number, target: number): number[] => {
      const control = new AdaptiveResolution(2, target);
      const changes: number[] = [];
      for (let now = 0; now < 60_000; now += 1000 / fps) {
        const next = control.frame(now);
        if (next !== null) changes.push(next);
      }
      return changes;
    };
    expect(run(30, 27)).toEqual([]);
    expect(run(38, 27)).toEqual([]);
    expect(run(22, 27)[0]).toBe(1.6);
    expect(run(38, 45)[0]).toBe(1.6);
  });

  it('geht nie unter Pixeldichte 1', () => {
    expect(Math.min(...simulate((ratio) => 20 / ratio))).toBe(1);
  });

  it('stellt die volle Auflösung wieder her, wenn Absenken nichts bringt', () => {
    expect(simulate(() => 30)).toEqual([1.6, 2]);
  });

  it('wertet kurze Einbrüche und Unterbrechungen nicht', () => {
    const control = new AdaptiveResolution(2);
    let now = 0;
    for (let round = 0; round < 10; round++) {
      for (let frame = 0; frame < 600; frame++) expect(control.frame((now += 16.7))).toBeNull();
      for (let frame = 0; frame < 60; frame++) expect(control.frame((now += 40))).toBeNull();
      expect(control.frame((now += 60_000))).toBeNull();
    }
  });
});

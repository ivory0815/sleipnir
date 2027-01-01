// Prüft den fertigen Build in einem lokalen Chromium: Demo-Fahrt bei 1180x708, dazu alle
// übrigen Ansichten. Meldet Konsolenfehler, Überläufe und zu kleine Tasten.
// Aufruf: npm run build && CHROME=/pfad/zu/chrome npm run check:ui
// Bilder landen in .tmp-e2e/ (nicht im Repository).
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve as absolute } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { Decoder, Stream } from '@garmin/fitsdk';
import { preview } from 'vite';

const chrome = process.env.CHROME;
if (!chrome) {
  console.error('Bitte CHROME=/pfad/zu/chrome setzen.');
  process.exit(2);
}
const OUT = '.tmp-e2e';
/** Teile des Builds, die erst eine Fahrt lädt: 3D-Welt und ihr Hintergrund. */
const WORLD_FILES = /\/(welt|world\.worker)-[^/]*\.js/;
mkdirSync(OUT, { recursive: true });

const server = await preview({ preview: { port: 4179, strictPort: true, host: '127.0.0.1' }, logLevel: 'error' });
/** Die beiden Dienste der App. Sie werden nie wirklich erreicht, s. --host-resolver-rules. */
const SERVICES = /^https:\/\/(overpass-api\.de|s3\.amazonaws\.com)\//;
const profileDir = mkdtempSync(join(tmpdir(), 'sleipnir-ui-'));
const browser = spawn(
  chrome,
  [
    '--headless=new', '--no-sandbox', '--remote-debugging-port=0', `--user-data-dir=${profileDir}`,
    // Nichts außer dem eigenen Rechner ist erreichbar: Keine Prüfung darf je einen öffentlichen Kartendienst fragen.
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1180,708', 'about:blank',
  ],
  { stdio: ['ignore', 'ignore', 'pipe'] },
);

/**
 * Läuft in der Seite: eine FTMS-Rolle mit 80 U/min. Ohne Zielleistung misst sie 150 W, im ERG die
 * Vorgabe. window.fake steuert sie und sammelt alle Befehle an den Control Point.
 */
function installFakeTrainer() {
  const id = (short) => `0000${short}-0000-1000-8000-00805f9b34fb`;
  const fake = (window.fake = { failures: 0, choosers: 0, connects: 0, reachable: true, writes: [], target: 150 });
  const characteristic = (short, properties, bytes) => Object.assign(new EventTarget(), {
    uuid: id(short), properties: Object.fromEntries(properties.map((name) => [name, true])), value: null,
    startNotifications: async () => {}, readValue: async () => new DataView(Uint8Array.from(bytes ?? []).buffer),
  });
  const notify = (target, bytes) => {
    target.value = new DataView(Uint8Array.from(bytes).buffer);
    target.dispatchEvent(new Event('characteristicvaluechanged'));
  };
  const feature = characteristic('2acc', ['read'], [0x02, 0x40, 0, 0, 0x08, 0x20, 0, 0]);
  const range = characteristic('2ad8', ['read'], [25, 0, 0x20, 0x03, 5, 0]);
  const data = characteristic('2ad2', ['notify']);
  const point = characteristic('2ad9', ['write', 'indicate']);
  point.writeValueWithResponse = async (buffer) => {
    const bytes = [...new Uint8Array(buffer)];
    fake.writes.push(bytes);
    if (bytes[0] === 0x05) fake.target = bytes[1] + bytes[2] * 256;
    if (bytes[0] === 0x11) fake.target = 150;
    setTimeout(() => notify(point, [0x80, bytes[0], 1]), 20);
  };
  const characteristics = [feature, range, data, point];
  const service = { uuid: id('1826'), getCharacteristics: async () => characteristics, getCharacteristic: async (uuid) => characteristics.find((c) => c.uuid === uuid) };
  const device = Object.assign(new EventTarget(), { name: 'Nachbau-Rolle' });
  device.gatt = {
    connected: false,
    async connect() {
      fake.connects++;
      // Bluefy lehnt teils mit der nackten Meldung "2" ab.
      if (!fake.reachable || fake.failures-- > 0) throw '2';
      this.connected = true;
      return this;
    },
    disconnect() {
      if (!this.connected) return;
      this.connected = false;
      device.dispatchEvent(new Event('gattserverdisconnected'));
    },
    getPrimaryServices: async () => [service],
  };
  fake.drop = () => { fake.reachable = false; device.gatt.disconnect(); };
  setInterval(() => {
    if (!device.gatt.connected) return;
    // Flags: Tempo, Trittfrequenz, Leistung. 30 km/h, 80 U/min.
    notify(data, [0x44, 0, 0xb8, 0x0b, 160, 0, fake.target & 0xff, fake.target >> 8]);
  }, 750);
  Object.defineProperty(navigator, 'bluetooth', {
    configurable: true,
    value: { requestDevice: async () => (fake.choosers++, device), setScreenDimEnabled: (on) => { fake.dim = on; } },
  });
}

/** Läuft in der Seite: Teilen wie auf dem iPad. window.shared sammelt die Dateien als Base64. */
function installFakeShare() {
  window.shared = [];
  navigator.canShare = () => true;
  navigator.share = async ({ files }) => {
    const [file] = files;
    const entry = { name: file.name, type: file.type, tapped: navigator.userActivation.isActive };
    const bytes = new Uint8Array(await file.arrayBuffer());
    let text = '';
    for (const byte of bytes) text += String.fromCharCode(byte);
    window.shared.push({ ...entry, data: btoa(text) });
  };
}

/**
 * Läuft in der Seite: hört am Ausgang mit. Alles, was die App an die Lautsprecher schickt, geht
 * zusätzlich in einen Messknoten auf dem Audio-Thread. window.listen(s) liefert Abtastwerte und Pegel.
 */
function installAudioTap() {
  const tap = (window.audioTap = { context: null, sources: new Set(), node: null });
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (to, ...rest) {
    if (to instanceof AudioDestinationNode) {
      tap.context = to.context;
      tap.sources.add(this);
      if (tap.node?.context === to.context) connect.call(this, tap.node);
    }
    return connect.call(this, to, ...rest);
  };
  const code = `registerProcessor('tap', class extends AudioWorkletProcessor {
    constructor() { super(); this.left = 0; this.port.onmessage = ({ data }) => { this.left = data; }; }
    process([input]) {
      if (this.left > 0) {
        this.left--;
        this.port.postMessage([0, 1].map((side) => input[side]?.slice() ?? input[0]?.slice() ?? new Float32Array(128)));
        if (this.left === 0) this.port.postMessage(null);
      }
      return true;
    }
  });`;
  window.listen = async (seconds) => {
    const { context } = tap;
    if (tap.node?.context !== context) {
      await context.audioWorklet.addModule(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })));
      tap.node = new AudioWorkletNode(context, 'tap', { numberOfOutputs: 0 });
      for (const source of tap.sources) if (source.context === context) connect.call(source, tap.node);
    }
    const blocks = [];
    await new Promise((done) => {
      tap.node.port.onmessage = ({ data }) => (data ? blocks.push(data) : done());
      tap.node.port.postMessage(Math.ceil((seconds * context.sampleRate) / 128));
    });
    const left = new Float32Array(blocks.length * 128);
    blocks.forEach((block, index) => left.set(block[0], index * 128));
    let peak = 0;
    let power = 0;
    for (const block of blocks) for (const side of block) for (const value of side) {
      peak = Math.max(peak, Math.abs(value));
      power += value * value;
    }
    const steps = left.slice(1).map((value, index) => Math.abs(value - left[index]));
    const sorted = steps.slice().sort();
    return {
      peak, rms: Math.sqrt(power / (blocks.length * 256)), maxStep: sorted.at(-1), usualStep: sorted[Math.floor(sorted.length * 0.999)],
      rate: pulseRate(left, context.sampleRate),
    };
  };
  /** Anschläge je Sekunde aus der Hüllkurve: Lage der höchsten Spitze ihrer Autokorrelation. */
  function pulseRate(samples, sampleRate) {
    const hop = Math.round(sampleRate / 4000);
    const envelope = [];
    for (let at = hop; at + hop < samples.length; at += hop) {
      let sum = 0;
      for (let index = at; index < at + hop; index++) sum += Math.abs(samples[index] - samples[index - 1]);
      envelope.push(sum);
    }
    const mean = envelope.reduce((a, b) => a + b, 0) / envelope.length;
    const score = (lag) => {
      let sum = 0;
      for (let index = 0; index + lag < envelope.length; index++) sum += (envelope[index] - mean) * (envelope[index + lag] - mean);
      return sum / (envelope.length - lag);
    };
    const rate = sampleRate / hop;
    // Erst grob den Abstand, dann über viele Anschläge hinweg genau.
    let best = 0;
    let lag = 0;
    for (let candidate = Math.round(rate / 200); candidate < rate / 25; candidate++) {
      const value = score(candidate);
      if (value > best * 1.15) [best, lag] = [value, candidate];
    }
    // Oktavfehler ausschließen: Liegt auch beim halben Abstand eine deutliche Spitze, ist er der wahre.
    // Bei echter halber Rate läge dort die Lücke zwischen zwei Anschlägen, also ein Wert unter 0.
    const half = Math.max(score(Math.floor(lag / 2)), score(Math.ceil(lag / 2)));
    if (half > best * 0.4) lag /= 2;
    for (const many of [4, 16, 40]) {
      const center = Math.round(lag * many);
      const spread = Math.ceil(many === 4 ? 4 : lag / 3);
      let top = -Infinity;
      let found = center;
      for (let candidate = center - spread; candidate <= center + spread; candidate++) {
        const value = score(candidate);
        if (value > top) [top, found] = [value, candidate];
      }
      lag = found / many;
    }
    return lag > 0 ? rate / lag : 0;
  }
}

const problems = [];
const check = (ok, text) => {
  console.log(`${ok ? 'ok    ' : 'FEHLER'} ${text}`);
  if (!ok) problems.push(text);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  const endpoint = await new Promise((resolve, reject) => {
    let log = '';
    browser.stderr.on('data', (chunk) => {
      log += chunk;
      const match = /DevTools listening on ws:\/\/([^/]+)/.exec(log);
      if (match) resolve(match[1]);
    });
    browser.on('exit', () => reject(new Error(`Chromium beendet: ${log}`)));
  });
  let target = (await (await fetch(`http://${endpoint}/json/list`)).json()).find(({ type }) => type === 'page');
  let socket;
  let nextId = 0;
  const waiting = new Map();
  const consoleProblems = [];
  const requests = [];
  const onMessage = ({ data }) => {
    const { id, method, params, result, error } = JSON.parse(data);
    if (id) {
      if (!waiting.has(id)) return;
      const { resolve, reject } = waiting.get(id);
      waiting.delete(id);
      if (error) reject(new Error(error.message));
      else resolve(result);
    } else if (method === 'Runtime.exceptionThrown') {
      consoleProblems.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text);
    } else if (method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(params.type)) {
      consoleProblems.push(params.args.map((arg) => arg.value ?? arg.description).join(' '));
    } else if (method === 'Log.entryAdded' && ['error', 'warning'].includes(params.entry.level)) {
      consoleProblems.push(params.entry.text);
    } else if (method === 'Network.requestWillBeSent') requests.push(params.request.url);
  };
  // Jeder Aufruf hat eine eigene Frist: Ein Hänger endet sofort als Fehler mit Namen.
  const send = (method, params = {}, timeoutMs = 60_000) =>
    new Promise((resolve, reject) => {
      const id = ++nextId;
      const timer = setTimeout(() => {
        waiting.delete(id);
        reject(new Error(`${method} antwortet seit ${timeoutMs / 1000} s nicht: ${JSON.stringify(params).slice(0, 200)}`));
      }, timeoutMs);
      const settle = (finish) => (value) => {
        clearTimeout(timer);
        finish(value);
      };
      waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
      socket.send(JSON.stringify({ id, method, params }));
    });
  const run = async (expression) => {
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const tap = async (label) => {
    const found = await run(`(() => {
      const target = [...document.querySelectorAll('button')].find((b) => b.offsetParent && !b.disabled &&
        (b.textContent === ${JSON.stringify(label)} || b.getAttribute('aria-label') === ${JSON.stringify(label)}));
      target?.click();
      return Boolean(target);
    })()`);
    if (!found) throw new Error(`Taste "${label}" fehlt`);
    await sleep(150);
  };
  /** Tippt mit echter Nutzeraktivierung: Ohne sie erlaubt der Browser weder Ton noch Teilen. */
  const press = async (label) => {
    const box = await run(`(() => {
      const target = [...document.querySelectorAll('button')].find((b) => b.offsetParent && b.textContent === ${JSON.stringify(label)});
      target?.scrollIntoView({ block: 'center' });
      const { x, y, width, height } = target?.getBoundingClientRect() ?? {};
      return target ? { x: x + width / 2, y: y + height / 2 } : null;
    })()`);
    if (!box) throw new Error(`Taste "${label}" fehlt`);
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...box, button: 'left', clickCount: 1 });
    await sleep(150);
  };
  /** Wartet, bis der Ausdruck in der Seite wahr ist. */
  const until = async (expression, seconds = 20) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(200)) if (await run(expression)) return true;
    return false;
  };
  // Ohne body lädt die Seite noch.
  const has = (text) => `document.body?.textContent.includes(${JSON.stringify(text)})`;
  /** Teilt und liefert die Datei. */
  const share = async (label) => {
    const before = await run('window.shared.length');
    await press(label);
    if (!(await until(`window.shared.length > ${before}`, 10))) throw new Error(`"${label}" hat nichts geteilt`);
    const file = await run('window.shared.at(-1)');
    return { ...file, bytes: Buffer.from(file.data, 'base64') };
  };
  /** Liest eine FIT-Datei mit Garmins Decoder. */
  const readFit = ({ bytes }) => {
    const decoder = new Decoder(Stream.fromByteArray([...bytes]));
    const valid = decoder.isFIT() && decoder.checkIntegrity();
    const { messages, errors } = decoder.read();
    return { valid: valid && errors.length === 0, messages, session: messages.sessionMesgs?.[0] };
  };
  const shot = async (name) => {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(join(OUT, `${name}.png`), Buffer.from(data, 'base64'));
  };
  /** Seitwärts überlaufende Elemente, aus dem Bild ragende Tasten, Tasten unter 44 px. */
  const layout = async (name, mayScroll = false) => {
    const found = await run(`(() => {
      const out = [];
      const name = (e) => e.tagName.toLowerCase() + '.' + e.className + ' "' + (e.textContent ?? '').slice(0, 30) + '"';
      const root = document.documentElement;
      if (root.scrollWidth > innerWidth || root.scrollHeight > innerHeight) out.push('Seite größer als das Fenster');
      for (const e of document.querySelectorAll('#app *')) {
        if (!e.getClientRects().length || e.closest('svg')) continue;
        const box = e.getBoundingClientRect();
        if (box.right > innerWidth + 1 || box.left < -1) out.push('ragt seitlich hinaus: ' + name(e));
        if (!${mayScroll} && (box.bottom > innerHeight + 1 || box.top < -1)) out.push('ragt oben/unten hinaus: ' + name(e));
        if (e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 0 && getComputedStyle(e).display !== 'inline') out.push('Inhalt zu breit: ' + name(e));
        if (e.tagName === 'BUTTON' && (box.height < 44 || box.width < 44)) out.push('Taste zu klein: ' + name(e));
      }
      return out;
    })()`);
    check(found.length === 0, `${name}: Layout${found.length ? `\n         ${found.join('\n         ')}` : ''}`);
  };
  /** Angezeigte Messwerte der Fahrt, nach Beschriftung. */
  const metrics = () =>
    run(`Object.fromEntries([...document.querySelectorAll('.metric')].map((m) =>
      [m.querySelector('.metric-label').textContent, m.querySelector('output').textContent]))`);
  const number = (text) => Number(text.replace(',', '.').replace('−', '-'));

  /** Verbindet sich mit dem Tab in target und richtet ihn ein. */
  const attach = async () => {
    socket = new WebSocket(target.webSocketDebuggerUrl);
    socket.addEventListener('message', onMessage);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', () => reject(new Error('Keine Verbindung zum Tab')), { once: true });
    });
    for (const domain of ['Page', 'Runtime', 'Log', 'Network']) await send(`${domain}.enable`);
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installFakeShare})()` });
    await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installAudioTap})()` });
    await send('Emulation.setDeviceMetricsOverride', { width: 1180, height: 708, deviceScaleFactor: 2, mobile: false });
  };
  await attach();

  const decibel = (value) => (value > 0 ? (20 * Math.log10(value)).toFixed(1) : '-inf');
  /** Trainings: Auswahl, Editor, Fahrt in beiden Modi, Neuladen, Auswertung, FTP-Vorschlag, Backup. TRAINING=1 prüft nur diesen Teil. */
  const trainingCheck = async () => {
    const stored = () => run(`JSON.parse(localStorage.getItem('sleipnir-einstellungen') ?? '{}')`);
    const card = (id) => `document.querySelector('[data-workout="${id}"]')`;
    const text = (selector) => run(`document.querySelector('${selector}')?.innerText.replace(/\\s+/g, ' ') ?? ''`);
    const put = (database, stores, entries) => run(`new Promise((done, fail) => {
      const open = indexedDB.open('${database}');
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const change = open.result.transaction(${JSON.stringify(stores)}, 'readwrite');
        for (const [store, value] of ${JSON.stringify(entries)}) change.objectStore(store).put(value);
        change.oncomplete = () => { open.result.close(); done(); };
        change.onerror = () => fail(change.error);
      };
    })`);
    const free = (names) => run(`(() => {
      const boxes = ${JSON.stringify(names)}.map((name) => [name, document.querySelector(name).getBoundingClientRect()]).filter(([, box]) => box.width > 0);
      return boxes.flatMap(([a, p], i) => boxes.slice(i + 1).filter(([, q]) => !(p.right <= q.left || q.right <= p.left || p.bottom <= q.top || q.bottom <= p.top)).map(([b]) => a + ' ' + b));
    })()`);

    check(await run(has('Ohne Training')), 'Training: ohne Zutun freie Fahrt');
    await tap('Training wählen');
    await until(`${card('sweetspot')} !== null`, 10);
    await shot('trainings');
    await layout('Trainings', true);
    check((await run(`document.querySelectorAll('[data-workout]').length`)) === 8, 'Training: sieben Vorlagen und „Ohne Training“');
    await tap('FTP +5');
    check((await stored()).ftpWatts === 205 && (await run(`document.querySelector('output[aria-label="FTP"]').textContent`)) === '205 W', 'Training: FTP lässt sich dort einstellen');
    await tap('FTP −5');
    await tap('Strecke');
    check((await stored()).workoutMode === 'sim', 'Training: Rolle lässt sich auf Strecke stellen');
    await tap('ERG');
    check((await stored()).workoutMode === 'erg', 'Training: ERG ist wählbar');

    // Editor
    await tap('Neues Training');
    await shot('training-editor');
    await layout('Training, Editor', true);
    await run(`(() => { const i = document.querySelector('#workout-name'); i.value = 'Prüftraining'; i.dispatchEvent(new Event('input')); })()`);
    await tap('Dauer +1 min');
    await tap('Ziel +10');
    await tap('Trittfrequenz +5');
    check(/Aufwärmen 11:00 65 %, 130 W 85 U\/min/.test(await text('.editor-row')), `Training: große Tasten ändern den Block (${await text('.editor-row')})`);
    await tap('Watt');
    check(/130 W/.test(await text('.editor-row')) && !/%/.test(await text('.editor-row')), 'Training: Ziel in Watt statt Prozent');
    await tap('Wiederholung hinzufügen');
    await layout('Training, Editor mit Gruppe', true);
    await tap('Wiederholungen +1');
    check(await run(has('5 × wiederholen')), 'Training: Wiederholungen lassen sich ändern');
    await tap('Block in die Gruppe');
    await tap('Entfernen');
    await tap('Nach oben');
    await layout('Training, Editor mit Block in der Gruppe', true);
    await press('Speichern');
    check(await until(`[...document.querySelectorAll('[data-workout^="eigen-"]')].some((e) => e.textContent.includes('Prüftraining') && e.getAttribute('aria-pressed') === 'true')`, 10), 'Training: gespeichert und gewählt');
    await tap('Bearbeiten');
    await tap('Dauer +10 s');
    await tap('Abbrechen');
    check(await run(has('Änderungen verwerfen?')), 'Training: Abbrechen fragt bei Änderungen nach');
    await tap('Ja, verwerfen');
    await send('Page.reload');
    await until(`Boolean(document.querySelector('.home'))`);
    check(await until(`document.querySelector('.workout-choice').textContent.includes('Prüftraining')`, 10), 'Training: Auswahl und eigenes Training überstehen Neuladen');
    await layout('Startseite mit Training');
    await shot('start-training');

    // Fahrt im ERG
    const block = (kind, seconds, value) => ({ type: 'block', kind, seconds, target: { unit: 'ftp', value }, cadence: null });
    await put('sleipnir-trainings', ['trainings'], [['trainings', { id: 'eigen-kurz', name: 'Kurztest', createdAt: 5, items: [block('warmup', 20, 50), { type: 'group', repeat: 2, blocks: [block('work', 40, 100), block('rest', 30, 50)] }, block('cooldown', 20, 45)] }]]);
    await send('Page.reload');
    await until(`Boolean(document.querySelector('.home'))`);
    await tap('Training wählen');
    await until(`${card('eigen-kurz')} !== null`, 10);
    await run(`${card('eigen-kurz')}.click()`);
    await tap('Fertig');
    await press('Demo fahren');
    const cue = () => text('.training-next');
    check(await until(`/Start mit 100 W|Jetzt 100 W/.test(document.querySelector('.training-next')?.textContent)`, 20), 'Training: Beginn nennt die Wattzahl');
    check(await until(`/In \\d+ s: 200 W/.test(document.querySelector('.training-next').textContent)`, 60), `Training: Wechsel wird angesagt (${await cue()})`);
    await shot('fahrt-training-ansage');
    await layout('Training, Fahrt mit Ansage');
    // Auch der längste Text muss hineinpassen.
    await run(`(() => { const [strong, span] = document.querySelector('.training-next').children; strong.textContent = 'Weiter mit 1500 W'; span.textContent = 'Belastung 10/12, 12:00'; document.querySelector('.training-head strong').textContent = 'Belastung 10/12'; document.querySelector('.training-head span').textContent = 'Block 24/28, gesamt noch 1:01:40'; })()`);
    console.log('       Längste Texte:', JSON.stringify(await run(`[...document.querySelectorAll('.training-next > *, .training-head > *')].map((e) => [e.clientWidth, e.scrollWidth])`)));
    await layout('Training, längste Texte');
    const shown = ['.ride-values', '.training-panel', '.ride-trip', '.ride-map', '.ride-notice', '.ride-side', '.training-controls', '.ride-bottom'];
    let overlaps = await free(shown);
    check(overlaps.length === 0, `Training: Anzeigen überdecken sich nicht ${overlaps.join(', ')}`);
    check(await until(`/Jetzt 200 W/.test(document.querySelector('.training-next').textContent)`, 60), 'Training: beim Wechsel „Jetzt 200 W“');
    const cells = () => run(`[...document.querySelectorAll('.training-cell output')].map((e) => e.textContent)`);
    await until(`Math.abs(Number(document.querySelectorAll('.training-cell output')[1].textContent) - 200) <= 5`, 15);
    const now = await cells();
    check(now[0] === '200' && Math.abs(Number(now[1]) - 200) <= 5 && /^0:[23]\d$/.test(now[2]), `Training: Ziel, Ist und Restzeit ${now.join(', ')}`);
    await shot('fahrt-training');
    await layout('Training, Fahrt');
    // Der Trink-Hinweis hat seinen eigenen Platz.
    await run(`(() => { const e = document.querySelector('.ride-fuel'); e.dataset.probe = '1'; e.replaceChildren(...['Trinken etwa 125 ml, 1/6 Flasche', 'Elektrolyte z. B. Tablette ins Wasser', 'Snack 25 g Kohlenhydrate, falls über 1 h'].map((t) => Object.assign(document.createElement('p'), { textContent: t }))); e.hidden = false; e.style.setProperty('display', 'grid', 'important'); })()`);
    overlaps = await free([...shown, '.ride-fuel']);
    check(overlaps.length === 0, `Training: Platz für den Trink-Hinweis ist frei ${overlaps.join(', ')}`);
    await run(`(() => { const e = document.querySelector('.ride-fuel'); e.replaceChildren(); e.hidden = true; e.style.removeProperty('display'); })()`);
    await tap('Training schwerer');
    check((await cells())[0] === '210' && (await text('.training-intensity')) === '105 %', 'Training: Intensität +5 %');
    await tap('Pause');
    const held = await cells();
    await sleep(2500);
    check((await cells()).join() === held.join(), `Training: Pause hält den Block an (${held[2]})`);
        await layout('Training, Pause');
    await sleep(1000);
    await send('Page.reload');
    await until(has('Nicht beendete Demo-Fahrt gefunden'));
    await press('Fortsetzen');
    await until(`Boolean(document.querySelector('.training-panel'))`, 10);
    const again = await cells();
    const clock = (value) => value.split(':').reduce((sum, part) => sum * 60 + Number(part), 0);
    check(again[0] === '210' && Math.abs(clock(again[2]) - clock(held[2])) <= 2, `Training: nach dem Neuladen derselbe Block, ${again[2]} statt ${held[2]}`);
    await press('Weiter');
    await tap('Block überspringen');
    check((await cells())[0] === '105' && /Block 3\/6/.test(await text('.training-head')), 'Training: Block überspringen');

    // Umschalten auf Strecke: Die Zielvorgabe bleibt stehen, nur die Rolle folgt der Steigung
    await tap('Strecke');
    check(/^\d+ %$/.test(await text('.power-panel .setting-value')), `Training: Strecke zeigt die Steigungsstärke (${await cue()})`);
    check(await until(`/In \\d+ s: \\d+ W|Fahr \\d+ W|Weiter mit \\d+ W/.test(document.querySelector('.training-next').textContent)`, 90), `Training: Ansage ohne ERG (${await cue()})`);
    await shot('fahrt-training-strecke');
    await layout('Training, Fahrt mit Strecke');
    await tap('ERG');
    for (let index = 0; index < 5 && !(await run(has('Weiterrollen oder beenden'))); index++) await tap('Block überspringen');
    check(await run(`document.querySelector('.training-next').textContent.includes('Geschafft')`), 'Training: Ende wird gemeldet, die Fahrt läuft weiter');
    await layout('Training, geschafft');
    console.log('       Training:', JSON.stringify(await run(`['.training-panel', '.training-head', '.training-main', '.training-next', '.training-panel .workout-profile', '.training-controls', '.ride-notice'].map((name) => { const e = document.querySelector(name); const { left, top, right, bottom } = e.getBoundingClientRect(); return [name, ...[left, top, right, bottom].map(Math.round), e.scrollWidth - e.clientWidth]; })`)));
    await sleep(3000);
    await tap('Pause');
    await tap('Fahrt beenden');
    check(await until(has('Gespeichert auf diesem Gerät')), 'Training: Fahrt ist gespeichert');
    check((await run(has('Training: Kurztest'))) && /von 6/.test(await run(`document.body.textContent`)), 'Training: Zusammenfassung mit Zielerfüllung');
    await run(`document.querySelector('.workout-laps').scrollIntoView({ block: 'center' })`);
    await shot('zusammenfassung-training');
    await layout('Training, Zusammenfassung', true);
    const fit = readFit(await share('FIT teilen'));
    const laps = fit.messages.lapMesgs;
    check(fit.valid && laps.length >= 4 && laps[0].intensity === 'warmup' && laps[1].intensity === 'interval' && fit.session.numLaps === laps.length, `Training: FIT mit ${laps.length} Runden`);
    await tap('Zur Startseite');

    // Strecke von A nach B: Pendel, kein Ziel
    await tap('Strecke wählen');
    await run(`document.querySelector('[data-route="wolkenpass"]').click()`);
    await tap('Fertig');
    await tap('Training wählen');
    await until(`${card('schwelle')} !== null`, 10);
    await run(`${card('schwelle')}.click()`);
    await tap('Fertig');
    await layout('Startseite mit Training am Berg');
    await press('Demo fahren');
    check(await until(`Boolean(document.querySelector('.ride-stage canvas')) && document.querySelector('.ride-stage-message').hidden`, 60) && (await until(`document.querySelector('.lap-name')?.nextElementSibling.textContent === 'hin'`, 10)), 'Training: Strecke von A nach B wird zum Pendel, 3D-Ansicht läuft');
    await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02`, 60);
    await layout('Training auf Wolkenpass');
    await tap('Pause');
    await tap('Fahrt beenden');
    await until(has('Gespeichert auf diesem Gerät'));
    await tap('Zur Startseite');

    // FTP-Vorschlag: eine gespeicherte Testfahrt
    const samples = Array.from({ length: 1300 }, (_, index) => ({ t: 1785000000 + index, seconds: index + 1, watts: index < 60 ? 100 : 230, cadence: 85, speed: 9, distance: (index + 1) * 9, grade: 0, height: 5, heartRate: null }));
    const zero = Object.fromEntries(['ascent', 'maxWatts', 'averageSpeed', 'maxSpeed', 'averageCadence', 'maxCadence', 'averageHeartRate', 'maxHeartRate'].map((key) => [key, 0]));
    const lap = (kind, start, end, targetWatts, averageWatts) => ({ kind, round: null, planned: end - start, start, end, targetWatts, averageWatts, onTarget: end - start });
    await put('sleipnir', ['fahrten', 'messpunkte'], [
      ['fahrten', { id: 'ftp-test', state: 'done', demo: false, course: 'Fjellrunde', courseId: 'anderswo', startedAt: 1785000000000, endedAt: 1785001300000, events: [], summary: { ...zero, seconds: 1300, distance: 11700, workKj: 280, averageWatts: 220 }, snapshot: null, workout: { id: 'ftp-test', name: 'FTP-Test 20 Minuten', ftpWatts: 200, blocks: 3, laps: [lap('warmup', 0, 60, 100, 100), lap('test', 60, 1260, 200, 230), { ...lap('cooldown', 1260, 1300, 90, 90), planned: 480 }] } }],
      ...Array.from({ length: 22 }, (_, index) => ['messpunkte', { rideId: 'ftp-test', index, samples: samples.slice(index * 60, index * 60 + 60) }]),
    ]);
    await tap('Verlauf');
    await until(`[...document.querySelectorAll('.ride-row')].some((e) => e.textContent.includes('FTP-Test'))`, 10);
    await run(`[...document.querySelectorAll('.ride-row')].find((e) => e.textContent.includes('FTP-Test')).click()`);
    check(await until(has('Vorschlag 219 W'), 10), 'Training: FTP-Test ergibt einen Vorschlag, 95 % von 230 W');
    await layout('FTP-Test, Auswertung', true);
    await press('FTP auf 219 W setzen');
    check((await run(has('FTP von 200 auf 219 W ändern?'))) && ((await stored()).ftpWatts ?? 200) === 200, 'Training: FTP ändert sich nicht ohne Bestätigung');
    await layout('FTP-Test, Rückfrage', true);
    await shot('ftp-vorschlag');
    await press('Ja, übernehmen');
    check((await stored()).ftpWatts === 219, 'Training: FTP nach Bestätigung übernommen');
    await tap('Löschen');
    await tap('Ja, löschen');
    await until(`document.querySelectorAll('.ride-row').length > 0`, 10);

    // Backup hin und zurück
    await tap('Backup erstellen');
    check(await until(has('2 Trainings und Einstellungen'), 20), 'Training: Backup enthält eigene Trainings');
    const path = absolute(OUT, 'backup-trainings.json');
    writeFileSync(path, (await share('Backup teilen')).bytes);
    await tap('Startseite');
    await tap('Training wählen');
    for (let left = 2; left > 0; left--) {
      await until(`document.querySelectorAll('[data-workout^="eigen-"]').length === ${left}`, 10);
      await tap('Löschen');
      await layout('Trainings mit Rückfrage', true);
      await tap('Ja, löschen');
    }
    check(await until(`document.querySelectorAll('[data-workout^="eigen-"]').length === 0`, 10), 'Training: eigene Trainings lassen sich löschen');
    await tap('Fertig');
    await tap('Verlauf');
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[aria-label="Backup-Datei"]' });
    await send('DOM.setFileInputFiles', { nodeId, files: [path] });
    check(await until(has('2 Trainings, davon 2 neu'), 10), 'Training: Import erkennt fehlende Trainings');
    await tap('Importieren');
    check(await until(has('und 2 Trainings importiert'), 10), 'Training: Import bringt sie zurück');
    await tap('Startseite');

    // Wie zuvor hinterlassen
    await tap('Training wählen');
    while ((await run(`document.querySelectorAll('[data-workout^="eigen-"]').length`)) > 0) {
      await tap('Löschen');
      await tap('Ja, löschen');
      await sleep(200);
    }
    await run(`${card('')}.click()`);
    for (let ftp = 219; ftp > 200; ftp -= 5) await tap('FTP −5');
    await tap('ERG');
    await tap('Fertig');
    await tap('Strecke wählen');
    await run(`document.querySelector('[data-route="fjellrunde"]').click()`);
    await tap('Fertig');
  };

  /** Tempomacher, Windschatten, Segmente: Auswahl, Fahrt mit allem zugleich, Neuladen, Auswertung, Verlauf. TEMPO=1 prüft nur diesen Teil. */
  const tempoCheck = async () => {
    const stored = () => run(`JSON.parse(localStorage.getItem('sleipnir-einstellungen') ?? '{}')`);
    const inRides = (body) => run(`new Promise((done, fail) => {
      const open = indexedDB.open('sleipnir');
      open.onerror = () => fail(open.error);
      open.onsuccess = () => {
        const change = open.result.transaction(['fahrten', 'messpunkte'], 'readwrite');
        const [rides, chunks] = [change.objectStore('fahrten'), change.objectStore('messpunkte')];
        ${body}
        change.oncomplete = () => { open.result.close(); done(); };
        change.onerror = () => fail(change.error);
      };
    })`);
    /** Was sich im Bild überdeckt; Unsichtbares zählt nicht. */
    const overlaps = () => run(`(() => {
      const boxes = ['.ride-values', '.ride-trip', '.ride-map', '.ride-notice', '.ride-advice', '.ride-fuel', '.training-panel', '.training-controls', '.ride-sector', '.ride-pacers', '.ride-ghost', '.ride-fps', '.ride-music', '.ride-bottom']
        .flatMap((name) => { const e = document.querySelector(name); const box = e?.getBoundingClientRect(); return box?.width > 0 ? [[name, box]] : []; });
      return { seen: boxes.map(([name]) => name), over: boxes.flatMap(([a, p], i) => boxes.slice(i + 1).filter(([, q]) => !(p.right <= q.left || q.right <= p.left || p.bottom <= q.top || q.bottom <= p.top)).map(([b]) => a + ' ' + b)) };
    })()`);
    /** Längste Texte und alles, was zugleich zu sehen sein kann. */
    const crowd = () => run(`(() => {
      const show = (name, text) => { const e = document.querySelector(name); if (!e) return; e.hidden = false; e.style.setProperty('display', getComputedStyle(e).display === 'none' ? 'grid' : getComputedStyle(e).display, 'important'); if (text) e.replaceChildren(...text.map((t) => Object.assign(document.createElement('p'), { textContent: t }))); };
      if (!document.querySelector('.training-panel')) show('.ride-fuel', ['Trinken etwa 125 ml, 1/6 Flasche', 'Elektrolyte z. B. Tablette ins Wasser', 'Snack 25 g Kohlenhydrate, falls über 1 h']);
      show('.pacer-wind');
      show('.ride-sector');
      document.querySelector('.sector-name').textContent = 'Abschnitt 12';
      document.querySelector('.sector-main').textContent = '42:31,4';
      document.querySelector('.sector-note').textContent = 'Neue Bestzeit!\\n12:44 min schneller';
      for (const row of document.querySelectorAll('.pacer-row')) { row.children[2].textContent = '12 km'; row.children[3].textContent = '1:12:31'; }
    })()`);
    const free = async (name, ...wanted) => {
      const { seen, over } = await overlaps();
      check(over.length === 0 && wanted.every((entry) => seen.includes(entry)), `${name}: nichts verdeckt sich, zu sehen sind ${seen.length} Anzeigen ${over.join(', ')}${wanted.filter((entry) => !seen.includes(entry)).map((entry) => ` FEHLT ${entry}`)}`);
    };
    const drawn = `Boolean(document.querySelector('.ride-stage canvas')) && document.querySelector('.ride-stage-message').hidden`;
    const rows = () => run(`[...document.querySelectorAll('.pacer-row')].map((e) => ({ state: e.dataset.state, text: e.getAttribute('aria-label') }))`);

    // Auswahl
    check((await run(has('Ohne Tempomacher'))) && ((await stored()).pacers ?? 0) === 0, 'Tempo: ohne Zutun fährt niemand mit');
    await tap('Tempomacher');
    await layout('Tempomacher, ohne', true);
    await tap('3');
    await shot('tempomacher');
    await layout('Tempomacher, drei', true);
    check((await run(`[...document.querySelectorAll('.pacer-choice output')].map((e) => e.textContent).join()`)) === '130 W,160 W,190 W', 'Tempo: Vorschläge aus der FTP');
    await tap('Tempomacher Rot +25');
    await tap('Tempomacher Rot −5');
    check((await stored()).pacerWatts[0] === 150 && (await run(has('75 % FTP'))), 'Tempo: Watt lassen sich ändern');
    await run(`[...document.querySelectorAll('.check')].find((e) => e.textContent === 'Windschatten an').querySelector('input').click()`);
    check((await stored()).draft === false, 'Tempo: Windschatten ist abschaltbar');
    await run(`[...document.querySelectorAll('.check')].find((e) => e.textContent === 'Windschatten an').querySelector('input').click()`);
    await tap('Fertig');
    check(await run(has('150, 160 und 190 W, Windschatten an')), 'Tempo: Startseite nennt die Wahl');
    await shot('start-tempo');
    await layout('Startseite mit Tempomachern');

    // Segmente: eine schnelle Fahrt mit und eine langsamere ohne Windschatten; die aus der Prüfung des Geists wären schneller
    await inRides(`for (const id of ['echt', 'probe']) { rides.delete(id); chunks.delete(IDBKeyRange.bound([id, 0], [id, 1e9])); }
    for (const [id, speed, pacers] of [['seg-frei', 7, undefined], ['seg-schatten', 9, { watts: [200], draft: true, sheltered: 300 }], ['seg-demo', 15, { watts: [200], draft: true, sheltered: 9 }]]) {
      const samples = [];
      for (let distance = 0; distance < 5200; ) { distance = Math.min(5200, distance + speed); samples.push({ t: 1781000000 + samples.length, seconds: samples.length + 1, distance, speed, watts: 100, cadence: 80, grade: 0, height: 2, heartRate: null }); }
      const zero = Object.fromEntries(['ascent', 'workKj', 'averageWatts', 'maxWatts', 'averageSpeed', 'maxSpeed', 'averageCadence', 'maxCadence', 'averageHeartRate', 'maxHeartRate'].map((key) => [key, 0]));
      rides.put({ id, state: 'done', demo: id === 'seg-demo', course: 'Fjellrunde', courseId: 'fjellrunde', startedAt: 1781000000000, endedAt: 1781000000000 + samples.length * 1000, events: [], summary: { ...zero, seconds: samples.length, distance: 5200 }, snapshot: null, ...(pacers && { pacers }) });
      for (let index = 0; index * 60 < samples.length; index++) chunks.put({ rideId: id, index, samples: samples.slice(index * 60, index * 60 + 60) });
    }`);
    await tap('Segmente');
    check(await until(has('Aus allen gespeicherten Fahrten'), 15), 'Segmente: Bestzeiten sind gefunden');
    const listed = await run(`[...document.querySelectorAll('.sectors li')].map((e) => [...e.querySelectorAll('strong')].map((s) => s.textContent).join(' '))`);
    check(listed[0] === 'Anstieg 1 3:20,0 2:35,6' && listed.length === 2, `Segmente: Bestzeiten ohne und mit Windschatten getrennt, Demo zählt nicht (${listed.join(' | ')})`);
    await shot('segmente');
    await layout('Segmente', true);
    await tap('Fertig');

    // Fahrt: kurz vor dem ersten Segment, Tempomacher rundherum, dazu der Geist
    await tap('Bestzeit');
    check(await until(has('Bestzeit mit Windschatten:'), 10), 'Tempo: Der Geist nimmt die Bestzeit mit Windschatten');
    await layout('Startseite mit Bestzeit und Tempomachern');
    await press('Demo fahren');
    check(await until(`document.querySelectorAll('.pacer-row').length === 3 && ${drawn}`, 90), 'Tempo: drei Tempomacher in der Anzeige, 3D-Ansicht läuft');
    await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02`, 60);
    await shot('fahrt-tempo-start');
    await layout('Fahrt mit Tempomachern');
    await tap('Pause');
    await sleep(1500);
    await send('Page.reload');
    await until(has('Nicht beendete Demo-Fahrt gefunden'));
    await inRides(`rides.getAll().onsuccess = ({ target }) => {
      const ride = target.result.find(({ state }) => state === 'active');
      Object.assign(ride.snapshot, { distance: 800, steps: 110 / 0.02 });
      ride.snapshot.pacers.riders.forEach((rider, index) => { rider.distance = 800 + [4, 14, -30][index]; });
      ride.snapshot.mode = 'erg';
      ride.snapshot.targetWatts = 150;
      rides.put(ride);
    }`);
    await run(`localStorage.setItem('sleipnir-einstellungen', JSON.stringify({ ...JSON.parse(localStorage.getItem('sleipnir-einstellungen')), pacers: 0, showFps: true }))`);
    await send('Page.reload');
    await until(has('Nicht beendete Demo-Fahrt gefunden'));
    await press('Fortsetzen');
    await until(`document.querySelectorAll('.pacer-row').length === 3`, 10);
    const resumed = await rows();
    check(resumed[0]?.text === 'Rot, 150 W: 4 m, 1 s vor dir' && resumed[1]?.text.startsWith('Gelb, 160 W: 14 m') && resumed[2]?.text.endsWith('hinter dir'), `Tempo: fortgesetzt mit denselben Tempomachern (${resumed.map(({ text }) => text).join(' | ')})`);
    await until(drawn, 90);
    await press('Weiter');
    check(await until(`document.querySelector('.ride-sector')?.dataset.phase === 'soon' && document.querySelector('.ride-sector').innerText.includes('Bestzeit 2:35,6')`, 60), 'Segmente: Ankündigung mit der Bestzeit dieser Klasse');
    check(await until(`!document.querySelector('.pacer-wind').hidden`, 60), `Tempo: Windschatten wird angezeigt (${await run(`document.querySelector('.pacer-wind').textContent`)})`);
    await until(`!document.querySelector('.ride-ghost').hidden && !document.querySelector('.ride-fps').hidden`, 60);
    await shot('fahrt-tempo');
    await layout('Fahrt mit Tempomachern, Geist und Segment');
    await free('Tempo', '.ride-sector', '.ride-pacers', '.ride-ghost', '.ride-fps');
    check(Math.abs(number((await metrics())['Leistung']) - 150) <= 2, 'Tempo: Der Windschatten ändert die Watt nicht');
    check(await until(`document.querySelector('.ride-sector').dataset.phase === 'run'`, 120), 'Segmente: Die Uhr läuft ab dem Beginn');
    await until(`/Rückstand|Vorsprung/.test(document.querySelector('.sector-note').textContent)`, 60);
    await shot('fahrt-segment');
    console.log('       Segment:', JSON.stringify(await run(`document.querySelector('.ride-sector').innerText`)));
    await tap('Pause');
    await sleep(1500);
    await crowd();
    await layout('Tempo, längste Texte');
    await free('Tempo, längste Texte', '.ride-sector', '.ride-pacers', '.ride-ghost', '.ride-fuel');
    // Kurz vor das Ende des Segments: Messpunkte bis dorthin nachtragen
    await send('Page.reload');
    await until(has('Nicht beendete Demo-Fahrt gefunden'));
    await inRides(`rides.getAll().onsuccess = ({ target }) => {
      const ride = target.result.find(({ state }) => state === 'active');
      const samples = Array.from({ length: 225 }, (_, index) => ({ t: 1700000000 + index, seconds: index + 1, distance: Math.min(2250, (index + 1) * 10), speed: 10, watts: 150, cadence: 80, grade: 0, height: 2, heartRate: null }));
      Object.assign(ride.snapshot, { distance: 2250, steps: 225 / 0.02 });
      Object.assign(ride, { startedAt: 1700000000000, endedAt: 1700000225000, events: [{ t: 1700000000000, type: 'start' }] });
      chunks.delete(IDBKeyRange.bound([ride.id, 0], [ride.id, 1e9])).onsuccess = () => { for (let index = 0; index * 60 < samples.length; index++) chunks.put({ rideId: ride.id, index, samples: samples.slice(index * 60, index * 60 + 60) }); };
      rides.put(ride);
    }`);
    await press('Fortsetzen');
    await sleep(500);
    await press('Weiter');
    check(await until(`document.querySelector('.ride-sector')?.dataset.phase === 'done'`, 120), 'Segmente: Ergebnis nach dem Ende, auch über das Neuladen hinweg');
    const result = await run(`document.querySelector('.ride-sector').innerText.replace(/\\s+/g, ' ')`);
    check(/^Anstieg 1 2:\d\d,\d .*(schneller|langsamer|genauso schnell) Demo zählt nicht$/.test(result), `Segmente: ${result}`);
    await shot('segment-ergebnis');
    await layout('Segment, Ergebnis');
    await tap('Pause');
    await tap('Fahrt beenden');
    await until(has('Gespeichert auf diesem Gerät'));
    check(await until(`document.querySelectorAll('.sectors li').length === 1`, 10) && (await run(has('Tempomacher mit 150, 160 und 190 W. Windschatten war an'))), 'Tempo: Zusammenfassung nennt Tempomacher, Windschatten und Segmente');
    await run(`document.querySelector('.sectors').scrollIntoView({ block: 'center' })`);
    await shot('zusammenfassung-segmente');
    await layout('Zusammenfassung mit Segmenten', true);
    await tap('Zur Startseite');
    await tap('Verlauf');
    check(await until(`[...document.querySelectorAll('.ride-row')].filter((e) => e.textContent.includes('mit Windschatten')).length === 3`, 10), 'Tempo: Der Verlauf nennt Windschatten');
    await layout('Verlauf mit Windschatten', true);
    await run(`[...document.querySelectorAll('.ride-row')].find((e) => e.textContent.includes('Windschatten')).click()`);
    await until(`document.querySelectorAll('.sectors li').length > 0`, 10);
    await layout('Auswertung mit Segmenten', true);
    await tap('Zum Verlauf');
    await tap('Startseite');

    // Im Training steht mehr im Bild
    await tap('Tempomacher');
    await tap('3');
    await tap('Fertig');
    await tap('Training wählen');
    await until(`document.querySelector('[data-workout="schwelle"]') !== null`, 10);
    await run(`document.querySelector('[data-workout="schwelle"]').click()`);
    await tap('Fertig');
    await press('Demo fahren');
    await until(`document.querySelectorAll('.pacer-row').length === 3 && !document.querySelector('.ride-ghost').hidden && ${drawn}`, 90);
    await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02 && !document.querySelector('.ride-fps').hidden`, 60);
    await tap('Pause');
    await crowd();
    await run(`(() => { document.querySelector('.ride-overlay').style.setProperty('display', 'none', 'important'); })()`);
    await shot('fahrt-tempo-training');
    await free('Tempo im Training', '.training-panel', '.training-controls', '.ride-sector', '.ride-pacers', '.ride-ghost', '.ride-fps');
    await run(`(() => { document.querySelector('.ride-overlay').style.removeProperty('display'); })()`);
    await tap('Fahrt beenden');
    await until(has('Gespeichert auf diesem Gerät'));
    await tap('Zur Startseite');

    // Wie zuvor hinterlassen
    await inRides(`for (const id of ['seg-frei', 'seg-schatten', 'seg-demo']) { rides.delete(id); chunks.delete(IDBKeyRange.bound([id, 0], [id, 1e9])); }`);
    await tap('Training wählen');
    await run(`document.querySelector('[data-workout=""]').click()`);
    await tap('Fertig');
    await run(`localStorage.setItem('sleipnir-einstellungen', JSON.stringify({ ...JSON.parse(localStorage.getItem('sleipnir-einstellungen')), pacers: 0, pacerWatts: [0, 0, 0], ghost: 'aus' }))`);
    await send('Page.reload');
    await until(`Boolean(document.querySelector('.home'))`);
  };

  await send('Page.navigate', { url: 'http://127.0.0.1:4179/' });
  await sleep(1500);
  if (process.env.TEMPO) {
    await tap('Einstellungen');
    await tap('Niedrig');
    await tap('Fertig');
    await tempoCheck();
    console.log('Konsole:', [...new Set(consoleProblems)].join(' | ') || 'leer');
    console.log(`Nur Tempomacher und Segmente geprüft, ${problems.length} Problem(e)`);
    browser.removeAllListeners('exit');
    browser.kill();
    process.exit(problems.length > 0 ? 1 : 0);
  }
  if (process.env.TRAINING) {
    await tap('Einstellungen');
    await tap('Niedrig');
    await tap('Fertig');
    await trainingCheck();
    console.log('Konsole:', [...new Set(consoleProblems)].join(' | ') || 'leer');
    console.log(`Nur Trainings geprüft, ${problems.length} Problem(e)`);
    browser.removeAllListeners('exit');
    browser.kill();
    process.exit(problems.length > 0 ? 1 : 0);
  }
  await shot('start');
  await layout('Startseite');
  check(!requests.some((url) => WORLD_FILES.test(url)), '3D wird auf der Startseite noch nicht geladen');

  await tap('Einstellungen');
  await shot('einstellungen');
  await layout('Einstellungen', true);
  const type = (key, value) =>
    run(`(() => { const i = document.querySelector('#setting-${key}'); i.value = '${value}'; i.dispatchEvent(new Event('change')); return i.value; })()`);
  await type('riderKg', '95,5');
  await type('crr', '7');
  check((await run(`document.querySelectorAll('.field-error:not([hidden])').length`)) === 1, 'Unsinniger Wert wird gemeldet');
  await layout('Einstellungen mit Fehlermeldung', true);
  await tap('Hoch');
  await type('gradeStrength', '70');
  await send('Page.reload');
  await sleep(1200);
  await tap('Einstellungen');
  check((await run(`document.querySelector('#setting-riderKg').value`)) === '95,5', 'Gewicht übersteht Neuladen');
  check((await run(`document.querySelector('#setting-crr').value`)) === '0,005', 'Unsinniger Wert wurde nicht gespeichert');
  check((await run(`document.querySelector('#setting-gradeStrength').value`)) === '70', 'Steigungsstärke übersteht Neuladen');
  await tap('Vorgaben wiederherstellen');
  check((await run(`document.querySelector('#setting-gradeStrength').value`)) === '50', 'Vorgabe der Steigungsstärke ist 50 %');
  await tap('Niedrig');
  const stored = () => run(`JSON.parse(localStorage.getItem('sleipnir-einstellungen'))`);
  const toggle = (label) => run(`[...document.querySelectorAll('.check')].find((e) => e.textContent === ${JSON.stringify(label)}).querySelector('input').click()`);
  check((await type('sweatMl', '900')) === '900' && (await stored()).sweatMl === 900, 'Eigene Schweißrate wird gespeichert');
  check((await type('sweatMl', '')) === '' && (await stored()).sweatMl === 0, 'Schweißrate darf leer bleiben');
  await run(`document.querySelector('details').open = true`);
  await run(`document.querySelector('details').scrollIntoView({ block: 'center' })`);
  await shot('einstellungen-trinken');
  await layout('Einstellungen mit Anleitung zum Wiegen', true);
  await toggle('Snack');
  await toggle('Erinnerungen an');
  const off = await stored();
  check(!off.fuelReminders && !off.snackReminders && off.drinkReminders, 'Erinnerungen lassen sich einzeln und zusammen abschalten');
  check(await run(`document.querySelector('#setting-sipMl').offsetParent === null`), 'Abgeschaltet verschwinden die Einzelheiten');
  await toggle('Erinnerungen an');
  await toggle('Snack');

  // --- Ton testen: gemessen wird, was am Ausgang ankommt ---
  check(await run('window.audioTap.context === null'), 'Vor dem ersten Tippen gibt es keinen AudioContext');
  await press('Ton testen');
  check(await until(has('Ton läuft.'), 30), 'Ton testen: alle Klänge geladen und dekodiert');
  await shot('ton-testen');
  await layout('Ton testen', true);
  const slide = (label, value) =>
    run(`(() => { const i = document.querySelector('input[aria-label="${label}"]'); i.value = '${value}'; i.dispatchEvent(new Event('input')); })()`);
  const listen = async (name, seconds) => {
    const heard = await run(`window.listen(${seconds})`);
    console.log(`       ${name}: Pegel ${decibel(heard.rms)} dBFS, Spitze ${decibel(heard.peak)} dBFS, größter Schritt ${heard.maxStep.toFixed(4)} (99,9 % unter ${heard.usualStep.toFixed(4)})`);
    return heard;
  };
  check((await listen('Nichts gewählt', 1)).peak === 0, 'Ohne Auswahl ist es still');
  for (const { label } of [{ label: 'Signale' }, { label: 'Fahrgeräusche' }, { label: 'Umgebung' }]) await slide(label, 100);
  await press('Trinken und Snack');
  const reminder = await listen('Trinken und Snack', 1.2);
  check(reminder.rms > 0.003 && reminder.peak < 0.6, 'Signalton der Erinnerungen ist zu hören');
  // Länger als die Schleife, damit die Naht dabei ist.
  for (const [label, seconds] of [['Fahrtwind', 13], ['Reifen', 9], ['Bach', 15], ['Waldvögel', 38]]) {
    await press(label);
    await sleep(2500);
    const heard = await listen(label, seconds);
    check(heard.rms > 0.003 && heard.maxStep < heard.usualStep * 4, `${label}: zu hören, kein Knacks über die Naht hinweg`);
    await press(label);
    await sleep(2500);
  }
  for (const [label, rates] of [['Freilauf', [[12, 36.4], [25, 75.8], [45, 136.4]]], ['Kette', [[60, 40], [80, 53.3], [100, 66.7]]]]) {
    await press(label);
    for (const [value, expected] of rates) {
      await slide(label === 'Kette' ? 'Trittfrequenz' : 'Tempo', value);
      await sleep(2500);
      const { rate } = await listen(`${label} bei ${value}`, 4);
      check(Math.abs(rate - expected) < expected * 0.01, `${label} bei ${value}: ${rate.toFixed(1)} Anschläge je Sekunde, erwartet ${expected}`);
    }
    await press(label);
    await sleep(1000);
  }
  for (const label of ['Fahrtwind', 'Reifen', 'Kette', 'Freilauf', 'Waldvögel', 'Bach']) await press(label);
  await slide('Tempo', 60);
  await slide('Trittfrequenz', 120);
  await sleep(2500);
  await press('Ganze Ansage');
  const loudest = await listen('Alles auf 100 % samt Ansage', 7);
  check(loudest.peak < 1, 'Selbst alles zusammen auf voller Lautstärke übersteuert nicht');
  await press('Fertig');
  await sleep(1200);
  check((await run('window.audioTap.context.state')) === 'suspended', 'Nach der Hörprobe schläft der Ton');
  await tap('Vorgaben wiederherstellen');
  await tap('Niedrig');
  await tap('Fertig');

  await press('Demo fahren');
  await sleep(12_000);
  const early = await metrics();
  console.log('       nach 12 s:', JSON.stringify(early));
  await shot('fahrt');
  await layout('Fahrt');
  check(await until(`Boolean(document.querySelector('.ride-stage canvas')) && document.querySelector('.ride-stage-message').hidden`, 60), '3D-Ansicht läuft');
  check(requests.some((url) => WORLD_FILES.test(url)), 'Erst die Fahrt lädt die 3D-Welt');
  check(number(early['Leistung']) > 0 && number(early['Trittfrequenz']) > 60 && number(early['Tempo']) > 5 && number(early['Puls']) > 80, 'Messwerte plausibel');
  check(await run(`!document.querySelector('.metric.main').textContent.includes('geschätzt')`), 'Gemessene Watt ohne "geschätzt"');
  console.log('       Leisten:', JSON.stringify(await run(`['.ride-values', '.ride-trip', '.ride-map', '.ride-notice', '.ride-bottom'].map((name) => { const { left, top, right, bottom } = document.querySelector(name).getBoundingClientRect(); return [left, top, right, bottom].map(Math.round); })`)));
  check(await run(`(() => {
    const boxes = ['.ride-values', '.ride-trip', '.ride-map', '.ride-notice', '.ride-bottom'].map((name) => document.querySelector(name).getBoundingClientRect());
    return boxes.every((a, i) => boxes.every((b, j) => i >= j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
  })()`), 'Anzeigen überdecken sich nicht');
  check(await run(`document.querySelector('.ride-fps').hidden`), 'Bildrate ist ohne Einstellung ausgeblendet');
  check(/^Z[1-7] /.test(await run(`document.querySelector('.zone-name').textContent`)), 'Leistungsbereich wird angezeigt');
  check(await run(`document.querySelector('.map-rider').getAttribute('transform')?.startsWith('translate') && document.querySelectorAll('.ahead-chart polygon[fill]').length === 40`), 'Karte und Steigung voraus sind gefüllt');
  check((await run(`(() => { const canvas = document.querySelector('.ride-stage canvas'); const { left, right } = document.querySelector('.ride-values').getBoundingClientRect(); return right < innerWidth * 0.3 && document.querySelector('.ride-map').getBoundingClientRect().left > innerWidth * 0.7 && Boolean(canvas) && left >= 0; })()`)), 'Bildmitte bleibt frei');
  const files = requests.filter((url) => /\.(glb|webp)$/.test(url));
  check(files.some((url) => url.endsWith('.glb')) && files.some((url) => url.endsWith('.webp')), `Modelle und Texturen werden lokal geladen (${files.length} Dateien)`);
  check((await run(`document.querySelector('.power-panel .setting-value').textContent`)) === '50 %', 'Fahrt folgt der Strecke mit 50 % Steigung');
  await tap('Steigungsstärke erhöhen');
  check((await run(`document.querySelector('.power-panel .setting-value').textContent`)) === '60 %' && (await stored()).gradeStrength === 60, '+ ändert die Steigungsstärke und merkt sie');
  await tap('Steigungsstärke verringern');

  await tap('ERG');
  await tap('25 Watt');
  await tap('5 Watt');
  await sleep(6000);
  const wanted = number(await run(`document.querySelector('.power-panel .setting-value').textContent.replace(' W', '')`));
  check(wanted === 140 && Math.abs(number((await metrics())['Leistung']) - wanted) <= 3, `ERG: 110 + 25 + 5 = ${wanted} W, die Rolle hält sie`);
  await shot('fahrt-erg');
  await layout('Fahrt im ERG');

  const riding = await listen('Demo-Fahrt', 3);
  check(riding.rms > 0.002 && riding.peak < 1, 'Fahrt: Ton ist zu hören und übersteuert nicht');
  await tap('Pause');
  const paused = await metrics();
  await sleep(2500);
  check((await listen('Pause', 1)).peak < 0.0005, 'Pause ist still');
  check(await run(`[...document.querySelectorAll('.ride-overlay .check')].some((e) => e.textContent.includes('Ton an'))`), 'Ton lässt sich in der Pause ausschalten');
  check(await run(`[...document.querySelectorAll('.ride-overlay .check')].some((e) => e.textContent.includes('Gleichmäßige 30'))`), 'Begrenzung auf 30 Bilder ist einstellbar');
  await shot('pause');
  await layout('Pause');
  await sleep(2500);
  const still = await metrics();
  check(paused['Zeit'] === still['Zeit'] && paused['Distanz'] === still['Distanz'], 'Pause hält Zeit und Distanz an');
  await run(`[...document.querySelectorAll('.ride-overlay .check')].find((e) => e.textContent.includes('Bildrate')).querySelector('input').click()`);
  await tap('Hoch');
  // Softwaregrafik braucht mehrere Sekunden je Bild, die Anzeige aber mindestens zwei Bilder.
  for (let wait = 0; wait < 120 && (await run(`document.querySelector('.ride-fps').hidden`)); wait++) await sleep(1000);
  check(await run(`!document.querySelector('.ride-fps').hidden && document.querySelector('.ride-fps').textContent.includes('FPS')`), 'Bildrate lässt sich einblenden');
  console.log('       Hoch:', (await run(`document.querySelector('.ride-fps').textContent`)).replace('\n', ', '));
  check(await run(`document.querySelectorAll('canvas').length === 1`), 'Grafikwechsel ersetzt die 3D-Ansicht');
  const frameMs = await run(`new Promise((done) => {
    let start, frames = 0;
    const count = (now) => { start ??= now; if (frames++ < 5) requestAnimationFrame(count); else done(Math.round((now - start) / 5)); };
    requestAnimationFrame(count);
  })`);
  console.log(`       Hoch: ${frameMs} ms je Bild (Softwaregrafik, sagt nichts über das iPad)`);
  await shot('pause-hoch');
  // Ohne Grafikchip dauert ein Bild in "Hoch" zu lange für eine Fahrt in Echtzeit.
  await tap('Niedrig');
  for (let wait = 0; wait < 60 && !(await run(`document.querySelector('.ride-stage-message').hidden`)); wait++) await sleep(1000);
  await tap('Weiter');
  let resumed = await metrics();
  for (let wait = 0; wait < 20 && !(number(resumed['Distanz']) > number(paused['Distanz'])); wait++) {
    await sleep(1000);
    resumed = await metrics();
  }
  check(number(resumed['Distanz']) > number(paused['Distanz']), 'Nach der Pause geht es weiter');

  await tap('Pause');
  await tap('Fahrt beenden');
  check(await until(has('Gespeichert auf diesem Gerät')), 'Zusammenfassung: Fahrt ist gespeichert');
  await shot('zusammenfassung');
  await layout('Zusammenfassung', true);
  check(!(await run(has('nicht gespeichert'))), 'Alter Hinweis "nicht gespeichert" ist weg');
  const first = await share('FIT teilen');
  const firstFit = readFit(first);
  check(/^sleipnir-demo-.*\.fit$/.test(first.name) && first.tapped, `FIT geteilt, direkt aus dem Tippen (${first.name}, ${first.bytes.length} Byte)`);
  check(firstFit.valid && firstFit.session.subSport === 'virtualActivity' && firstFit.session.sport === 'cycling', 'FIT ist laut Garmin-Decoder gültig, virtuelle Radfahrt');
  check(firstFit.messages.eventMesgs.length >= 4 && firstFit.messages.recordMesgs.length > 10, `FIT enthält Pausen und ${firstFit.messages.recordMesgs?.length} Messpunkte`);
  const tcx = await share('TCX teilen');
  check(await run(`(() => {
    const xml = new DOMParser().parseFromString(new TextDecoder().decode(Uint8Array.from(atob(window.shared.at(-1).data), (c) => c.charCodeAt(0))), 'application/xml');
    return !xml.querySelector('parsererror') && xml.querySelectorAll('Trackpoint').length === ${firstFit.messages.recordMesgs.length};
  })()`), `TCX ist wohlgeformt mit denselben Messpunkten (${tcx.name})`);
  check(await run(`[...document.querySelectorAll('button')].some((b) => b.textContent === 'FIT herunterladen')`), 'Herunterladen als Zusatz außerhalb von Bluefy');
  check(await run(`document.querySelectorAll('canvas').length === 0`), '3D-Ansicht ist entfernt');
  await tap('Zur Startseite');

  // --- Neuladen und Absturz mitten in der Fahrt ---
  await press('Demo fahren');
  await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02`, 60);
  const beforeReload = await metrics();
  await send('Page.reload');
  check(await until(has('Nicht beendete Demo-Fahrt gefunden')), 'Nach dem Neuladen wird die Fahrt angeboten');
  await shot('wiederherstellung');
  await layout('Startseite mit Wiederherstellung', true);
  await press('Fortsetzen');
  await sleep(500);
  const restored = await metrics();
  check(number(beforeReload['Distanz']) - number(restored['Distanz']) <= 0.03 && number(restored['Distanz']) > 0, `Fortgesetzt bei ${restored['Distanz']} km, vor dem Neuladen ${beforeReload['Distanz']} km`);
  check(await run(`!document.querySelector('.ride-overlay').hidden`), 'Fortgesetzte Fahrt beginnt in der Pause');
  await tap('Weiter');
  check(await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) > ${number(restored['Distanz'])}`, 60), 'Fortgesetzte Fahrt zählt weiter');
  // Seitenprozess hart beenden: kein pagehide, kein Aufräumen. Der Befehl selbst antwortet nie.
  void send('Page.crash', {}, 5000).catch(() => {});
  await sleep(1500);
  const crashedTab = target.id;
  target = await (await fetch(`http://${endpoint}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(20_000) })).json();
  await attach();
  await fetch(`http://${endpoint}/json/close/${crashedTab}`, { signal: AbortSignal.timeout(20_000) });
  await send('Page.navigate', { url: 'http://127.0.0.1:4179/' });
  check(await until(has('Nicht beendete Demo-Fahrt gefunden')), 'Nach dem Absturz wird die Fahrt angeboten');
  await tap('Verwerfen');
  check(await run(has('Fahrt endgültig löschen?')), 'Verwerfen fragt nach');
  await tap('Behalten');
  await tap('Speichern');
  check(await until(has('FIT ist die erste Wahl')), 'Offene Fahrt lässt sich speichern');
  const crashed = readFit(await share('FIT teilen'));
  check(crashed.valid && crashed.session.totalDistance >= number(restored['Distanz']) * 1000 - 5 && crashed.messages.eventMesgs.length >= 4, 'FIT der abgestürzten Fahrt ist gültig, mit der Unterbrechung als Pause');

  // --- Verlauf, Backup, Löschen ---
  await tap('Zum Verlauf');
  const rows = `document.querySelectorAll('.ride-row').length`;
  check(await until(`${rows} === 2`), 'Verlauf zeigt beide Fahrten');
  await until(`!${has('Wird abgefragt')}`);
  await shot('verlauf');
  await layout('Verlauf', true);
  await tap('Backup erstellen');
  await until(has('Bereit: 2 Fahrten'));
  const backup = await share('Backup teilen');
  await layout('Verlauf mit Backup', true);
  check(JSON.parse(backup.bytes).rides.length === 2 && backup.tapped, `Backup geteilt (${backup.name}, ${backup.bytes.length} Byte)`);
  const backupPath = absolute(OUT, 'backup.json');
  writeFileSync(backupPath, backup.bytes);
  const openOldest = () => run(`[...document.querySelectorAll('.ride-row')].at(-1).click()`);
  await openOldest();
  await until(has('FIT ist die erste Wahl'));
  await tap('Puls');
  await shot('auswertung');
  await layout('Auswertung', true);
  check((await run(`document.querySelector('.chart-line').getAttribute('d').length`)) > 20, 'Pulskurve ist gezeichnet');
  const saved = readFit(await share('FIT teilen'));
  check(saved.session.totalDistance === firstFit.session.totalDistance && saved.messages.recordMesgs.length === firstFit.messages.recordMesgs.length, 'Export aus dem Verlauf gleicht dem aus der Zusammenfassung');
  await tap('Löschen');
  check(await run(has('Endgültig löschen?')), 'Löschen fragt nach');
  await layout('Auswertung mit Rückfrage', true);
  await tap('Ja, löschen');
  check(await until(`${rows} === 1`), 'Fahrt ist gelöscht');
  const { root } = await send('DOM.getDocument');
  const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
  await send('DOM.setFileInputFiles', { nodeId, files: [backupPath] });
  check(await until(has('2 Fahrten, davon 1 neu')), 'Import erkennt die vorhandene Fahrt');
  await layout('Verlauf mit Import', true);
  await tap('Importieren');
  check(await until(`${rows} === 2`), 'Import stellt die gelöschte Fahrt wieder her');
  await openOldest();
  await until(has('FIT ist die erste Wahl'));
  check((await share('FIT teilen')).bytes.equals(first.bytes), 'FIT nach Löschen und Import bytegleich');
  await tap('Zum Verlauf');
  await tap('Startseite');
  check(!(await run(has('Nicht beendete'))), 'Keine offene Fahrt mehr');

  await tap('Diagnose');
  await tap('Demo starten');
  await sleep(3500);
  await shot('diagnose');
  for (const tab of ['Display', '3D', 'Export', 'Umgebung', 'Sensoren']) {
    await tap(tab);
    await layout(`Diagnose, ${tab}`, true);
  }
  await tap('3D');
  await tap('Starten');
  check(await until(`document.querySelectorAll('canvas').length === 1`, 60), 'Diagnose: 3D-Test läuft');
  await sleep(3000);
  await shot('diagnose-3d');
  await tap('Startseite');
  await tap('Diagnose');
  check(await run(`document.querySelectorAll('canvas').length === 0`), 'Diagnose: 3D-Test beim Verlassen freigegeben');

  await send('Page.addScriptToEvaluateOnNewDocument', { source: `(${installFakeTrainer})()` });
  await send('Page.reload');
  await sleep(1500);
  check(await run(`[...document.querySelectorAll('button')].find((b) => b.textContent === 'Losfahren').disabled`), 'Ohne Rolle kein Losfahren');
  await run('fake.reachable = false');
  await tap('Verbinden');
  await sleep(300);
  check(await run(`document.body.textContent.includes('Sensor nicht erreichbar. Rolle einschalten')`), 'Meldung "2" wird verständlich angezeigt');
  await shot('sensor-fehler');
  await layout('Startseite mit Verbindungsfehler');
  await run('fake.reachable = true');
  await tap('Verbinden');
  await sleep(2500);
  const connects = await run('fake.connects');
  await shot('start-rolle');
  await layout('Startseite mit Rolle');
  check((await run('fake.writes.length')) === 0, 'Nur verbunden: Die App steuert noch nicht');
  await tap('Diagnose');
  await sleep(1500);
  check(await run(`document.querySelector('.mini').textContent.includes('Verbunden')`), 'Diagnose zeigt dieselbe Verbindung');
  check(await run(`document.body.textContent.includes('0x2AD9') && document.body.textContent.includes('Steigung: ja, Zielleistung: ja')`), 'Sensorseite nennt Dienste und Steuerbarkeit');
  await shot('sensorseite');
  await layout('Diagnose, Sensoren mit Rolle', true);
  const written = () => run('fake.writes.map((bytes) => bytes.join(","))');
  await tap('ERG 180 W');
  await sleep(800);
  check((await written()).join(';') === '0;7;5,180,0', `Sensorseite: Test fordert Kontrolle an und setzt 180 W (${(await written()).join(';')})`);
  await tap('Freigeben');
  await sleep(800);
  check((await written()).slice(-2).join(';') === '8,1;1', 'Sensorseite: Freigeben hält an und gibt die Kontrolle zurück');
  await run('fake.writes.length = 0');
  await tap('Startseite');
  await press('Losfahren');
  await sleep(6000);
  const real = await metrics();
  check((await run('fake.connects')) === connects, 'Ansichtswechsel trennt die Rolle nicht');
  check(real['Trittfrequenz'] === '80' && real['Leistung'] === '150' && real['Tempo'] !== '0,0', `Fahrt mit Rolle: ${real['Leistung']} W, ${real['Trittfrequenz']} U/min`);
  check(real['Puls'] === '–', 'Ohne Pulsgurt steht "–"');
  const first3 = (await written()).slice(0, 3);
  check(first3[0] === '0' && first3[1] === '7' && first3[2].startsWith('17,0,0,'), `Rolle: Kontrolle, Start, Simulationsparameter (${first3.join(';')})`);
  check(await run('fake.writes.filter((b) => b[0] === 0x11).every((b) => b.length === 7 && b[5] === 50 && b[6] === 21)'), 'Crr 0,005 und cw 0,21 in jedem Simulationsbefehl');
  check((await run('fake.writes.length')) <= 10, 'Befehle gedrosselt');
  await tap('ERG');
  await sleep(2500);
  check((await written()).at(-1) === '5,110,0' && (await metrics())['Leistung'] === '110', 'ERG: Zielleistung geht an die Rolle');
  await tap('25 Watt');
  await sleep(2500);
  check((await written()).at(-1) === '5,135,0', '+25 W geht an die Rolle');
  await shot('fahrt-rolle');
  await layout('Fahrt mit Rolle');
  check((await run('fake.dim')) === false, 'Bluefy-Abdunkeln während der Fahrt aus');
  await tap('Pause');
  await sleep(1500);
  check((await written()).at(-1) === '17,0,0,0,0,50,21', 'Pause stellt die Rolle flach');
  await press('Weiter');
  await sleep(2000);
  check((await written()).at(-1) === '5,135,0', 'Weiter: Zielleistung kommt zurück');
  await tap('Strecke');
  await sleep(1500);
  await run('fake.writes.length = 0; fake.drop()');
  await sleep(1500);
  check(await run(`!document.querySelector('.ride-notice').hidden && document.querySelector('.ride-overlay').hidden`), 'Abbruch: Hinweis, Fahrt läuft noch');
  await layout('Fahrt mit Abbruch');
  await sleep(5000);
  for (let wait = 0; wait < 15 && (await run(`document.querySelector('.ride-overlay').hidden`)); wait++) await sleep(1000);
  const lost = await metrics();
  check(await run(`!document.querySelector('.ride-overlay').hidden && document.querySelector('.ride-overlay h2').textContent === 'Rolle getrennt'`), 'Längerer Abbruch: Fahrt hält an');
  await shot('rolle-getrennt');
  await layout('Rolle getrennt');
  await run('fake.reachable = true');
  // Je nachdem, welche Wartezeit gerade läuft (8 oder 15 s), kommt der nächste Versuch früher oder später.
  const returned = Date.now();
  while (Date.now() - returned < 40_000 && !(await run(`document.querySelector('.ride-overlay').hidden`))) await sleep(500);
  console.log(`       Fahrt läuft nach ${((Date.now() - returned) / 1000).toFixed(1)} s weiter`);
  await sleep(3500);
  const back = await metrics();
  check(await run(`document.querySelector('.ride-overlay').hidden && fake.choosers === 2`), 'Rolle zurück: geht ohne Antippen weiter');
  const again = await written();
  check(again.includes('0') && again.indexOf('7') > again.indexOf('0') && again.at(-1).startsWith('17,'), `Nach dem Neuverbinden neue Kontrolle (${again.slice(-4).join(';')})`);
  check(number(back['Distanz']) >= number(lost['Distanz']) && back['Zeit'] > lost['Zeit'], 'Fahrt blieb erhalten');
  await tap('Pause');
  check(await run(has('Pulsgurt verbinden')), 'Pulsgurt lässt sich in der Pause verbinden');
  await shot('pause-rolle');
  await layout('Pause mit Rolle');
  await run('fake.writes.length = 0');
  await tap('Fahrt beenden');
  await until(has('Gespeichert auf diesem Gerät'));
  await sleep(1000);
  check((await written()).slice(-2).join(';') === '8,1;1', `Ende: anhalten und Kontrolle zurückgeben (${(await written()).join(';')})`);
  check(!(await run(`[...document.querySelectorAll('button')].some((b) => b.textContent.includes('herunterladen'))`)), 'In Bluefy kein Herunterladen');
  const sensorFit = readFit(await share('FIT teilen'));
  check(sensorFit.valid && sensorFit.session.avgHeartRate === undefined && Math.abs(sensorFit.session.avgCadence - 80) <= 2 && sensorFit.session.avgPower > 100, 'FIT der Rollenfahrt: 80 U/min, gemessene Watt, ohne Puls');
  check((await run('fake.dim')) === true, 'Bluefy-Abdunkeln nach der Fahrt wieder an');

  // --- Trinken, Elektrolyte, Snack: eine Demo-Fahrt auf kurz vor eine Stunde versetzen ---
  await tap('Zur Startseite');
  await press('Demo fahren');
  await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02`, 60);
  await send('Page.reload');
  await until(has('Nicht beendete Demo-Fahrt gefunden'));
  await run(`new Promise((done, fail) => {
    const open = indexedDB.open('sleipnir');
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const change = open.result.transaction('fahrten', 'readwrite');
      const store = change.objectStore('fahrten');
      store.getAll().onsuccess = ({ target }) => {
        const ride = target.result.find(({ state }) => state === 'active');
        Object.assign(ride.snapshot, { distance: 100, steps: 3598 / 0.02, work: 3598 * 110 });
        Object.assign(ride.snapshot.fuel, { totalMl: 500, pendingMl: 124, suggestedMl: 375, drinkAt: 2700, hintAt: 2700 });
        store.put(ride);
      };
      change.oncomplete = () => { open.result.close(); done(); };
      change.onerror = () => fail(change.error);
    };
  })`);
  await press('Fortsetzen');
  await sleep(500);
  check(await run(`document.querySelector('.ride-fuel').hidden`), 'In der Pause erscheint kein Hinweis');
  await press('Weiter');
  const fuelShown = `!document.querySelector('.ride-fuel').hidden`;
  check(await until(fuelShown, 90), 'Nach einer Stunde erscheint der Hinweis');
  const fuelText = await run(`document.querySelector('.ride-fuel').innerText.replace(/\\s+/g, ' ')`);
  console.log('       Hinweis:', fuelText);
  check(/Trinken etwa \d+ ml/.test(fuelText) && fuelText.includes('Elektrolyte') && fuelText.includes('25 g Kohlenhydrate'), 'Hinweis nennt Trinken, Elektrolyte und Snack zusammen');
  await layout('Fahrt mit Trink-Hinweis');
  check(await run(`(() => {
    const a = document.querySelector('.ride-fuel').getBoundingClientRect();
    return a.height > 0 && a.bottom < innerHeight * 0.3 && ['.ride-values', '.ride-trip', '.ride-map', '.ride-notice', '.ride-bottom'].every((name) => {
      const b = document.querySelector(name).getBoundingClientRect();
      return a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
    });
  })()`), 'Hinweis bleibt oben und verdeckt keine Anzeige');
  await shot('trinken');
  check(await until(`!(${fuelShown})`, 90), 'Hinweis verschwindet von selbst');
  await send('Page.reload');
  await until(has('Nicht beendete Demo-Fahrt gefunden'));
  await press('Fortsetzen');
  await sleep(500);
  await press('Weiter');
  check(!(await until(fuelShown, 12)), 'Nach dem Neuladen kommt derselbe Hinweis nicht noch einmal');
  await tap('Pause');
  await tap('Fahrt beenden');
  await until(has('Gespeichert auf diesem Gerät'));
  check(await run(`[...document.querySelectorAll('.summary div')].some((e) => e.textContent === 'Trinkmengeca. 0,5 l')`), 'Zusammenfassung nennt die grobe Trinkmenge');
  await shot('zusammenfassung-trinken');
  await layout('Zusammenfassung mit Trinkmenge', true);

  // --- Strecken: Auswahl, GPX-Import, Ziel, Wiederherstellung, Backup ---
  await tap('Zur Startseite');
  await tap('Strecke wählen');
  await shot('strecken');
  await layout('Strecken', true);
  const cards = `[...document.querySelectorAll('.route')]`;
  check((await run(`${cards}.length`)) === 4, 'Vier eingebaute Strecken zur Wahl');
  check(await run(`${cards}.every((e) => /\\d+,\\d km, \\d+ Höhenmeter/.test(e.textContent) && e.querySelector('.profile svg'))`), 'Jede zeigt Länge, Höhenmeter und Profil');
  const pickFile = async (label, path) => {
    const { root } = await send('DOM.getDocument');
    const { nodeId } = await send('DOM.querySelector', { nodeId: root.nodeId, selector: `input[aria-label="${label}"]` });
    await send('DOM.setFileInputFiles', { nodeId, files: [path] });
  };
  const gpxText = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Prüftour zum Pass</name><trkseg>${Array.from({ length: 201 }, (_, index) => index * 10)
    .map((at) => `<trkpt lat="${(47.5 + 0.0012 * Math.sin(at / 90) + at * 0.000004).toFixed(7)}" lon="${(11 + at * 0.0000125).toFixed(7)}"><ele>${(600 + at * 0.04).toFixed(1)}</ele></trkpt>`)
    .join('')}</trkseg></trk></gpx>`;
  const gpxPath = absolute(OUT, 'tour.gpx');
  const brokenPath = absolute(OUT, 'kaputt.gpx');
  writeFileSync(gpxPath, gpxText);
  writeFileSync(brokenPath, gpxText.slice(0, 4000));
  await pickFile('GPX-Datei', brokenPath);
  check(await until(has('Die Datei ist unvollständig'), 10), 'Defekte GPX-Datei wird verständlich gemeldet');
  await layout('Strecken mit Fehlermeldung', true);
  await pickFile('GPX-Datei', gpxPath);
  check(await until(has('„Prüftour zum Pass“ ist gewählt: Von A nach B'), 10), 'GPX-Datei ist importiert und gewählt');
  // Der Import fragt den Kartendienst direkt. Hier ist er gesperrt: Das muss verständlich enden.
  check(await until(has('OpenStreetMap ist nicht erreichbar'), 20), 'Ohne Kartendienst bleibt die Strecke mit erfundener Landschaft fahrbar');
  await shot('strecken-import');
  await layout('Strecken mit Import', true);
  await send('Page.reload');
  await until(`Boolean(document.querySelector('.home'))`);
  check(await until(has('Prüftour zum Pass'), 10), 'Import und Auswahl überstehen Neuladen');
  await layout('Startseite mit importierter Strecke');

  await press('Demo fahren');
  await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02`, 60);
  await shot('fahrt-gpx');
  await layout('Fahrt auf importierter Strecke');
  check(await run(`/^noch \\d,\\d km$/.test(document.querySelector('.lap-name').nextElementSibling.textContent)`), 'Statt der Runde steht dort der Rest bis zum Ziel');
  await send('Page.reload');
  check(await until(has('Nicht beendete Demo-Fahrt gefunden')), 'Fahrt auf importierter Strecke wird angeboten');
  // Kurz vor das Ziel versetzen
  await run(`new Promise((done, fail) => {
    const routes = indexedDB.open('sleipnir-strecken');
    routes.onerror = () => fail(routes.error);
    routes.onsuccess = () => {
      routes.result.transaction('strecken').objectStore('strecken').getAll().onsuccess = ({ target }) => {
        const [{ id, length }] = target.result;
        routes.result.close();
        const open = indexedDB.open('sleipnir');
        open.onerror = () => fail(open.error);
        open.onsuccess = () => {
          const change = open.result.transaction('fahrten', 'readwrite');
          const store = change.objectStore('fahrten');
          store.getAll().onsuccess = ({ target }) => {
            const ride = target.result.find(({ state }) => state === 'active');
            window.sameRoute = ride.courseId === id;
            ride.snapshot.distance = length - 40;
            store.put(ride);
          };
          change.oncomplete = () => { open.result.close(); done(); };
          change.onerror = () => fail(change.error);
        };
      };
    };
  })`);
  check(await run('window.sameRoute'), 'Die Fahrt kennt ihre Strecke');
  // Eine andere Auswahl darf beim Fortsetzen keine Rolle spielen.
  await tap('Strecke wählen');
  await run(`document.querySelector('[data-route="auenrunde"]').click()`);
  await tap('Fertig');
  check(await until(`document.querySelector('.home').textContent.includes('Auenrunde')`, 5), 'Startseite zeigt die gewählte Strecke');
  await until(has('Nicht beendete Demo-Fahrt gefunden'));
  await press('Fortsetzen');
  check(await until(`document.querySelector('.lap-name')?.textContent === 'Prüftour zum Pass'`, 10), 'Fortgesetzt wird auf der Strecke der Fahrt');
  await press('Weiter');
  check(await until(has('Ziel erreicht'), 120), 'Am Ziel hält die Fahrt an');
  await sleep(1500);
  await shot('ziel');
  await layout('Ziel');
  await tap('Fahrt beenden');
  check(await until(has('Gespeichert auf diesem Gerät')), 'Zielfahrt ist gespeichert');
  check(readFit(await share('FIT teilen')).valid, 'FIT der Zielfahrt ist gültig');
  await tap('Zur Startseite');

  for (const [id, name] of [['auenrunde', 'Auenrunde'], ['huegelland', 'Hügelland'], ['wolkenpass', 'Wolkenpass']]) {
    await tap('Strecke wählen');
    await run(`document.querySelector('[data-route="${id}"]').click()`);
    await tap('Fertig');
    await press('Demo fahren');
    const shown = await until(`Boolean(document.querySelector('.ride-stage canvas')) && document.querySelector('.ride-stage-message').hidden`, 60);
    check(shown && (await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02`, 60)), `${name}: 3D-Ansicht läuft, Distanz zählt`);
    await shot(`fahrt-${id}`);
    await layout(`Fahrt auf ${name}`);
    await tap('Pause');
    await tap('Fahrt beenden');
    await until(has('Gespeichert auf diesem Gerät'));
    await tap('Zur Startseite');
  }

  await tap('Verlauf');
  await until(`document.querySelectorAll('.ride-row').length > 0`);
  await layout('Verlauf mit Strecken', true);
  await tap('Backup erstellen');
  check(await until(has(', 1 Strecke und Einstellungen')), 'Backup enthält die importierte Strecke');
  const routesPath = absolute(OUT, 'backup-strecken.json');
  writeFileSync(routesPath, (await share('Backup teilen')).bytes);
  await tap('Startseite');
  await tap('Strecke wählen');
  await tap('Löschen');
  await layout('Strecken mit Rückfrage', true);
  await tap('Ja, löschen');
  check(await until(`${cards}.length === 4`, 10), 'Importierte Strecke ist gelöscht');
  await tap('Fertig');
  await tap('Verlauf');
  await pickFile('Backup-Datei', routesPath);
  check(await until(has('1 Strecke, davon 1 neu')), 'Backup-Import erkennt die fehlende Strecke');
  await tap('Importieren');
  check(await until(has('0 Fahrten und 1 Strecke importiert')), 'Backup-Import meldet die Strecke');
  await tap('Startseite');
  await tap('Strecke wählen');
  check(await until(`${cards}.length === 5`, 10), 'Backup-Import bringt die Strecke zurück');
  await run(`document.querySelector('[data-route="fjellrunde"]').click()`);
  await tap('Fertig');

  // --- Geist: Originaltour aus GPX mit Zeiten, Neuladen, Bestzeit ---
  const choice = (label) => run(`(() => { const b = [...document.querySelectorAll('.ghost-choice button')].find((e) => e.textContent === ${JSON.stringify(label)}); return b.disabled ? 'gesperrt' : b.getAttribute('aria-pressed'); })()`);
  const ghostHint = () => run(`document.querySelector('.ghost-hint').textContent`);
  check((await choice('Ohne')) === 'true' && (await choice('Originaltour')) === 'gesperrt', 'Geist ist ohne Zutun aus, Originaltour nur bei Strecken mit Zeiten wählbar');
  // 2 km mit 5 m/s und 10 min Pause in der Mitte
  const timedText = `<?xml version="1.0"?><gpx version="1.1"><trk><name>Tour mit Zeiten</name><trkseg>${Array.from({ length: 201 }, (_, index) => index)
    .map((index) => `<trkpt lat="${(47.5 + index * 0.00009).toFixed(7)}" lon="11.0"><ele>600</ele><time>${new Date(Date.UTC(2026, 7, 1, 9) + index * 2000 + (index > 100 ? 600_000 : 0)).toISOString()}</time></trkpt>`)
    .join('')}</trkseg></trk></gpx>`;
  const timedPath = absolute(OUT, 'tour-zeiten.gpx');
  writeFileSync(timedPath, timedText);
  await tap('Strecke wählen');
  await pickFile('GPX-Datei', timedPath);
  check(await until(has('Die Originaltour kann als Geist mitfahren, 6:4'), 10), 'GPX mit Zeiten: Import nennt die Zeit ohne Standpause');
  await layout('Strecken mit Zeiten', true);
  await tap('Fertig');
  await tap('Originaltour');
  check((await choice('Originaltour')) === 'true' && /6:4\d, ohne Standpausen/.test(await ghostHint()), `Originaltour gewählt: ${await ghostHint()}`);
  await shot('start-geist');
  await layout('Startseite mit Geist');
  await press('Demo fahren');
  const panel = () => run(`(() => { const e = document.querySelector('.ride-ghost'); return e && !e.hidden ? { state: e.dataset.state, text: [...e.children].map((c) => c.textContent), x: document.querySelector('.map-ghost').getAttribute('cy') } : null; })()`);
  check(await until(`document.querySelector('.ride-ghost')?.dataset.state === 'behind'`, 60), 'Der Geist fährt der startenden Demo davon');
  const shownGhost = await panel();
  console.log('       Geist:', JSON.stringify(shownGhost));
  check(shownGhost.text[0] === 'Originaltour' && /^\d+ s$/.test(shownGhost.text[1]) && /^\d+ m$/.test(shownGhost.text[2]) && shownGhost.text[3] === 'hinter dem Geist', 'Abstand in Sekunden und Metern, mit Richtung');
  check(await run(`document.querySelector('.map-ghost').getAttribute('visibility') === 'visible' && !document.querySelector('.profile-marker.ghost').hidden`), 'Geist steht in Karte und Höhenprofil');
  await until(`Boolean(document.querySelector('.ride-stage canvas')) && document.querySelector('.ride-stage-message').hidden`, 60);
  await sleep(3000);
  await shot('fahrt-geist');
  await layout('Fahrt mit Geist');
  check(await run(`(() => {
    const boxes = ['.ride-values', '.ride-trip', '.ride-map', '.ride-notice', '.ride-side', '.ride-bottom'].map((name) => document.querySelector(name).getBoundingClientRect());
    return boxes.every((a, i) => boxes.every((b, j) => i >= j || a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top));
  })()`), 'Anzeige des Geists verdeckt nichts');
  await until(`Number(document.querySelectorAll('.metric output')[5].textContent.replace(',', '.')) >= 0.02`, 60);
  await tap('Pause');
  await sleep(400);
  const held = await panel();
  await sleep(2500);
  check(JSON.stringify(await panel()) === JSON.stringify(held), `In der Pause steht auch der Geist: ${held.text.slice(1).join(' ')}`);
  await send('Page.reload');
  await until(has('Nicht beendete Demo-Fahrt gefunden'));
  check((await choice('Originaltour')) === 'true', 'Wahl des Geists übersteht Neuladen');
  await tap('Ohne');
  await press('Fortsetzen');
  await until(`document.querySelector('.ride-ghost') && !document.querySelector('.ride-ghost').hidden`, 10);
  const after = await panel();
  check(after?.text[0] === 'Originaltour' && Math.abs(parseInt(after.text[2]) - parseInt(held.text[2])) <= 12, `Fortgesetzt mit demselben Geist an derselben Stelle: ${after?.text.slice(1).join(' ')}`);
  await press('Weiter');
  check(await until(`document.querySelector('.map-ghost').getAttribute('cy') !== '${after.x}'`, 60), 'Der Geist fährt weiter');
  await tap('Pause');
  await tap('Fahrt beenden');
  await until(has('Gespeichert auf diesem Gerät'));
  await tap('Zur Startseite');

  // Bestzeit: eine schnelle echte und eine langsame Demo-Fahrt über zwei Runden, zweite Runde schneller
  await run(`new Promise((done, fail) => {
    const open = indexedDB.open('sleipnir');
    open.onerror = () => fail(open.error);
    open.onsuccess = () => {
      const change = open.result.transaction(['fahrten', 'messpunkte'], 'readwrite');
      for (const [id, demo, speeds] of [['echt', false, [8, 10]], ['probe', true, [2, 4]]]) {
        const samples = [];
        for (let distance = 0; distance < 10400; ) {
          distance = Math.min(10400, distance + speeds[distance < 5200 ? 0 : 1]);
          samples.push({ t: 1780000000 + samples.length, seconds: samples.length + 1, distance, speed: 5, watts: 100, cadence: 80, grade: 0, height: 2, heartRate: null });
        }
        const zero = Object.fromEntries(['ascent', 'workKj', 'averageWatts', 'maxWatts', 'averageSpeed', 'maxSpeed', 'averageCadence', 'maxCadence', 'averageHeartRate', 'maxHeartRate'].map((key) => [key, 0]));
        change.objectStore('fahrten').put({ id, state: 'done', demo, course: 'Fjellrunde', startedAt: 1780000000000, endedAt: 1780000000000 + samples.length * 1000, events: [], summary: { ...zero, seconds: samples.length, distance: 10400 }, snapshot: null });
        for (let index = 0; index * 60 < samples.length; index++) change.objectStore('messpunkte').put({ rideId: id, index, samples: samples.slice(index * 60, index * 60 + 60) });
      }
      change.oncomplete = () => { open.result.close(); done(); };
      change.onerror = () => fail(change.error);
    };
  })`);
  await tap('Strecke wählen');
  await run(`document.querySelector('[data-route="fjellrunde"]').click()`);
  await tap('Fertig');
  await tap('Bestzeit');
  check(await until(`/^Bestzeit: 8:40 je Runde, .* Demo: 21:40\\.$/.test(document.querySelector('.ghost-hint').textContent)`, 10), `Beste Runde, Demo getrennt: ${await ghostHint()}`);
  await layout('Startseite mit Bestzeit');
  await press('Demo fahren');
  check(await until(`document.querySelector('.ride-ghost')?.dataset.state === 'ahead'`, 120), 'Die Demo überholt ihre langsame Bestzeit');
  const best = await panel();
  check(best.text[0] === 'Bestzeit' && best.text[3] === 'vor dem Geist', `Bestzeit als Geist: ${best.text.slice(1).join(' ')}`);
  await shot('fahrt-bestzeit');
  await layout('Fahrt mit Bestzeit');
  await tap('Pause');
  await tap('Fahrt beenden');
  await until(has('Gespeichert auf diesem Gerät'));
  await tap('Zur Startseite');
  await tap('Ohne');

  // --- Tempomacher und Segmente ---
  await tempoCheck();

  // --- Trainings ---
  await trainingCheck();

  const foreign = requests.filter((url) => !/^(http:\/\/127\.0\.0\.1:4179\/|data:|blob:)/.test(url) && !SERVICES.test(url));
  check(foreign.length === 0, `Keine Anfragen an unerwartete Server ${foreign.join(' ')}`);
  const unique = [...new Set(consoleProblems)];
  // SwiftShader ist langsam; Chromium meldet dazu Lesezugriffe beim Bildschirmfoto.
  const relevant = unique.filter((text) => !/GPU stall due to ReadPixels|ERR_NAME_NOT_RESOLVED/.test(text));
  check(relevant.length === 0, `Keine Fehler oder Warnungen in der Konsole ${relevant.join(' | ')}`);

  // Zuletzt, weil die blockierten Dateien selbst Fehler in der Konsole erzeugen.
  await send('Network.setCacheDisabled', { cacheDisabled: true });
  await send('Network.setBlockedURLs', { urls: ['*.glb', '*.webp', '*.mp3', '*.wav'] });
  await send('Page.reload');
  await sleep(1500);
  await press('Demo fahren');
  for (let wait = 0; wait < 60 && !(await run(`Boolean(document.querySelector('.ride-stage canvas')) && document.querySelector('.ride-stage-message').hidden`)); wait++) await sleep(1000);
  await sleep(1000);
  check(await run(`Boolean(document.querySelector('.ride-stage canvas')) && document.querySelector('.ride-stage-message').hidden`), 'Ohne die Dateien des Fahrers läuft die 3D-Ansicht trotzdem');
  await shot('ohne-fahrer');
  await tap('Pause');
  await tap('Fahrt beenden');
  await tap('Zur Startseite');
  await tap('Diagnose');
  await tap('Umgebung');
  await sleep(500);
  check(await run(`document.body.textContent.includes('Fahrer nicht geladen') && document.body.textContent.includes('wind')`), 'Ladefehler von Grafik und Ton stehen im Protokoll');
} finally {
  browser.removeAllListeners('exit');
  const closed = new Promise((resolve) => browser.once('close', resolve));
  browser.kill();
  await closed;
  rmSync(profileDir, { recursive: true, force: true, maxRetries: 5 });
  await server.close();
}
if (problems.length > 0) {
  console.error(`${problems.length} Problem(e)`);
  process.exit(1);
}
console.log('UI-Prüfung bestanden.');

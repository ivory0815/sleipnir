"""Erzeugt assets/sounds/ aus heruntergeladenen CC0-Aufnahmen und misst das Ergebnis.

Nur von Hand noetig; braucht Python mit numpy und ffmpeg mit libmp3lame.
Aufruf: python3 scripts/build-sounds.py ORDNER   (ORDNER enthaelt die Dateien <Freesound-Nummer>.mp3)
        python3 scripts/build-sounds.py --check  (misst nur die fertigen Dateien)
        python3 scripts/build-sounds.py --signals  (berechnet nur die Signale neu, ohne Aufnahmen)

Schleifen: Das Ende wird in den Vorlauf des Anfangs ueberblendet. Die Datei enthaelt die Schleife mit
je 0,25 s Wiederholung davor und dahinter. So darf der Decoder beliebig viel Stille voranstellen:
Von jeder Stelle im Vorlauf aus ist die Schleife genau eine Laenge spaeter wieder am selben Punkt.
"""
import json
import re
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

SR = 44100
OUT = Path(__file__).resolve().parent.parent / 'assets' / 'sounds'
WRAP = 0.25
LOOP_FROM = 0.1
LOUDNESS = -23.0
rng = np.random.default_rng(7)


def ffmpeg(*args, data=None):
    return subprocess.run(['ffmpeg', '-hide_banner', *args], input=data, capture_output=True, check=True)


def load(path, channels=1):
    raw = ffmpeg('-v', 'error', '-i', str(path), '-ac', str(channels), '-ar', str(SR), '-f', 'f32le', '-').stdout
    return np.frombuffer(raw, np.float32).reshape(-1, channels).astype(float)


def loudness(x):
    data = x.astype(np.float32).tobytes()
    log = ffmpeg('-f', 'f32le', '-ar', str(SR), '-ac', str(x.shape[1]), '-i', '-', '-af', 'ebur128', '-f', 'null', '-', data=data).stderr
    return float(re.findall(r'I:\s+(-?[\d.]+) LUFS', log.decode())[-1])


def db(value):
    return 20 * np.log10(np.maximum(value, 1e-9))


def bandpass(x, low, high):
    """Weiche Flanken im Frequenzbereich, ohne Phasenverschiebung."""
    f = np.fft.rfftfreq(len(x), 1 / SR)
    gain = np.ones_like(f)
    if low:
        gain *= 1 / np.sqrt(1 + (low / np.maximum(f, 1e-3)) ** 8)
    if high:
        gain *= 1 / np.sqrt(1 + (f / high) ** 8)
    return np.fft.irfft(np.fft.rfft(x, axis=0) * gain[:, None], len(x), axis=0)


def level_out(x, seconds, amount):
    """Gleicht langsame Pegelschwankungen aus, damit die Schleife nicht atmet."""
    power = (x ** 2).mean(1)
    size = int(seconds * SR)
    kernel = np.hanning(size)
    padded = np.pad(power, size, mode='reflect')
    total = np.fft.irfft(np.fft.rfft(padded, 2 ** 22) * np.fft.rfft(kernel / kernel.sum(), 2 ** 22))
    smooth = np.sqrt(total[size + size // 2: size + size // 2 + len(x)])
    return x * ((np.median(smooth) / smooth) ** amount)[:, None]


def loop(x, length, fade):
    n, k = round(length * SR), round(fade * SR)
    assert len(x) >= n + k, 'Quelle zu kurz'
    y = x[k:n + k].copy()
    angle = np.linspace(0, np.pi / 2, k)[:, None]
    y[-k:] = y[-k:] * np.cos(angle) + x[:k] * np.sin(angle)
    return y


def cut(path, start, length, fade, channels=1):
    margin = 0.5
    first = max(0, start - margin)
    x = load(path, channels)
    return x[round(first * SR):round((start + length + fade + margin) * SR)], round((start - first) * SR)


def write_wav(path, x):
    with wave.open(str(path), 'wb') as file:
        file.setnchannels(x.shape[1])
        file.setsampwidth(2)
        file.setframerate(SR)
        file.writeframes((np.clip(x, -1, 1) * 32767).round().astype('<i2').tobytes())


def write_mp3(name, x, kbit):
    ffmpeg('-v', 'error', '-y', '-f', 'f32le', '-ar', str(SR), '-ac', str(x.shape[1]), '-i', '-',
           '-c:a', 'libmp3lame', '-b:a', f'{kbit}k', '-map_metadata', '-1', str(OUT / f'{name}.mp3'),
           data=x.astype(np.float32).tobytes())


def write_loop(name, y, kbit):
    y = y * 10 ** ((LOUDNESS - loudness(np.tile(y, (2, 1)))) / 20)
    k = round(WRAP * SR)
    for _ in range(3):
        write_mp3(name, np.concatenate([y[-k:], y, y[:k]]), kbit)
        # Nach dem Kodieren gemessen, weil MP3 Hoehen weglaesst.
        a = round(LOOP_FROM * SR)
        y = y * 10 ** ((LOUDNESS - loudness(load(OUT / f'{name}.mp3', y.shape[1])[a:a + len(y)])) / 20)


def onsets(x, low, high, threshold, gap):
    y = np.abs(bandpass(x, low, high))[:, 0]
    hop = 44
    e = y[:len(y) // hop * hop].reshape(-1, hop).max(1)
    found = []
    reach = max(3, int(gap * SR / hop * 0.6))
    for i in range(reach, len(e) - reach):
        near = e[max(0, i - 100):i + 100]
        if e[i] > np.median(near) * threshold and e[i] == e[i - reach:i + reach + 1].max():
            if not found or (i - found[-1]) * hop / SR > gap:
                found.append(i)
    # Beginn des Anschlags statt seiner Spitze, auf wenige Zehntel ms genau.
    return [i * hop + int(np.argmax(y[i * hop:(i + 1) * hop])) for i in found]


def grain_bank(name, x, times, slot, before, length, count, rate):
    """Einzelne Anschlaege in festen Abstaenden. WAV, weil MP3 die Lage um den Codec-Vorlauf verschiebt."""
    a, n, size = round(before * SR), round(length * SR), round(slot * SR)
    fade_in, fade_out = np.sin(np.linspace(0, np.pi / 2, a)) ** 2, np.cos(np.linspace(0, np.pi / 2, n - a)) ** 2
    grains = [x[t - a:t - a + n, 0] * np.concatenate([fade_in, fade_out]) for t in times if t > a and t + n < len(x)]
    power = np.array([np.sqrt((g ** 2).mean()) for g in grains])
    typical = np.argsort(np.abs(db(power) - np.median(db(power))))[:count]
    assert len(typical) == count, f'{name}: nur {len(typical)} Anschlaege'
    # Pegel angleichen, ein Drittel der natuerlichen Unterschiede bleibt.
    grains = [grains[i] * (np.median(power) / power[i]) ** 0.67 for i in sorted(typical)]
    test = np.zeros(SR * 8)
    for index in range(int(7 * rate)):
        start = round(index / rate * SR)
        test[start:start + n] += grains[rng.integers(count)]
    gain = 10 ** ((LOUDNESS - loudness(test[:, None])) / 20)
    bank = np.zeros((count * size, 1))
    for index, grain in enumerate(grains):
        bank[index * size:index * size + n, 0] = grain * gain
    peak = abs(bank).max()
    if peak > 0.7:
        bank *= 0.7 / peak
        print(f'   {name}: Spitze begrenzt die Lautheit, {db(0.7 / peak):.1f} dB leiser')
    write_wav(OUT / f'{name}.wav', bank)
    return {'slot': slot, 'before': before, 'length': length, 'count': count}


def mallet(frequency, seconds, partials, level=1.0):
    """Angeschlagener Klangstab: Teiltoene mit eigenem Abklingen, weicher Anschlag, Ende exakt bei 0."""
    t = np.arange(round(seconds * SR)) / SR
    y = np.zeros_like(t)
    for ratio, amount, decay in partials:
        for detune in (0.9993, 1.0007):
            y += amount / 2 * np.sin(2 * np.pi * frequency * ratio * detune * t) * np.exp(-t * 6.9 / decay)
    attack = round(0.004 * SR)
    y[:attack] *= np.sin(np.linspace(0, np.pi / 2, attack)) ** 2
    end = round(0.08 * SR)
    y[-end:] *= np.cos(np.linspace(0, np.pi / 2, end)) ** 2
    return y * level


def drop(low, high, seconds, level=1.0):
    """Wassertropfen: weicher Ton, dessen Hoehe schnell nach oben gleitet. Klingt anders als die Klangstaebe."""
    t = np.arange(round(seconds * SR)) / SR
    frequency = high - (high - low) * np.exp(-t / 0.035)
    phase = 2 * np.pi * np.cumsum(frequency) / SR
    y = (np.sin(phase) + 0.18 * np.sin(2 * phase)) * np.exp(-t * 6.9 / seconds)
    attack, end = round(0.008 * SR), round(0.04 * SR)
    y[:attack] *= np.sin(np.linspace(0, np.pi / 2, attack)) ** 2
    y[-end:] *= np.cos(np.linspace(0, np.pi / 2, end)) ** 2
    return y * level


def arrange(*notes):
    length = max(round(at * SR) + len(y) for at, y in notes)
    out = np.zeros(length + round(0.05 * SR))
    for at, y in notes:
        start = round(at * SR)
        out[start:start + len(y)] += y
    return out[:, None]


def signals():
    bar = [(1, 1, 0.9), (2, 0.3, 0.5), (3.93, 0.32, 0.22), (9.2, 0.05, 0.05)]
    wood = [(1, 1, 0.14), (2.57, 0.45, 0.07), (4.9, 0.12, 0.03)]
    e5, b5, e6 = 659.26, 987.77, 1318.51
    sounds = {
        'ansage-hoch': arrange((0, mallet(e5, 0.9, bar)), (0.15, mallet(b5, 1.0, bar))),
        'ansage-runter': arrange((0, mallet(b5, 0.9, bar)), (0.15, mallet(e5, 1.0, bar))),
        'countdown': arrange((0, mallet(e6, 0.25, wood))),
        'wechsel': arrange((0, mallet(e5, 1.2, bar, 0.8)), (0.03, mallet(b5, 1.2, bar, 0.8)), (0.06, mallet(e6, 1.2, bar, 0.7))),
        'erinnerung': arrange((0, drop(330, 620, 0.3)), (0.2, drop(420, 820, 0.3, 0.85)), (0.52, drop(330, 620, 0.35, 0.8))),
    }
    peaks = {'countdown': 0.42, 'erinnerung': 0.4}
    for name, x in sounds.items():
        write_mp3(name, x * peaks.get(name, 0.56) / abs(x).max(), 96)


def build(source):
    OUT.mkdir(parents=True, exist_ok=True)
    info = {}

    # Fahrtwind: Wind am Berg, darunter das tiefe Rauschen von Wind am Mikrofon
    x, at = cut(source / '135193.mp3', 33.0, 12, 1, 2)
    wind = level_out(bandpass(x, 70, 9000), 1.5, 0.8)[at:]
    y, _ = cut(source / '874704.mp3', 0.0, 12, 1)
    body = level_out(bandpass(y, 60, 450), 1.5, 0.8)
    n = 13 * SR
    wind, body = wind[:n], body[:n]
    body *= np.sqrt((wind ** 2).mean() / (body ** 2).mean()) * 0.6
    write_loop('wind', loop(wind + body, 12, 1), 128)
    info['wind'] = 12

    x, at = cut(source / '160160.mp3', 14.0, 8, 1)
    write_loop('reifen', loop(level_out(bandpass(x, 130, 9000), 1.5, 0.8)[at:], 8, 1), 96)
    info['reifen'] = 8

    x, at = cut(source / '567730.mp3', 92.0, 14, 1.5, 2)
    write_loop('bach', loop(level_out(bandpass(x, 150, 12000), 2, 0.6)[at:], 14, 1.5), 128)
    info['bach'] = 14

    # Zwei verschieden lange Abschnitte: Gemeinsam wiederholen sie sich erst nach fast 18 Minuten.
    # Grundrauschen der Aufnahme herausfiltern, sonst klingt es nach Regen.
    ffmpeg('-y', '-i', str(source / '634511.mp3'), '-af', 'highpass=f=2100,afftdn=nr=24:nf=-48:tn=1', '-b:a', '192k', str(source / '634511-clean.mp3'))
    for name, start, length in (('voegel-1', 15.0, 37), ('voegel-2', 224.0, 29)):
        x, at = cut(source / '634511-clean.mp3', start, length, 2)
        write_loop(name, loop(bandpass(x, 2100, 11000)[at:], length, 2), 80)
        info[name] = length

    x = bandpass(load(source / '459463.mp3'), 500, 14000)
    info['freilauf'] = grain_bank('freilauf', x, onsets(x, 2000, 14000, 4, 0.02), 0.05, 0.0015, 0.028, 24, 80)

    # Abschnitte, in denen getreten wird: ein Anschlag je Kettenglied, etwa 34 je Sekunde
    x = bandpass(load(source / '719482.mp3'), 250, 12000)
    links = [t for t in onsets(x, 1000, 12000, 1.6, 0.021) if 2 < t / SR < 7.5 or 14.5 < t / SR < 20.5]
    info['kette'] = grain_bank('kette', x, links, 0.06, 0.006, 0.04, 40, 50)

    signals()
    print(json.dumps(info))


def check():
    """Naht, Pegel und Lautheit der fertigen Dateien, so wie der Decoder sie liefert."""
    lengths = {'wind': 12, 'reifen': 8, 'bach': 14, 'voegel-1': 37, 'voegel-2': 29}
    bad = 0
    for path in sorted(OUT.iterdir()):
        name = path.stem
        channels = 2 if name in ('wind', 'bach') else 1
        x = load(path, channels)
        peak = db(abs(x).max())
        text = f'{path.name:18s} {path.stat().st_size / 1024:5.0f} KB {len(x) / SR:5.2f} s  Spitze {peak:5.1f} dBFS'
        ok = peak < -2
        if name in lengths:
            a, n = round(LOOP_FROM * SR), round(lengths[name] * SR)
            y = x[a:a + n]
            steps = abs(np.diff(y, axis=0))
            seam = abs(y[0] - y[-1]).max()
            around = np.concatenate([y[-2205:], y[:2205]])
            rms = np.sqrt((y ** 2).mean())
            jump = db(np.sqrt((around ** 2).mean()) / rms)
            # Sprung an der Naht im Vergleich zu den ueblichen Schritten von Abtastwert zu Abtastwert
            text += f'  {loudness(y):6.1f} LUFS  Naht {seam:.4f} (99 % der Schritte unter {np.percentile(steps, 99):.4f})  Pegel an der Naht {jump:+.1f} dB'
            ok = ok and seam <= np.percentile(steps, 99.9)
        elif path.suffix == '.mp3':
            text += f'  Anfang {abs(x[0]).max():.4f}  Ende {abs(x[-1]).max():.4f}'
            ok = ok and abs(x[0]).max() < 0.003 and abs(x[-1]).max() < 0.003
        print(('ok     ' if ok else 'FEHLER ') + text)
        bad += not ok
    print(f'Zusammen {sum(p.stat().st_size for p in OUT.iterdir()) / 1024:.0f} KB')
    return bad


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    if sys.argv[1] == '--signals':
        signals()
    elif sys.argv[1] != '--check':
        build(Path(sys.argv[1]))
    sys.exit(1 if check() else 0)

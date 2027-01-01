# Anleitung für den Agenten

Aufgabe: diese App an **eine bestimmte Rolle, ein bestimmtes Gerät und ein Hosting** anpassen. Sprache der App und der Doku ist Deutsch.

**Stand:** Die FTMS-Anbindung ist nach Spezifikation gebaut und nur gegen Nachbauten geprüft (`tests/fakeGatt.ts`, `scripts/ui-check.mjs`), nie gegen eine echte Rolle. Vermutetes Gerät: Van Rysel D100. Das ist **nicht bestätigt**, ebenso wenig, was es über FTMS kann. Melde nichts als funktionierend, was nicht am echten Gerät getestet ist.

## Zuerst fragen

1. Welche Rolle genau (Hersteller, Modell, Firmware)? Steht „FTMS“ im Handbuch? Gibt es eine Herstellerapp, die sie steuert?
2. Womit wird gefahren (iPad mit Bluefy, Android, Computer mit Chrome)?
3. Fahrergewicht, Radgewicht, FTP (sonst Vorgaben 75 kg, 10 kg, 200 W).
4. Gibt es einen eigenen Trittfrequenzsensor oder Pulsgurt?
5. Hosting: GitHub Pages (Konto, öffentliches Repository?) oder anders?

## Dann die Rolle ansehen, noch ohne etwas zu ändern

1. Veröffentlichen (README) und auf dem Gerät öffnen: **Diagnose → Sensoren → Rolle verbinden**.
2. „Gefundene Dienste“ ansehen. Erwartet: `0x1826` mit `0x2ACC` (Feature), `0x2AD2` (Indoor Bike Data, notify), `0x2AD9` (Control Point, write/indicate), oft `0x2ADA` (Status) und `0x2AD8` (Leistungsbereich).
3. Die Karte „Steuerung testen“ zeigt, ob Steigung und Zielleistung angeboten werden. Im Stand treten: 5 % Steigung, Flach, ERG 100 W, ERG 180 W, Freigeben. Spürt man den Unterschied?
4. **Diagnose → Export → Teilen** und die Datei schicken lassen. Sie enthält Dienste, Rohpakete (auch Befehle und Antworten) und Meldungen. Gleich nach dem Test exportieren: Das Protokoll hält nur die letzten 2000 Pakete und endet beim Neuladen der Seite. Daraus echte Pakete als Testfälle in `tests/ftms.test.ts` übernehmen.

Herstellereigene Dienste bleiben unsichtbar: Web Bluetooth zeigt nur Dienste, die in `ALL_SERVICES` (`src/sensors/uuids.ts`) stehen. Zum Untersuchen die UUID dort ergänzen (mit einer BLE-Scanner-App herausfinden).

## Befehle

```sh
npm ci
npm run dev
npm run typecheck
npm test
npm run build
CHROME=/pfad/zu/chrome npm run check:ui   # nach build; über 10 min, Port 4179, Bilder in .tmp-e2e/
```

Keine Prüfung darf öffentliche Overpass-Server fragen: Das führt schnell zur Sperre. Tests nutzen Nachbauten, `ui-check` sperrt das Netz im Browser.

## Aufbau

Vite, TypeScript, three.js, ohne Framework und ohne Server.

| Ort | Inhalt |
| --- | --- |
| `src/sensors/ftms.ts` | FTMS-Bytes: Indoor Bike Data, Feature, Leistungsbereich, Befehle |
| `src/sensors/trainerControl.ts` | Steuerung: Request Control, Start, eine Schreiboperation zur Zeit, höchstens 1/s, Antworten, erneute Anforderung, Freigabe |
| `src/sensors/bleSource.ts` | Verbinden, Dienste, Abos; `createTrainerSource`, CSC, Puls |
| `src/sensors/connection.ts` | Neuverbinden mit wachsendem Abstand |
| `src/sensors/demoSource.ts` | simulierte Rolle (nutzt dieselbe Steuerung) |
| `src/app.ts` | Dienste der App; `readInput`: welche Quelle welchen Wert liefert |
| `src/ride/session.ts`, `physics.ts` | Rechenkern: Tempo aus gemessenen Watt, Steigung, Gewicht |
| `src/ui/rideView.ts` | Fahrt; `driveTrainer()` sagt, was die Rolle bekommt |
| `src/workout/` | Intervalltrainings |
| `src/real/`, `src/osm/`, `src/erfunden/`, `src/scene/` | Welt: echte Umgebung, erfundene Landschaft, Darstellung |
| `src/config.ts` | Adressen von Kartendienst und Höhenkacheln |
| `src/storage/`, `src/export/` | IndexedDB, FIT, TCX, Backup |

Wichtige Entscheidungen:

- **Tempo rechnet die App selbst** aus Watt und der echten Steigung. Die Rolle bekommt Steigung × Steigungsstärke, Crr und cw (= ½ · Luftdichte · CdA).
- Bei **Pause** wird die Rolle flach gestellt, am **Ende** Stop und Reset.
- Ohne Feature-Angabe probiert die App beides und lernt aus „nicht unterstützt“.

## Falls die Rolle nicht passt

| Befund | Wo anpassen |
| --- | --- |
| Kein FTMS, aber Cycling Power (`0x1818`) | neues `SensorProfile` wie `src/sensors/csc.ts` (Messwert `power`), in `createTrainerSource` aufnehmen und den Filter ändern. Ohne Steuerung. |
| Herstellereigene Steuerung (z. B. Tacx FE-C über BLE) | eigene Klasse mit der Oberfläche von `TrainerControl` (`drive`, `release`, `state`, `features`); UUIDs in `uuids.ts`, Anbindung wie `attachControl` in `bleSource.ts` |
| FTMS ohne Simulation, nur Widerstandsstufe (Opcode `0x04`) | in `trainerControl.ts` `command()` Steigung auf Widerstand abbilden, Bereich aus `0x2AD6` |
| Gar keine Leistung | Die App braucht Watt. Dann nur über eine Kennlinie (Tempo → Watt) oder einen Powermeter; `readInput` in `app.ts` ist die Stelle. |
| Befehle kommen an, Wirkung zu stark oder schwach | Steigungsstärke (Vorgabe in `src/settings.ts`), Crr/CdA |
| Rolle antwortet langsam oder verschluckt Befehle | `WRITE_EVERY_MS`, `RESPONSE_TIMEOUT_MS` in `trainerControl.ts` |

## Testliste am echten Gerät

1. Verbinden; Rolle aus und wieder ein: verbindet sich selbst neu.
2. Watt, Trittfrequenz, Tempo plausibel? Mit der Herstellerapp vergleichen.
3. Strecke „Wolkenpass“: Widerstand steigt mit der Steigung; Steigungsstärke 0 % und 100 % fühlen sich deutlich verschieden an. + und − wirken.
4. ERG 100 → 200 W: Rolle regelt nach. Wie lange dauert es?
5. Training „Kurz und locker“ im ERG: Wechsel kommen an; „Überspringen“, ±5 %.
6. Pause: wird leicht. Weiter: Widerstand kommt zurück.
7. Fahrt beenden: Rolle wird leicht und ist für andere Apps wieder frei.
8. Rolle in der Fahrt kurz ausschalten: Fahrt hält an, läuft weiter, Steuerung kommt wieder.
9. iPad sperren und entsperren, App wechseln.
10. Ton, Bildrate (Einstellungen → „Bildrate anzeigen“), Speichern, „FIT teilen“, Import der Datei beim gewünschten Dienst.
11. Eine kurze GPX-Tour importieren (echter Kartendienst, sparsam).

## Regeln

- Kleine Schritte, `npm test` und `npm run build` grün, je Schritt ein Commit.
- Keine persönlichen GPS-Daten, GPX-Dateien oder Adressen ins Repository, auch nicht in Tests.
- Neue Dateien in `assets/` nur mit klarer Lizenz, in `assets/LICENSES.md` eintragen.
- Nach Möglichkeit nicht veröffentlichen, während gerade gefahren wird.

# Sleipnir

Indoor-Cycling im Browser für Smart-Trainer mit **Bluetooth FTMS**: 3D-Strecken, eigene GPX-Touren, Intervalltrainings. Gemacht für das iPad im Querformat (Bluefy), läuft auch in Chrome.

> **Ehrlich vorab: Diese Fassung ist nie mit einer echten Smart-Rolle getestet worden.** Die FTMS-Steuerung ist nach der Bluetooth-Spezifikation gebaut und nur gegen nachgebaute Geräte geprüft. Beim ersten Mal vorsichtig fahren und die [Testliste](CLAUDE.md#testliste-am-echten-gerät) durchgehen.

## Was sie kann

- **Rolle:** misst Leistung, Trittfrequenz, Tempo (und Puls, falls die Rolle ihn liefert) und steuert den Widerstand: Steigung der Strecke (mit einstellbarer **Steigungsstärke**, Vorgabe 50 %) oder feste Watt (**ERG**). In der Fahrt ändern + und − die Steigungsstärke bzw. die Watt. Lässt sich die Rolle nicht steuern, läuft die Fahrt mit den Messwerten weiter.
- **Zusätzlich, optional:** Trittfrequenzsensor (CSC) und Puls-Brustgurt. Sie gehen den Werten der Rolle vor.
- **Strecken:** vier eingebaute, dazu GPX-Import, auf Wunsch mit der echten Umgebung aus OpenStreetMap.
- **Fahren:** Geist (Bestzeit oder Originaltour), Tempomacher mit Windschatten, Segmente, Intervalltrainings, Trink-Erinnerungen, Fahr- und Signalgeräusche.
- **Behalten:** Pause und Wiederherstellung nach Absturz, Verlauf, Export als FIT oder TCX, Backup als JSON.
- **Demo-Modus** mit simulierter Rolle, ganz ohne Hardware.

Alle Daten bleiben im Browser des Geräts. Es gibt keinen Server und kein Konto. Wer die Website-Daten löscht, verliert die Fahrten: ab und zu „Backup erstellen“ (im Verlauf).

## Voraussetzungen

- **iPad:** App [Bluefy](https://apps.apple.com/app/bluefy-web-ble-browser/id1492822055). Safari kann kein Web Bluetooth.
- **Computer oder Android:** Chrome oder Edge.
- Eine Rolle mit **FTMS** (Fitness Machine Service 0x1826). Nur „ANT+ FE-C“ oder ein herstellereigenes Protokoll reicht nicht.
- Die Seite muss über **HTTPS** kommen (oder `localhost`), sonst gibt es kein Bluetooth.

## Starten

1. Rolle einschalten, andere Apps (Herstellerapp, Zwift …) trennen: Meist nimmt eine Rolle nur eine Verbindung an.
2. Seite in Bluefy öffnen, bei „Rolle (FTMS)“ auf „Verbinden“. Fehlt sie in der Liste: „Alle Geräte anzeigen“.
3. Einstellungen: Gewicht, Radgewicht, FTP.
4. „Losfahren“. Ohne Rolle: „Demo fahren“.

Entwickeln (Node ≥ 22.12):

```sh
npm ci
npm run dev       # http://localhost:5173
npm test
npm run build     # Typprüfung, Build nach dist/, Prüfung der fremden Adressen
```

## Auf GitHub Pages veröffentlichen

1. Repository nach GitHub schieben, Zweig `main`.
2. Im Repository: **Settings → Pages → Build and deployment → Source: „GitHub Actions“**.
3. Der Workflow `.github/workflows/pages.yml` testet, baut und veröffentlicht bei jedem Push. Die Adresse steht danach unter Settings → Pages (`https://<name>.github.io/<repository>/`).

Die Pfade sind relativ, der Unterordner braucht keine Einstellung. Private Repositories brauchen für Pages einen bezahlten GitHub-Tarif.

## Fremde Dienste (nur beim GPX-Import)

| Dienst | Vorgabe | Was er erfährt |
| --- | --- | --- |
| Kartendaten (Overpass) | `https://overpass-api.de/api/interpreter` | den Verlauf der importierten Tour, die Adresse der Seite, deine IP |
| Höhenkacheln (Terrain Tiles) | `https://s3.amazonaws.com/elevation-tiles-prod/terrarium` | die ungefähre Gegend, deine IP |

**Nutzungsbedingungen von Overpass beachten:** Die öffentliche Instanz ist ein Gemeinschaftsdienst, Nutzung durch Apps ist dort [ausdrücklich nicht gern gesehen](https://wiki.openstreetmap.org/wiki/Overpass_API#Public_Overpass_API_instances). Die App fragt nur beim Import, nacheinander und mit Pausen, aber eine lange Tour sind viele Anfragen, und der Dienst darf drosseln oder sperren. Für den eigenen Gebrauch sparsam sein; wer viel importiert, trägt eine andere Instanz ein: GitHub unter Settings → Secrets and variables → Actions → Variables `OVERPASS_URL` (bzw. `ELEVATION_URL`), lokal `VITE_OVERPASS_URL=… npm run build`. Ohne Antwort klappt der Import trotzdem, mit erfundener Landschaft.

## Quellen und Lizenzen

- Code: [MIT](LICENSE).
- Kartendaten: **© OpenStreetMap-Mitwirkende**, [ODbL](https://www.openstreetmap.org/copyright).
- Höhen, Klänge, 3D-Fahrer: [assets/LICENSES.md](assets/LICENSES.md).

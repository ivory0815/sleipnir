# Herkunft und Lizenzen der Dateien in `assets/`

Die Angaben zu den Quellen samt Prüfdatum stammen vom ursprünglichen Autor dieser App. Alles hier ist selbst berechnet oder stammt aus Quellen, die unter **CC0 1.0 Universal** (gemeinfrei, keine Namensnennung nötig) veröffentlicht sind. Landschaft, Häuser, Bäume, Tiere und Bodenbilder der 3D-Ansicht baut die App selbst, ohne fremde Vorlagen.

Lizenztext: <https://creativecommons.org/publicdomain/zero/1.0/legalcode>

## Fahrer und Rad (`fahrer/`)

| Datei | Entstanden aus |
| --- | --- |
| `fahrer/fahrer.glb`, `farbe.webp` | MakeHuman: Grundkörper `base.obj`, Zielformen aus `targets/macrodetails`, Skelett `default.mhskel` und Gewichte `default_weights.mhw`. Umgeformt mit `scripts/build-rider.py`; Kleidung, Helm, Brille, Schuhe und das Farbbild sind selbst berechnet. |
| `fahrer/rad.glb` | selbst geformt (`scripts/build-bike.py`), keine fremde Vorlage |

MakeHuman, <https://github.com/makehumancommunity/makehuman>, Stand `a8bc2d5`. Geprüft am 30.12.2026: `LICENSE.md`, Abschnitt C, stellt Grundkörper und Zielformen unter **CC0 1.0** („These assets have been released under CC0 1.0 Universal“), voller Text in `LICENSE.ASSETS.md`. Skelett und Gewichte tragen „CC0“ in der Datei selbst. Der Programmcode von MakeHuman (AGPL) wird nicht benutzt.

## Klänge

Alle Aufnahmen stammen von Freesound und stehen dort unter **CC0 1.0**. Geprüft am 29.12.2026 auf jeder einzelnen Klangseite (Verweis auf `creativecommons.org/publicdomain/zero/1.0/`), zusätzlich der Beschreibungstext auf widersprechende Bedingungen. Geladen ist jeweils die öffentliche MP3-Vorschau in hoher Qualität, die Originale gibt es nur mit Konto. Aufbereitung: `scripts/build-sounds.py`.

| Datei | Entstanden aus | Urheber | Quelle |
| --- | --- | --- | --- |
| `sounds/wind.mp3` | Wind blowing in the bush on the top of Kitt Peak mountain; darunter leiser: Deep Wind on Mic Loop | felix.blume; loganzsound | <https://freesound.org/people/felix.blume/sounds/135193/>, <https://freesound.org/people/loganzsound/sounds/874704/> |
| `sounds/reifen.mp3` | Fast bicycle ride 1 (Fahrt auf der Straße, laut Beschreibung nasser Belag) | unfa | <https://freesound.org/people/unfa/sounds/160160/> |
| `sounds/kette.wav` | Bicycle Pedalling Rolling Braking_01, 40 einzelne Anschläge aus den getretenen Abschnitten | Rudmer_Rotteveel | <https://freesound.org/people/Rudmer_Rotteveel/sounds/719482/> |
| `sounds/freilauf.wav` | Bicycle - rear hub ratchet clicking, 24 einzelne Klicks | jodybruchon | <https://freesound.org/people/jodybruchon/sounds/459463/> |
| `sounds/voegel-1.mp3`, `voegel-2.mp3` | Frühlingsmorgen mit Vogelchor (Sony PCM-D100), zwei Abschnitte, ab 2,1 kHz, entrauscht | Resaural | <https://freesound.org/people/Resaural/sounds/634511/> |
| `sounds/bach.mp3` | 200620 Brook, Stream, flowing water, close, gentle | TRP | <https://freesound.org/people/TRP/sounds/567730/> |
| `sounds/ansage-hoch.mp3`, `ansage-runter.mp3`, `countdown.mp3`, `wechsel.mp3`, `erinnerung.mp3` | selbst berechnet, keine fremde Vorlage | | |

## Höhendaten der echten Strecke

Liegen nicht im Repository: Die App holt sie beim Import aus den [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/). Nicht CC0. Verlangte Angaben nach <https://github.com/tilezen/joerd/blob/master/docs/attribution.md>, gelesen am 30.12.2026:

```
* Mapzen
* ArcticDEM terrain data DEM(s) were created from DigitalGlobe, Inc., imagery and
  funded under National Science Foundation awards 1043681, 1559691, and 1542736;
* Australia terrain data © Commonwealth of Australia (Geoscience Australia) 2017;
* Austria terrain data © offene Daten Österreichs – Digitales Geländemodell (DGM)
  Österreich;
* Canada terrain data contains information licensed under the Open Government
  Licence – Canada;
* Europe terrain data produced using Copernicus data and information funded by the
  European Union - EU-DEM layers;
* Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration
* Mexico terrain data source: INEGI, Continental relief, 2016;
* New Zealand terrain data Copyright 2011 Crown copyright (c) Land Information New
  Zealand and the New Zealand Government (All rights reserved);
* Norway terrain data © Kartverket;
* United Kingdom terrain data © Environment Agency copyright and/or database right
  2015. All rights reserved;
* United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data
  courtesy of the U.S. Geological Survey.
```

## Nicht verwendet

Trotz passendem Klang: BigSoundBank (nennt seine Lizenz nur „CC0-like“) und Freesound 618366 (CC0, der Beschreibungstext schränkt die Weitergabe aber ein).


## Kartendaten

Liegen nicht im Repository: Die App holt sie beim GPX-Import. **© OpenStreetMap-Mitwirkende**, [Open Database License (ODbL)](https://www.openstreetmap.org/copyright). Die App nennt das dort, wo die Daten zu sehen sind.

## Mitgelieferte Bibliothek

[three.js](https://threejs.org/) (MIT). Der Lizenztext liegt dem Build als `lizenzen.md` bei.

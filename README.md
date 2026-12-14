# Sun Locator (Web-App)

Web-App als Ersatz für die Android-App „Sun Locator“: Sonnen- und Mondstand, Auf- und Untergänge,
blaue und goldene Stunde, eine Kameraansicht mit eingeblendeten Bahnen und eine 3D-Geländesimulation
mit Bergschatten. Karten: [OpenStreetMap](https://www.openstreetmap.org/copyright).

## Funktionen

**Karte (Hauptschirm)**
- Ort per Tippen in die Karte, Verschieben der Markierung, Suche (Nominatim) oder GPS
- Richtungen von Sonnenaufgang/-untergang, Mondaufgang/-untergang und aktuellem Sonnen-/Mondstand
- Sonnen- und Mondbahn als Polardiagramm um den Standort (Abstand zum Mittelpunkt = 90° − Höhe), mit Stundenmarken
- Kompass-Knopf: Karte dreht sich mit dem Handy (Blickrichtung oben); Labels und Knöpfe bleiben aufrecht
- Daten: Azimut, Höhe, Schattenlänge, Dämmerungen, Auf-/Untergang mit Richtung, Sonnenhöchststand, Tageslänge,
  Mondphase, Beleuchtung, Entfernung
- Mondsymbole zeigen in allen Ansichten die aktuelle Phase; die beleuchtete Seite zeigt zur Sonne
- Blaue Stunde (Sonne −6° bis −4°) und goldene Stunde (−4° bis +6°) morgens und abends

**Kamera**
- Livebild der Rückkamera mit Horizont, Kompassskala, Sonnenbahn (gelb = Tag, orange = goldene Stunde,
  blau = blaue Stunde) und Mondbahn mit Stundenmarken
- Nachführung über Kompass und Lagesensor; Pfeile am Rand zeigen, wo Sonne/Mond gerade stehen
- Einstellbarer Bildwinkel, Kompass-Korrektur und Kalibrierung direkt auf Sonne oder Mond
- Ohne Sensor (z. B. am PC) lässt sich die Ansicht mit Maus/Finger drehen

**3D-Gelände**
- Höhenmodell (AWS Terrain Tiles / Terrarium) mit OpenStreetMap-Textur oder Höhenfarben, 5–40 km Gebiet
- Echter Schattenwurf der Berge für den eingestellten Sonnenstand; bei Überhöhung wird der Lichtwinkel so angepasst,
  dass die Schatten so lang bleiben wie in Wirklichkeit
- Himmelskugel um den Ort mit Sonnenbahn (Tag / goldene / blaue Stunde), Mondbahn, Stundenmarken und Himmelsrichtungen
- Anzeige, ob der Standort im Geländeschatten liegt, und wann dort heute tatsächlich direkte Sonne ist
- Doppeltippen ins Gelände wählt einen neuen Ort
- Kompass-Knopf: Blickrichtung der 3D-Ansicht folgt dem Handy (Neigen und Zoomen bleiben frei)

**Zeit:** Auf allen Schirmen über Datum und Schieberegler einstellbar (Farbverlauf = Tag, goldene/blaue Stunde, Nacht).
Darunter ein Jahres-Schieberegler (Farbverlauf = Tageslänge), um bei gleicher Uhrzeit schnell durch die Jahreszeiten zu scrollen;
„Jetzt“ springt zurück auf die aktuelle Zeit und läuft mit.

## Nutzung

Die App läuft direkt im Browser: **https://lichtbaendiger.github.io/Sun-locator/**

Auf Android lässt sie sich über „Zum Startbildschirm hinzufügen“ wie eine App installieren.
Kamera, Kompass und GPS funktionieren nur über HTTPS (bei GitHub Pages gegeben).

Lokal testen (rein statisch, kein Build nötig): `python3 -m http.server` im Projektordner und `http://localhost:8000` öffnen
(localhost gilt als sicherer Ursprung).

## Hinweise

- Alle Zeiten werden in der Zeitzone des Geräts angezeigt.
- Der Kompass von Smartphones ist oft um einige Grad ungenau – mit „Auf Sonne kalibrieren“ korrigieren.
- Das Höhenmodell hat je nach Gebietsgrösse etwa 10–40 m Auflösung; Gebäude und Bäume sind nicht enthalten.
  Berge ausserhalb des geladenen Gebiets werfen keinen Schatten – bei Bedarf grösseres Gebiet wählen.

## Verwendete Bibliotheken und Daten

- [Leaflet](https://leafletjs.com/) (BSD-2), [SunCalc](https://github.com/mourner/suncalc) (BSD-2),
  [three.js](https://threejs.org/) (MIT) – im Ordner `vendor/`
- Kartendaten © OpenStreetMap-Mitwirkende (ODbL), Suche über Nominatim
- Höhendaten: [AWS Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) (Mapzen, diverse offene Quellen)

## Linkvorschau

`og-image.png` (1200 × 630) wird über Open-Graph-Tags in `index.html` als Vorschaubild für Facebook, WhatsApp & Co.
verwendet. Die Tags zeigen auf `https://lichtbaendiger.github.io/Sun-locator/` – bei einer anderen Adresse
(z. B. eigene Domain) dort anpassen. Die Vorlage des Bildes liegt in `icons/og-image-source.html`.

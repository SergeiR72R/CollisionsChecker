# Kollisionsprüfung Gerüst

Browser-Programm für promaintain: verbindet ein Gerüstmodell mit dem Bestandsmodell
der Anlage und findet die Stellen, an denen das Gerüst bestehende Bauteile und
Anlagen durchdringt. Eine Autodesk-Lizenz wird an den Arbeitsplätzen nicht benötigt.
Die Modelle werden nur auf dem eigenen Computer verarbeitet und nirgendwohin gesendet.

## Start

`dist/CollisionsChecker.html` in Chrome oder Edge öffnen – Doppelklick genügt,
keine Installation, kein Internet. Die Datei kann auf einem Netzlaufwerk liegen.

## Modelle vorbereiten

### Bestand: FBX aus Navisworks (ein Arbeitsplatz mit Lizenz)

1. NWD, NWF oder NWC des Kunden öffnen. Bei NWF müssen alle verknüpften Dateien gefunden werden.
2. Nur den Bereich sichtbar lassen, in dem das Gerüst steht, mit etwas Abstand
   („Auswahlrahmen“ in der Draufsicht → „Nicht ausgewählte ausblenden“).
   Ein Modell mit mehreren Gigabyte öffnet der Browser nicht als Ganzes – bereichsweise
   exportieren, mehrere Bereiche können zusammen geladen werden. Schnittboxen
   werden beim Export nicht berücksichtigt, nur die Sichtbarkeit.
3. Das Gerüst ausblenden, falls es im selben Navisworks-Modell liegt.
4. „Ausgabe“ → „Szene exportieren“ → FBX:
   - Texturen, Lichter, Kameras – aus;
   - Polygonbegrenzung – aus;
   - Einheiten – Meter;
   - Format binär, Version FBX 2020.

### Gerüst

- **Aus Navisworks** (empfohlen, wenn das Gerüst dort vorliegt): nur das Gerüst
  sichtbar lassen und genauso als FBX exportieren. Die Koordinaten stimmen dann
  automatisch mit dem Bestand überein.
- **Aus AutoCAD**: Kopie der Zeichnung anlegen, Blöcke auflösen (STLOUT nimmt nur
  3D-Volumenkörper), Elemente nicht vereinigen, Befehl `STLOUT`, Binärdatei – „Ja“.
  Liegen die Koordinaten weit vom Ursprung entfernt, das Gerüst näher an den Ursprung
  verschieben und den Verschiebungsvektor im Programm als Einfügepunkt eintragen.

## Arbeit im Programm

1. „+ Bestand“ – FBX (auch mehrere Bereichsdateien).
2. „+ Gerüst“ – FBX oder STL. Bei STL Einheiten (meist mm) und Platzierung prüfen.
3. Der Bestand wird automatisch um das Gerüst zugeschnitten (Standard 5 m Abstand),
   die Kamera richtet sich auf diesen Bereich. Abstand und Zuschnitt lassen sich in der
   Leiste über dem Modell ändern. Gerüstobjekte, die weit abseits liegen, werden für
   die Grenzen nicht berücksichtigt – das Programm weist darauf hin.
4. „Kollisionen suchen“. Jede Durchdringung gilt als Kollision. Reine Berührungen
   ohne Durchdringung (Fußplatte steht auf der Decke) werden ausgeblendet und können
   mit „Berührungen anzeigen“ eingeblendet werden.
5. Klick auf eine Zeile zeigt das Paar: Bestandsobjekt rot, Gerüstelement blau,
   der Rest wird abgeblendet.

Die Eindringtiefe ist eine Schätzung der kleinsten Verschiebung, die das Paar trennt
(z. B. „Riegel um 124 mm anheben“).

Für eine Prüfung müssen mindestens ein Bestandsmodell und ein Gerüstmodell sichtbar sein.
Bei einer Teilprüfung bleiben die Einträge ausgeblendeter Modelle im Projekt erhalten.
Sie erscheinen erst nach einer erneuten Prüfung mit diesen Modellen wieder in der Liste und im Bericht.

### Kollisionen abarbeiten

- Status: „Neu“, „In Bearbeitung“, „Behoben“, „Zulässig“. Zu jeder Kollision
  Kommentar und eigene Ansicht speicherbar.
- Darstellung: Gesamtmodell, Abblenden, Nur Paar.
- Farben: Bestand und Gerüst werden in den Farben aus der Datei gezeigt. Über die
  Farbfelder „Bestand“ und „Gerüst“ in der Leiste über dem Modell lässt sich je eine
  eigene Farbe wählen, ↺ stellt die Originalfarben wieder her. Die Wahl wird im Projekt
  gespeichert. Das ausgewählte Paar bleibt immer rot (Bestand) und blau (Gerüst).
- Filter nach Status, Suche, Gruppierung nach Bestandsobjekt oder Gerüstelement
  (eine Rohrleitung, die zehn Riegel trifft, ist eine Gruppe).
- Der Balken unter der Überschrift zeigt den erledigten Anteil.

| Taste | Aktion |
|---|---|
| ↓ ↑ | nächste und vorherige Kollision |
| 1 2 3 4 | Status: neu, in Bearbeitung, behoben, zulässig |
| Leertaste | „Behoben“ setzen und zur nächsten |
| D | Gesamtmodell → Abblenden → Nur Paar |
| V | Ansicht speichern |
| F | Kamera zurück zur Kollision |
| Esc | Auswahl aufheben |
| Strg+S | Projekt speichern |

Maus: linke Taste drehen, rechte Taste verschieben, Mausrad zum Cursor zoomen,
Doppelklick setzt den Drehpunkt, Klick zeigt Objektname und Koordinaten.

### Projekt und Weitergabe an Kollegen

„Projekt speichern“ schreibt eine Datei `*.clash.json`: Modellliste, Platzierung,
Einstellungen, Status, Kommentare und Ansichten. Die Modelle selbst sind nicht
enthalten – Projektdatei neben die FBX/STL-Dateien auf das Netzlaufwerk legen.
Beim Speichern bleiben auch die noch nicht geladenen Modelle mit ihrer Platzierung erhalten.
„Ohne sie fortfahren“ entfernt die ausstehenden Modelle aus der Liste.

Kollegen klicken „Projekt öffnen …“ und wählen die Projektdatei zusammen mit den
Modelldateien (oder geben die Modelle im nächsten Schritt an). Die Prüfung startet
automatisch, alle Einträge stehen wieder an ihrem Platz.

### Erneute Prüfung nach Korrektur des Gerüsts

Projekt öffnen und statt des alten Gerüstmodells das neue angeben. Das Programm
vergleicht mit der letzten Prüfung:

- nicht mehr vorhandene Kollisionen erhalten den Status „Entfallen“;
- neue werden mit „neu“ markiert;
- als „Behoben“ markierte, aber noch vorhandene werden mit „nicht behoben“ markiert;
- Status und Kommentare der übrigen bleiben erhalten.

Die Zuordnung berücksichtigt die Anzahl der Eckpunkte, die Lage und die Abmessungen.
Innerhalb von 30 mm je Koordinate wird die beidseitig nächste Übereinstimmung gewählt.
Bei gleichem Abstand helfen Datei- und Objektnamen. Bleibt die Zuordnung mehrdeutig,
wird die Kollision neu angelegt. Bisherige Kommentare bleiben beim alten Eintrag.

### Berichte

- „Bericht mit Bildern“ – HTML-Seite mit einem Bild je Kollision aus der aktuellen
  Liste. Für PDF: im Browser öffnen → „Drucken“ → „Als PDF speichern“. Bei mehr als
  1.000 Kollisionen dauert die Erstellung einige Minuten (Restzeit wird angezeigt,
  „Abbrechen“ stoppt sie); die Datei wird dann rund 40 MB groß.
- „Tabelle für Excel“ – CSV.

Vor dem Erstellen fragt das Programm nach Projektname und Gerüstbezeichnung. Vorgeschlagen
werden die Namen der Modelle (bei FBX aus Navisworks der ursprüngliche Dateiname, z. B.
„Eli Lilly“), sie lassen sich anpassen oder bestätigen; beide
erscheinen im Kopf des Berichts und im Dateinamen und werden im Projekt gespeichert.
Der Bericht enthält, was gerade in der Liste steht (inklusive Filter).

## Unterstützte Formate

| Format | Bestand | Gerüst |
|---|---|---|
| FBX binär (Navisworks, 3ds Max) | ja, sparsames Lesen großer Dateien | ja |
| STL (AutoCAD STLOUT) | ja | ja, Elemente werden automatisch getrennt |
| FBX ASCII, OBJ, glTF/GLB | ja, für kleinere Dateien | ja |

## Grenzen

- Ein Element, das vollständig in einem Objekt steckt (ohne sich schneidende Flächen),
  wird nicht gefunden.
- Die Eindringtiefe ist eine Schätzung; bei großen nicht konvexen Objekten (Vordach,
  Gelände) fällt sie zu hoch aus.
- Berührung und Durchdringung werden bei 0,1 mm getrennt (Rechengenauigkeit).
- Mindestabstände werden nicht geprüft, nur Durchdringungen.
- Keine Sperre bei gleichzeitiger Arbeit: Speichern zwei Personen dieselbe
  Projektdatei, bleibt die zuletzt gespeicherte Fassung.

## Entwicklung

```bash
npm install
```

```bash
npm run build
```

```bash
npm test
```

```bash
npm install --no-save playwright
npx playwright install chromium
npm run test-models && node tests/e2e.mjs
```

`npm run test-models` erzeugt Testmodelle in `test-data/` mit bekannten
20 Kollisionen und eine „korrigierte“ Gerüstversion; `tests/e2e.mjs` prüft die
gebaute Datei in Chromium: erste Prüfung, Status, Projekt, Berichte und erneute Prüfung.

Mit `CHROMIUM_PATH` lässt sich ein vorhandener Chromium-Browser auswählen.
Wenn der Browser lokale Dateien sperrt, kann `CC_TEST_URL` auf die über einen
lokalen HTTP-Server bereitgestellte `dist/CollisionsChecker.html` zeigen.

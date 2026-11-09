# Vom Computer aus: nucleo

**nucleo** ist eine Kommandozeile für deinen Computer (Windows, macOS, Linux), die über das Netzwerk mit den Dateien des Geräts arbeitet: auflisten, in beide Richtungen kopieren, einen Ordner synchron halten, verschieben, in den Papierkorb löschen, suchen, Änderungen verfolgen. Sie lässt auch einen KI-Assistenten auf dem Computer mit den Dateien des Geräts arbeiten, in Grenzen, die du festlegst.

## Was du brauchst

- Node.js 20.10 oder neuer auf dem Computer, dann das Paket nucleo: `npm install -g nucleoos-cli-<version>.tgz`.
- Computer und Gerät im selben Netzwerk.

## Einmal verbinden

- `nucleo discover` listet die Geräte, die es im Netzwerk findet (`--scan` sucht gründlicher).
- `nucleo connect <adresse>` koppelt den Computer mit derselben 6-stelligen PIN, die ein neuer Browser abfragt. Auf einem Gerät mit Konten fragt es stattdessen nach Name und Passwort. Das Gerät wird gespeichert: Die nächsten Befehle brauchen keine Adresse mehr.
- `nucleo doctor` prüft alles: die Verbindung, den Zugang, den Speicherplatz, eine Testdatei, geschrieben und wieder gelesen, die Geschwindigkeit.
- Nutze es in einem Netz, dem du vertraust: über `http://` gehen PIN, Passwort und Dateien unverschlüsselt durchs Netz, genau wie mit dem Browser. `nucleo logout` beendet die Sitzung auf diesem Computer.

## Befehle für jeden Tag

- `nucleo ls Pictures` listet einen Ordner; Pfade, die nicht mit `/` beginnen, starten in deinen Dateien (`/data`).
- `nucleo put bericht.pdf Documents/` kopiert auf das Gerät, `nucleo get Documents/bericht.pdf` auf den Computer; `-r` für ganze Ordner. Ein unterbrochener Download geht dort weiter, wo er aufgehört hat.
- `nucleo sync ./music :Music` macht den Ordner des Geräts gleich dem des Computers (auch umgekehrt). Mit `--delete` wird, was in der Quelle nicht mehr da ist, in einen Ordner `.nucleo-removed-…` beiseitegelegt, nie gelöscht.
- `nucleo rm Pictures/alt.jpg` verschiebt in den Papierkorb; `nucleo trash ls` und `nucleo trash restore 1` holen es zurück.
- `nucleo find '*.jpg'`, `nucleo du`, `nucleo df`, `nucleo watch Documents`.
- `nucleo help` listet alle Befehle, `nucleo help <befehl>` seine Optionen und Beispiele.

Eine Datei, die schon da ist, wird nie ohne Nachfrage ersetzt. Der Papierkorb hält 20 Einträge: Wenn ein Löschen den ältesten endgültig hinausdrängen würde, fragt nucleo vorher. Die Dateien des Systems (außerhalb von `/data`) bleiben unberührt, außer du fügst `--system` hinzu.

## KI-Assistenten

`nucleo mcp` stellt die Dateien des Geräts einem KI-Assistenten zur Verfügung, der das Model Context Protocol unterstützt (zum Beispiel `claude mcp add nucleo -- nucleo mcp`). Standardmäßig gilt für den Assistenten:

- Er arbeitet nur in deinen Dateien (`/data`) oder in dem Ordner, den du mit `--root` angibst.
- Er kann nichts endgültig verlieren: Was er löscht oder ersetzt, kommt in den Papierkorb, und wenn der voll ist, wird es abgelehnt.
- Er sieht nie die PIN oder ein Passwort und kann die Dateien des Computers nicht anfassen, außer du nennst ihm mit `--local-root` einen Ordner.

`--read-only` lässt ihm nur Lesen und Suchen.

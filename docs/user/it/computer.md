# Dal computer: nucleo

**nucleo** è una riga di comando per il computer (Windows, macOS, Linux) che lavora sui file del dispositivo attraverso la rete: elencare, copiare nei due sensi, tenere una cartella sincronizzata, spostare, eliminare nel Cestino, cercare, seguire le modifiche. Permette anche a un assistente AI sul computer di lavorare sui file del dispositivo, entro limiti che decidi tu.

## Cosa serve

- Node.js 20.10 o più recente sul computer, poi il pacchetto nucleo: `npm install -g nucleoos-cli-<versione>.tgz`.
- Il computer e il dispositivo sulla stessa rete.

## Collegarsi una volta

- `nucleo discover` elenca i dispositivi che trova in rete (`--scan` cerca più a fondo).
- `nucleo connect <indirizzo>` accoppia il computer con lo stesso PIN a 6 cifre che chiede un browser nuovo. Su un dispositivo con gli account chiede invece nome e password. Il dispositivo viene ricordato: i comandi successivi non hanno bisogno dell'indirizzo.
- `nucleo doctor` controlla tutto: la connessione, l'accesso, lo spazio, un file di prova scritto e riletto, la velocità.
- Usalo su una rete di cui ti fidi: con `http://` il PIN, la password e i file viaggiano in chiaro, come col browser. `nucleo logout` chiude la sessione su questo computer.

## Comandi di tutti i giorni

- `nucleo ls Pictures` elenca una cartella; i percorsi che non iniziano con `/` partono dai tuoi file (`/data`).
- `nucleo put report.pdf Documents/` copia sul dispositivo, `nucleo get Documents/report.pdf` copia sul computer; `-r` per le cartelle intere. Un download interrotto riprende da dove si era fermato.
- `nucleo sync ./music :Music` rende la cartella del dispositivo uguale a quella del computer (anche al contrario). Con `--delete` ciò che non c'è più nella sorgente viene spostato da parte in una cartella `.nucleo-removed-…`, mai cancellato.
- `nucleo rm Pictures/vecchia.jpg` sposta nel Cestino; `nucleo trash ls` e `nucleo trash restore 1` la riportano indietro.
- `nucleo find '*.jpg'`, `nucleo du`, `nucleo df`, `nucleo watch Documents`.
- `nucleo help` elenca tutti i comandi, `nucleo help <comando>` le sue opzioni e degli esempi.

Un file che c'è già non viene mai sostituito senza chiedere. Il Cestino tiene 20 elementi: quando un'eliminazione farebbe uscire per sempre il più vecchio, nucleo chiede prima. I file del sistema (fuori da `/data`) non si toccano se non aggiungi `--system`.

## Assistenti AI

`nucleo mcp` mette i file del dispositivo a disposizione di un assistente AI che supporta il Model Context Protocol (per esempio `claude mcp add nucleo -- nucleo mcp`). Di base l'assistente:

- lavora solo nei tuoi file (`/data`), o nella cartella che indichi con `--root`;
- non può perdere nulla per sempre: ciò che elimina o sostituisce va nel Cestino, e quando il Cestino è pieno l'operazione viene rifiutata;
- non vede mai il PIN né una password, e non può toccare i file del computer se non gli indichi una cartella con `--local-root`.

`--read-only` gli lascia solo la lettura e la ricerca.

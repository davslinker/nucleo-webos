# nucleo-webos — istruzioni di progetto

Questa è l'**unica sorgente** della web OS di NucleoOS (shell, app, traduzioni, contratto `/api`).
Cardputer (NucleoOs), Handheld, P4 e Web ne usano una copia bloccata in `webos.lock`:
le correzioni alla web OS si fanno **qui**, mai nelle copie dei prodotti.

## Regole
- **Licenza**: AGPL-3.0-or-later + licenza commerciale. Ogni file sorgente nuovo ha l'header SPDX
  (tabella in CONTRIBUTING.md); `python tools/check_spdx.py` deve passare.
- **Mai accettare o incorporare codice di altri senza CLA** (CLA.md). Senza CLA il codice non si
  può rilicenziare e la licenza commerciale salta.
- **Dipendenze di terzi**: solo compatibili AGPL (MIT, BSD, Apache-2.0, MPL-2.0, LGPL, GPL-3, OFL),
  annotate in THIRD_PARTY.md. Mai codice "noncommercial" o "no derivatives".
- **Differenze tra piattaforme**: `/api/system/caps`, `platforms`/`requires` nel manifest, profili
  in `profiles/`. File diversi solo in `overlays/<profilo>/`, ultima scelta.
- **Contratto prima**: un endpoint `/api` nuovo o cambiato parte da `contract/` con i test in `tests/conformance/`,
  e ha il suo ruolo in `contract/roles.json` (pubblico/utente/admin; `python tools/contract/check_roles.py`).
- **Sei lingue** (it, en, es, fr, de, zh) per tutto ciò che legge l'utente: catalogo, tabelle nel codice, manuale.
  zh vive solo nel browser sopra l'inglese del dispositivo (`DEVICE_LANGS`): regole in `docs/languages.md`.
- Codice, commenti e commit in inglese.
- **Licenze e marchio** (LICENSE, COMMERCIAL.md, CLA.md, TRADEMARKS.md): non modificarle senza
  una richiesta esplicita dell'utente.

## Stato
- Fase 0 fatta (struttura e licenze).
- Fase 1 fatta il 27/10/2026: `shell/` è la fusione delle tre copie. Metodo, verifiche, differenze
  per edizione e punti aperti in `docs/migration/shell.md`. Dalla fase 4 è la shell di Cardputer, P4 e Handheld.
- Canale web app: `../nucleoos-webapps-store` pubblica le app di `apps/<id>/` (metadati in
  `apps/<id>/store.json`, schema nel repo del canale) firmate, con il commit di provenienza. Prima app:
  `apps/scoreboard` (dallo store Cardputer 1.0.2, ora 1.1.0 con nucleo-app.js).
- App isolate (canale): `shell/nucleo-app.js` + metodi del broker `app.i18n`, `kv.*`, eventi lingua/tema.
  Contratto e limiti in `docs/sandboxed-apps.md`; test: `node --test tests/appbroker.test.mjs
  tests/sandboxed-apps.test.mjs` e `tests/browser/` (in Chrome: il browser integrato blocca i frame isolati).
  Un'app del canale non usa mai localStorage, import da `/…` o `fetch('/api…')`.
- Fase 2 fatta il 27/10/2026: `apps/` è la fusione delle 55 app (+ scoreboard). Rapporto in
  `docs/migration/apps.md` (script rimosso a lavoro finito: storia git, 121667b). Funzioni di un solo dispositivo
  (mic Cardputer, joypad R36, IR, pty...) si accendono solo se il dispositivo risponde; ogni app dichiara
  `requires`/`uses` in `apps/<id>/caps.json` (vocabolario: `docs/capabilities.md`). Codice di terzi in
  `vendor/`, `emulatorjs/`, `vosk/`: niente header AGPL, elencato in `THIRD_PARTY.md`. I binari grandi
  stanno fuori da git (`docs/migration/external-resources.json`). Non provata su dispositivi veri.
- Fase 3 fatta il 27/10/2026: contratto in `contract/` (api.yaml, capabilities.json, routes.json generato,
  implementazioni di riferimento in `contract/backends/`). Ogni funzione del dispositivo si decide con
  `Caps.has()` da `shell/nucleo-caps.js` (le app isolate: `NucleoApp.caps.has`), mai con sonde proprie né col
  nome dell'edizione. Nuova capacità: prima in `contract/capabilities.json`, poi `python tools/contract/gen_caps.py`
  (rigenera `shell/caps-fallback.json` e `docs/capabilities.md`; `--check` in CI). Conformità:
  `node tests/conformance/conformance.mjs http://<dispositivo>`. Esito in `contract/README.md`.
- Riallineamenti: finché un'edizione non passa alla base comune, le altre sessioni modificano ancora la sua
  copia. `python tools/migration/drift.py` dice cosa hanno committato dopo l'ultima fusione,
  `catchup.py <edizione>` lo porta qui a tre vie, `drift.py --record <edizione>` sposta il segno. Il lavoro
  non committato non si prende mai. **Nessuna edizione passa alla base comune finché drift.py segnala
  modifiche committate di una qualsiasi edizione.**
- Fondamenta degli aggiornamenti fatte il 27/10/2026 (regole complete nella skill `.claude/skills/nucleo-webos`):
  capacità per versione da ogni release (`tools/contract/versions.py` → `contract/versions.json` →
  `shell/caps-fallback.json` formato 2), matrice dei backend vecchi (`tests/compat/matrix.py`), politica
  `docs/compatibility.md` + `tools/contract/check_compat.py` in CI, build per edizione (`tools/build.py`,
  `profiles/`, `docs/build.md`), versioni delle app (`tools/app_versions.py check` dice quali app hanno codice
  cambiato dall'ultima versione distribuita; `bump` solo al rilascio), migrazioni dei dati (`shell/migrations.js`,
  `docs/migrations.md`).
- Testi neutri (27/10/2026, scelta del proprietario): ciò che legge l'utente o un modello dice "il
  dispositivo" in 5 lingue, mai "Cardputer" né il suo hardware; eccezione i formati del Video Studio.
  `tests/neutral-wording.test.mjs` in CI. Dettagli e test Cardputer da aggiornare: `docs/migration/apps.md`.
- Store comune (27/10/2026): `apps/store` + `shell/store-client.js` (firme ECDSA anche in JS puro, filtro per
  `requires`/capacità, sorgenti web/nap/p4). Handheld: installa in `/data/store-apps`. Cloud: proxy `<base>store/`
  verso GitHub Pages (NucleoOS-Web `nginx_conf.py`) e verifica del pacchetto prima di ogni apertura (`verify`).
  Regole in `docs/sandboxed-apps.md` ("Store apps"); le app dello store sono sempre isolate.
- Fase 4 fatta il 28/10/2026: Cardputer (NucleoOs), P4 e Handheld usano la web OS comune, su `main` con
  `webos.lock` + `tools/webos-sync.py` (profili `cardputer`/`p4`/`handheld`; il P4 tiene fuori i pacchetti pesanti,
  che le app scaricano dal CDN). NucleoOS-Web si costruisce da qui (profilo `web`, il suo `tools/sorgente.py`; ANIMA e
  Agent ancora fissati a un commit della console: `porta/fissate.json`). Le copie nei prodotti non si toccano a mano;
  `tools/migration/sources.json` le segna `switched` e `drift.py` riporta solo a che commit è il loro lock.
- Core delle app (28-29/10/2026): il disco passa SOLO da `shell/nucleo-fs.js` (scrittura atomica, spazio, a pezzi,
  code per percorso, stesso "sposta" su ogni edizione) e da `NucleoApp.files` per le app dello store (finestra
  Apri/Salva unica `shell/filedialog.js`, handle, cartella privata); `tests/files-layer.test.mjs` rifiuta nuove
  chiamate dirette. L'OS intorno a un'app di sistema è `shell/nucleo-shell.js` (tema, stato, apri app/file,
  finestre di dialogo, appunti). Guida unica: `docs/core.md`, indice `docs/README.md`.
- Account multiutente, fase A (29/10/2026): progetto in `docs/multiuser.md`. Fatti il contratto (capacità
  `users.multi`/`users.quota`, rotte `/api/auth/*` e `/api/users*`), `contract/roles.json` con il controllo, e il
  modulo unico `contract/backends/users.py` (account, scrypt, sessioni, blocchi, ruoli, cartella per utente) con
  test e conformità contro un backend di riferimento. Nel web OS: `shell/nucleo-user.js` (stessa risposta su ogni
  edizione, proprietario implicito dove gli account non ci sono; stato del browser scambiato al cambio di persona),
  accesso e cambio password nel foglio di `nucleo-pair.js`, cancello in `shell.js` caricato solo se servono.
  Compatibilità con ogni edizione e versione: tabella in `docs/multiuser.md`. Fatti anche Impostazioni › Account
  (`apps/settings/www/accounts.js`), il passo nel wizard, lo stato personale delle rotte "per_user", provati in un
  browser contro `tests/conformance/users_ref_server.py --static`. Da fare: adozione in Handheld e cloud.
  Cardputer e P4 restano a un utente.
- Archivio cifrato nel cloud (Cloudflare R2), 29/10/2026: modulo core `shell/nucleo-archive.js` (drive `/r2` dentro
  `nucleo-fs.js`, un archivio per utente, protezione dal rollback, modi "relay" e "firma" per i dispositivi piccoli),
  stesso formato degli archivi già creati dall'edizione Web; lato server `contract/backends/archive.py`. Progetto in
  `docs/cloud-archive.md`. Da fare: adozione nelle edizioni.
- Revisione 360° e sicurezza (29/10/2026): CSP e anti-clickjacking nella shell, gettone per frame nel broker, cartelle
  private uniche (`OS_PRIVATE`), avvio offline (precache verificata dal grafo degli import), icone SVG per tutte le app,
  guardie nuove in `tests/` (hygiene a cricchetto, app-urls, sw-precache, associations-seed). Regole d'architettura:
  `docs/architecture.md`; politica di sicurezza: `SECURITY.md`.
- Primo avvio e Start (29/10/2026): desktop iniziale con File Commander, Cestino, ANIMA, Guida (`DESKTOP_START`,
  `seenApps`; il Cestino non si toglie), Start con «Tutte le app» per categoria, pulsante Impostazioni e menu
  alimentazione; cestino di core `fs.trash()` per ogni eliminazione; passo «Le tue app» nel wizard. Il manuale della
  Guida si scrive in `docs/user/` (5 lingue, argomenti filtrati per capacità/app) e si genera con `tools/gen_help.py`.
  Le pagine dei comandi del Terminale (68, prima del Cardputer) stanno in `docs/user/commands/`, neutre per ogni
  dispositivo, con la capacità del `CAP_OF` del Terminale e `unless: [pty]`; Guida e `man` leggono solo da lì
  (`man` ripiega su `/system/registry/manual`). Tolta la copia del Cardputer da Handheld (e quindi dal Web).
- Le app della persona (30/10/2026, core livello 4): "scrivi un'app che…" in ANIMA → `shell/nucleo-myapps.js` (richiesta in
  5 lingue, prompt corto per modelli piccoli, revisione, installazione in `/data/my-apps` con l'indice per ultimo, versioni
  solo in su, rimozione nel Cestino) e `shell/local-app.html` (frame senza origine, CSP senza rete, metodo `app.doc` del
  broker). Progetto e limiti: `docs/myapps.md`; test `tests/myapps.test.mjs`, `tests/browser/myapps.html`. NucleoOS-Web:
  stessa colla nel fork di ANIMA, la pagina servita con la variante `app-locale` (`tools/intestazioni.py`).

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
- **Contratto prima**: un endpoint `/api` nuovo o cambiato parte da `contract/` con i test in `conformance/`.
- **Cinque lingue** (it, en, es, fr, de) per tutto ciò che legge l'utente.
- Codice, commenti e commit in inglese.
- **Licenze e marchio** (LICENSE, COMMERCIAL.md, CLA.md, TRADEMARKS.md): non modificarle senza
  una richiesta esplicita dell'utente.

## Stato
- Fase 0 fatta (struttura e licenze).
- Fase 1 fatta il 27/10/2026: `shell/` è la fusione delle tre copie. Metodo, verifiche, differenze
  per edizione e punti aperti in `docs/migration/shell.md`; lo script è `tools/migration/merge3.py`
  (da riusare per le app). Non ancora provata su un dispositivo.
- Canale web app: `../nucleoos-webapps-store` pubblica le app di `apps/<id>/` (metadati in
  `apps/<id>/store.json`, schema nel repo del canale) firmate, con il commit di provenienza. Prima app:
  `apps/scoreboard` (dallo store Cardputer 1.0.2, ora 1.1.0 con nucleo-app.js).
- App isolate (canale): `shell/nucleo-app.js` + metodi del broker `app.i18n`, `kv.*`, eventi lingua/tema.
  Contratto e limiti in `docs/sandboxed-apps.md`; test: `node --test tests/appbroker.test.mjs
  tests/sandboxed-apps.test.mjs` e `tests/browser/` (in Chrome: il browser integrato blocca i frame isolati).
  Un'app del canale non usa mai localStorage, import da `/…` o `fetch('/api…')`.
- Fase 2 fatta il 27/10/2026: `apps/` è la fusione delle 55 app (+ scoreboard). Rapporto in
  `docs/migration/apps.md`, script `tools/migration/merge_apps.py`. Funzioni di un solo dispositivo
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
  `profiles/`, `docs/build.md`), versioni delle app (`tools/app_versions.py`: 53 app da alzare al primo
  rilascio, `bump` solo al rilascio), migrazioni dei dati (`shell/migrations.js`, `docs/migrations.md`).
- Testi neutri (27/10/2026, scelta del proprietario): ciò che legge l'utente o un modello dice "il
  dispositivo" in 5 lingue, mai "Cardputer" né il suo hardware; eccezione i formati del Video Studio.
  `tests/neutral-wording.test.mjs` in CI. Dettagli e test Cardputer da aggiornare: `docs/migration/apps.md`.
- Store comune (27/10/2026): `apps/store` + `shell/store-client.js` (firme ECDSA anche in JS puro, filtro per
  `requires`/capacità, sorgenti web/nap/p4). Handheld: installa in `/data/store-apps`. Cloud: proxy `<base>store/`
  verso GitHub Pages (NucleoOS-Web `nginx_conf.py`) e verifica del pacchetto prima di ogni apertura (`verify`).
  Regole in `docs/sandboxed-apps.md` ("Store apps"); le app dello store sono sempre isolate.
- Fase 4 fatta il 28/10/2026: Cardputer (NucleoOs), P4 e Handheld usano la web OS comune, su `main` con
  `webos.lock` + `tools/webos-sync.py` (profili `cardputer`/`p4`/`handheld`; il P4 tiene fuori i pacchetti pesanti,
  che le app scaricano dal CDN). NucleoOS-Web si rigenera dall'Handheld. Le copie nei prodotti non si toccano a mano.
- Core delle app (28-29/10/2026): il disco passa SOLO da `shell/nucleo-fs.js` (scrittura atomica, spazio, a pezzi,
  code per percorso, stesso "sposta" su ogni edizione) e da `NucleoApp.files` per le app dello store (finestra
  Apri/Salva unica `shell/filedialog.js`, handle, cartella privata); `tests/files-layer.test.mjs` rifiuta nuove
  chiamate dirette. L'OS intorno a un'app di sistema è `shell/nucleo-shell.js` (tema, stato, apri app/file,
  finestre di dialogo, appunti). Guida unica: `docs/core.md`, indice `docs/README.md`.

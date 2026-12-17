# Third-party components

Code in this repository that is not owned by the NucleoOS project. Each keeps its own license; none of
it carries the project's AGPL header. A commercial license from the NucleoOS author covers only the
project's own code (see COMMERCIAL.md).

Status: first inventory, made during the phase 2 merge (2026-10-27). Rows marked **to verify** must be
checked against the exact version shipped before any public release.

| Component | Where | License | Notes |
|---|---|---|---|
| acorn | `apps/code-runner/www/vendor/acorn.mjs` | MIT | license text in `acorn.LICENSE` |
| three.js r160 | `apps/games/www/vendor/three.module.min.js` | MIT | text in `three.LICENSE.txt` next to it (the unused GLTFLoader, BufferGeometryUtils, three-postfx and .glb models were removed 29/10/2026) |
| ONNX Runtime Web | `apps/paint/www/vendor/onnxruntime-web/` (wasm: external resource) | MIT | Microsoft; add the license text |
| LAME (lame.min.js) | `apps/recorder/www/vendor/lame.min.js` | LGPL | **to verify**: which build, license text |
| ffmpeg.wasm | `apps/video-studio/www/vendor/ffmpeg/` (core: external resource) | MIT wrapper; core LGPL or GPL by build | **to verify**: the core's build options decide LGPL vs GPL |
| wllama | `apps/anima/www/forge/vendor/` (wasm: external resource) | MIT | |
| WebLLM | external resource (`anima/www/forge/vendor/web-llm.js`) | Apache-2.0 | |
| Vosk | `apps/anima/www/vosk/` (models: external resources) | Apache-2.0 | models have their own licenses |
| EmulatorJS | `apps/arcade/www/emulatorjs/` (cores: external resources) | GPL-3.0 | compatible with AGPL-3.0 |
| libunrar | NOT in this repository (external resource, see `docs/migration/external-resources.json`) | **unRAR license (not free software)** | kept out of git: may not be distributable with AGPL code. Without it the arcade cannot open .rar archives |
| pl_mpeg | `apps/video-player/www/wasm/pl_mpeg.h` | MIT | decoder source, not shipped in the payload |
| OpenCode (edit approach) | ported in `apps/anima/www/edit-replace.js` | MIT | file is `AGPL-3.0-or-later AND MIT`, notice kept |
| DOSBox / js-dos | `apps/dosbox/www/vendor/` (README, checksums) | GPL-2.0-or-later (**to verify**) | binaries fetched at runtime |
| libarchive 3.8.10 and its codecs | `shell/vendor/libarchive/` (`libarchive.wasm`, `libarchive.mjs`), built from source by `tools/libarchive-wasm/build.py` (pinned versions and SHA-256) | libarchive BSD-2-Clause; zlib 1.3.2 zlib license; bzip2 1.0.8 bzip2 license (BSD-style); liblzma (xz 5.8.4) 0BSD; zstd 1.5.7 BSD-3-Clause; lz4 1.10.0 BSD-2-Clause; Mbed TLS 3.6.7 Apache-2.0; Emscripten runtime MIT | every text in `shell/vendor/libarchive/licenses/`. The prebuilt libarchive.js on npm was not used: it links OpenSSL 1.0.2 (end of life, license not AGPL-compatible). The RAR reader is libarchive's own (BSD), not unRAR |
| pdf.js 5.4.296 | `apps/pdf-editor/www/vendor/pdfjs/` | Apache-2.0 | Mozilla; `LICENSE` next to the files. Rebuilt as classic scripts by `tools/vendor/pdfjs.mjs`, with the eval paths (`isEvalSupported`, `new Function`) cut out |
| SCOWL / Hunspell en_US word list | `apps/writer/www/vendor/scowl/` | SCOWL license (permissive, MIT-like) | Kevin Atkinson and contributors; `LICENSE` next to the file is the README of the en_US Hunspell dictionary 2020.12.07 (copyright and permission notices). Word list only, front-coded into `en-us.js` for the Writer app. Checked: data only (one string, no code); the SCOWL notice also carries the Ispell (BSD) and WordNet (Princeton, permissive) notices it includes |

Rule: a new third-party file gets a row here, its license text next to it, and a license compatible
with the AGPL-3.0-or-later (CONTRIBUTING.md).

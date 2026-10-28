# Third-party components

Code in this repository that is not owned by the NucleoOS project. Each keeps its own license; none of
it carries the project's AGPL header. A commercial license from the NucleoOS author covers only the
project's own code (see COMMERCIAL.md).

Status: first inventory, made during the phase 2 merge (2026-10-27). Rows marked **to verify** must be
checked against the exact version shipped before any public release.

| Component | Where | License | Notes |
|---|---|---|---|
| acorn | `apps/code-runner/www/vendor/acorn.mjs` | MIT | license text in `acorn.LICENSE` |
| three.js, GLTFLoader, BufferGeometryUtils | `apps/games/www/vendor/` | MIT | **to verify**: add the license text next to the files |
| three-postfx | `apps/games/www/vendor/three-postfx.js` | **to verify** | |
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
| pdf.js 5.4.296 | `apps/pdf-editor/www/vendor/pdfjs/` | Apache-2.0 | Mozilla; `LICENSE` next to the files. Rebuilt as classic scripts by `tools/vendor/pdfjs.mjs`, with the eval paths (`isEvalSupported`, `new Function`) cut out |

Rule: a new third-party file gets a row here, its license text next to it, and a license compatible
with the AGPL-3.0-or-later (CONTRIBUTING.md).

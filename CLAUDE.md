# Voxa

DICOM + STL viewer (Windows, macOS, Android, web). Part of the Quarc suite but fully usable without it. Turkish is the main language, English second. Package id `com.quarc.voxa`. Ports: 4012 public, 3012 backend, 3912 dev backend.

## Rules that must keep holding

- **No account needed.** Every viewing feature works signed out and offline. The installed apps contact no server until someone signs in (`frontend/src/store/authStore.js`, `startup`); the e2e test checks this.
- A case marked local never causes a request about it. Upload only happens when the person chose it.
- **Patient data never enters the repository**: no real scans, names, screenshots of real cases. Tests use invented data (`frontend/test/helpers`, `e2e/make-phantom.mjs`). The repository is public.
- "Not a certified medical device" stays visible in the app, the READMEs and the release notes.
- New interface text goes into both `frontend/src/i18n/tr.json` and `en.json`.

## Map

- `frontend/src/core/` — pure logic, unit tested in `frontend/test/` (`npm test`).
- `frontend/src/viewer/` — panes. 2D is Canvas2D, 3D is three.js with our own volume ray-caster (`volumeShader.js`).
- `frontend/src/lib/` — storage (Dexie), sync, platform glue.
- Dental: `core/teeth.js` + `core/bolton.js` (teeth on STL jaw scans, tested on `test/helpers/jaw.js`) and `core/jaws.js` (upper/lower jaw of a CT, `test/helpers/head.js`). Rules of shape and density, so both say "check the result" on screen. In jaw labels the low three bits are the part (`PART`), bit 3 a loose speck (`LOOSE`). Corrections live in the case state as `teeth`.
- `backend/src/` — cases + content-addressed files per user. `services/merge.js` mirrors `frontend/src/lib/merge.js`; a test compares them.
- Native contracts the web code expects: Android plugins `OpenWith`, `FolderPicker`, `Updater`, `QuarcSso` (`mobile/android/app/src/main/java/com/quarc/voxa/`); Tauri sets `window.__voxaOpenFiles` and fires `voxa-open-files` (`desktop/src-tauri/src/main.rs`).
- `storeSso.js`, `StoreLoginButton.jsx`, `RequiredUpdateGate.jsx`, `quarc_sso*.rs`, `QuarcSsoPlugin.java` are copies of `Quarc_Store/sso-kit` (change them there first).

## Checks

```bash
npm test --prefix frontend && npm test --prefix backend
npm run build --prefix frontend && npm test --prefix e2e && npm run sync --prefix e2e
```

## Gotchas

- The Mac app sends server requests through `tauri-plugin-http` (`lib/serverFetch.js`) because WebKit drops cross-site cookies.
- The backend refuses unknown `Origin`s; nginx and the Vite proxy must pass the `Host` header through unchanged.
- nginx reaches our server as `voxa-backend`, never `backend`: other apps' `backend` containers share `quarcnet-shared`.
- Tooth finding gets unreliable on meshes with points further apart than about 0.3 mm. Real scans have thin bridges across the grooves: no single groove depth separates every tooth, so `findTeeth` keeps the pieces that recur over many cuts.
- Widths are measured on the outline of the crown (`DEPTH` below the tip) with thin tongues removed: incisors along their biting edge, other teeth along their own smallest box, held near the arch. The invented jaws are too regular to prove a change to these rules: also look at every line on a real scan, kept outside the repository. The result must not depend on how the file is turned (tested).
- React detaches refs before passive-effect cleanups run: observers and async work must check `ref.current`.
- Release: push tag `vX.Y.Z`. Lines after the first of the annotated tag's message become the "what is new" part of the release notes (Turkish, then English). Secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`; key alias `voxa`.

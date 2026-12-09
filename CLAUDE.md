# Voxa

DICOM + STL viewer (Windows, macOS, Android, web). Part of the Quarc suite but fully usable without it. Turkish is the main language, English second. Package id `com.quarc.voxa`. Ports: 4012 public, 3012 backend, 3912 dev backend.

## Rules that must keep holding

- **No account needed.** Every viewing feature works signed out and offline. The installed apps contact no server until someone signs in (`frontend/src/store/authStore.js`, `startup`); the e2e test checks this.
- A case marked local never causes a request about it. Upload only happens when the person chose it.
- **Patient data never enters the repository**: no real scans, names, screenshots of real cases. Tests use invented data (`frontend/test/helpers`, `e2e/make-phantom.mjs`). The repository is public.
- "Not a certified medical device" stays visible in the app, the READMEs and the release notes.
- The tooth finder's model and engine are fetched only when the person presses Download, after the window that states requirements and terms. We do not redistribute the weights (whether they may be used commercially is not clear).
- New interface text goes into both `frontend/src/i18n/tr.json` and `en.json`.

## Map

- `frontend/src/core/` — pure logic, unit tested in `frontend/test/` (`npm test`). Tables saved for spreadsheets are written by `core/csv.js` (decimal comma and semicolons in Turkish).
- `frontend/src/viewer/` — panes. 2D is Canvas2D, 3D is three.js with our own volume ray-caster (`volumeShader.js`). In 3D, three's `TrackballControls` only turns the view (`noPan`, `noZoom`: its pan and zoom scale with the scene and the window and were far too slow); pan, wheel, pinch and + / - are our own in `scene3d.js` on the arithmetic of `core/navigate.js` (shared with `SliceCanvas.jsx`), tested in `test/navigate.test.js` and by dragging in `e2e/run.mjs`.
- `frontend/src/lib/` — storage (Dexie), sync, platform glue.
- Dental: `core/teeth.js` + `core/bolton.js` (teeth on STL jaw scans, tested on `test/helpers/jaw.js`) and `core/jaws.js` (upper/lower jaw of a CT, `test/helpers/head.js`). Rules of shape and density, so both say "check the result" on screen. In jaw labels the low three bits are the part (`PART`), bit 3 a loose speck (`LOOSE`). Corrections live in the case state as `teeth`. Hiding one tooth (`toothHidden`) only changes what is drawn and is not saved.
- Scan on CT: `core/autofit.js` (places a jaw scan by itself; the last step uses only CT edges, no threshold and no tooth finder; `test/helpers/ct-of-jaw.js`), `core/compare.js` (crown distances to the tooth finder's teeth, each jaw against its own), `viewer/autofit.js`, `viewer/compare.js`, `AlignDialog.jsx`, `ComparePanel.jsx`. Nothing is saved before the person presses Save.
- A case's files are only ever added (`addModels`), never replaced or removed: both `merge.js` files and the server's PUT take the union of the lists, so a device that has not heard of a file cannot lose it.
- Optional CT tooth finder (desktop only): `desktop/src-tauri/teeth-ai/` (Rust: download, check, run the network; model shape in `model/`, no weights), `desktop/src-tauri/src/teeth.rs` (commands; also list new ones in `build.rs` and `capabilities/default.json`), `core/toothAi.js` (region in, teeth out), `viewer/toothAi.js` + `ToothAiControls.jsx`, `lib/toothCache.js` (results stay on the device, never synced, deleted with the case). `core/toothAi.js` prepares the scan exactly as TotalSegmentator does: change that only with a comparison against the original on a real scan, outside the repository. The surfaces drawn from its answer are then moved onto the CT's own edges (`core/toothEdges.js`, only when the voxels are finer than 0.45 mm; the untouched surfaces are kept for the checkbox): judge a change to either against a jaw scan of the same stage and by eye on the slices. A saved teeth STL carries each triangle's FDI number (restorations 1–3) in the STL attribute bytes.
- `tools/model-comparison/` — not part of the app: compares the tooth finder with ToothSeg on a PC with an NVIDIA card and writes a report of numbers only. It reads the app's saved teeth STL (those numbers and the header text), so keep the two in step. Its report must never hold names, paths or pictures.
- `backend/src/` — cases + content-addressed files per user. `services/merge.js` mirrors `frontend/src/lib/merge.js`; a test compares them.
- Native contracts the web code expects: Android plugins `OpenWith`, `FolderPicker`, `Updater`, `QuarcSso` (`mobile/android/app/src/main/java/com/quarc/voxa/`); Tauri sets `window.__voxaOpenFiles` and fires `voxa-open-files` (`desktop/src-tauri/src/main.rs`).
- `storeSso.js`, `StoreLoginButton.jsx`, `RequiredUpdateGate.jsx`, `quarc_sso*.rs`, `QuarcSsoPlugin.java` are copies of `Quarc_Store/sso-kit` (change them there first).

## Checks

```bash
npm test --prefix frontend && npm test --prefix backend
npm run build --prefix frontend && npm test --prefix e2e && npm run sync --prefix e2e
cd desktop/src-tauri && cargo test -p voxa-teeth --release   # CI also runs the real model on Windows and both Macs
```

## Gotchas

- The Mac app sends server requests through `tauri-plugin-http` (`lib/serverFetch.js`) because WebKit drops cross-site cookies.
- The backend refuses unknown `Origin`s; nginx and the Vite proxy must pass the `Host` header through unchanged.
- nginx reaches our server as `voxa-backend`, never `backend`: other apps' `backend` containers share `quarcnet-shared`.
- Tooth finding gets unreliable on meshes with points further apart than about 0.3 mm. Real scans have thin bridges across the grooves: no single groove depth separates every tooth, so `findTeeth` keeps the pieces that recur over many cuts. A piece lying mostly under a higher one is gum, not a tooth (`buried`).
- The invented CT is far cleaner than a real one: check a change to automatic placing also on a real CT with a scan of the same stage, outside the repository.
- Widths are measured on the outline of the crown (`DEPTH` below the tip) with thin tongues removed: incisors along their biting edge, other teeth along their own smallest box, held near the arch. The invented jaws are too regular to prove a change to these rules: also look at every line on a real scan, kept outside the repository. The result must not depend on how the file is turned (tested).
- The tooth finder's engine stops only between blocks, and its library stays loaded: a new run waits for a stopped one, and a removal's last file goes at the next start (`sweep`). The browser tests use a stand-in for it, so also try changes in a debug build of the app (`VOXA_TEETH_DIR` moves its files).
- React detaches refs before passive-effect cleanups run: observers and async work must check `ref.current`.
- Release: push tag `vX.Y.Z`. Lines after the first of the annotated tag's message become the "what is new" part of the release notes (Turkish, then English). Secrets `KEYSTORE_BASE64`, `KEYSTORE_PASSWORD`; key alias `voxa`.

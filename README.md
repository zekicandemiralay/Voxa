# Voxa

A DICOM and STL viewer for **Windows, macOS, Android and the web**: CT/MR/CBCT slices and 3D, dental panoramic, surface scans, X-ray and ultrasound. Interface in Turkish (main) and English.

**Türkçe kullanım kılavuzu: [README_Users.md](README_Users.md)**

> **Not a certified medical device.** Images, measurements, reconstructions and alignments can be wrong. Do not base diagnosis or treatment decisions on Voxa alone.

**Download:** [latest release](https://github.com/zekicandemiralay/Voxa/releases/latest). **No account is needed** — see [Accounts and your data](#accounts-and-your-data).

## What it does

| | |
|---|---|
| Opens | DICOM files, series and folders; STL (binary and ASCII); **RAR and ZIP archives** directly (password-protected RAR too); the PDFs, pictures and text files that come with a scan |
| DICOM encodings | uncompressed, deflated, RLE, JPEG (baseline and lossless), JPEG-LS, JPEG 2000 |
| CT / MR / CBCT | axial, coronal and sagittal with a linked crosshair; window presets; thick slabs (average, MIP, MinIP); DICOM tags |
| 3D | bone, teeth and skin surfaces, translucent volume, MIP, cut-away |
| Dental | panoramic along an automatic or hand-drawn jaw arch, with cross-sections |
| Jaws in a CT | separate the upper and lower jaw: show either, colour the teeth, save one jaw as STL. Automatic, from density and position |
| Teeth on jaw scans | one colour and FDI number per tooth; Bolton anterior and overall ratios from an upper and a lower STL. Found from shape; every tooth can be checked one by one, its ends dragged, the tooth hidden or a wrong mark removed; widths and ratios save as a CSV table |
| Teeth in a dental CT | *optional download, Windows and macOS:* each tooth with its roots and FDI number, shown in 3D and outlined on the slices, saved as STL. See [The optional tooth finder](#the-optional-tooth-finder) |
| Surface scans | view STL; add one to a case you already have; place a jaw scan on the CT automatically, or any scan by matching points; fine-tune, see its outline on the slices; export the placed STL |
| Scan against CT teeth | *with the optional tooth finder:* the crowns of a placed scan coloured by their distance from the teeth drawn from the CT, with figures for each tooth that save as a CSV table |
| 2D series | X-ray, ultrasound clips and other image series |
| Measuring | distance, angle, area with mean value, point value; saved with the case |
| Exporting | pictures of any view; the CT surface as STL |

Jaw separation and tooth finding on jaw scans are geometric rules, not trained recognition. Crowded, missing or broken teeth, metal and coarse meshes can defeat them. The optional CT tooth finder is a trained model, and can be wrong too. Check what any of them shows.

Automatic placing slides the scanned crowns onto the tooth edges that the CT itself shows. It needs the teeth to stand the same way in both, so a scan from another stage of treatment is normally refused, and nothing is saved until you have looked at the outline on the slices. On one CT with a jaw scan from the same stage, the CT's edge lay within 0.4 mm of 99 % of the points tested on the scanned crowns (typically 0.1 mm). That is how well the two agreed there, not a measured placing error, and not how often placing succeeds.

## The optional tooth finder

A trained model that finds every tooth in a dental cone-beam CT, in the Windows and macOS apps. It is **not part of the app**: the 3D view of a CT offers it once, a window says what it needs and under which terms it comes, and nothing is fetched until you press Download. **Settings** removes it again.

| | Minimum | Recommended |
|---|---|---|
| System | Windows 10/11 64-bit, or macOS 13.4+ (the rest of Voxa runs on macOS 12) | same |
| Memory | 8 GB | 16 GB |
| Processor | 4 cores | 6 cores or more |
| Free disk | 600 MB | 1 GB |
| Time per scan | a few minutes | about a minute |

No graphics card is needed. On Windows the engine needs the Microsoft Visual C++ Redistributable (x64), which most computers already have.

- **What is downloaded**, once, from the authors' own GitHub releases, each file checked against a fixed SHA-256: the weights of [TotalSegmentator](https://github.com/wasserth/TotalSegmentator)'s `teeth` task and Microsoft's [ONNX Runtime](https://github.com/microsoft/onnxruntime). About 310 MB on Windows and 240 MB on a Mac; about 140 MB stays on disk.
- **Privacy:** it runs on your computer. No scan, name or result is sent anywhere, and what it finds is kept on that device only, never synced.
- **Edges:** the model works on 0.5 mm voxels. When the CT is finer than 0.45 mm, Voxa then moves each tooth's border, by at most 0.6 mm, onto the edge that the original scan shows (crowns, bridges and implants are left as drawn). *Fit edges to the CT* switches this off. On one CT with a jaw scan from the same stage, the share of tested crown points within 0.25 mm of the teeth rose from 85 % to 95 %, with the scan placed to suit the unfitted teeth. That is one case and crowns only: it says nothing about how right the roots are.
- **What was checked:** on one cone-beam CT it gave the same 28 teeth as the authors' own tool (per-tooth overlap 99.9 % or more), in about a minute with 2.7 GB of memory on a 6-core laptop processor. That shows Voxa runs the model faithfully, not how often the model is right. Crowns, bridges and implants have only been tried on invented data.
- **Terms:** TotalSegmentator lists this task as free for any use (Apache-2.0). It was trained on the [ToothFairy3](https://toothfairy3.grand-challenge.org/dataset/) data; the German Cancer Research Center publishes [another model trained on that data](https://huggingface.co/MIC-DKFZ/nnUNet_toothfairy3) for non-commercial use only (CC BY-NC-SA 4.0). Clear it with the authors before commercial use. Voxa does not redistribute the weights.

Credit: J. Wasserthal et al., *TotalSegmentator*, Radiology: Artificial Intelligence, 2023; F. Isensee et al., *nnU-Net*, Nature Methods, 2021.

## Accounts and your data

- **Everything works with no account.** The installed apps contact no Quarc server until someone signs in. (The "check for updates" button asks GitHub, and the tooth finder is downloaded from GitHub if you ask for it.)
- For every file you open you choose: **keep on this device**, **also upload to my server** (needs sign-in), or **just view** (gone when the app closes).
- A file kept on the device is never sent anywhere, signed in or not.
- Signing in uses the shared Quarc account (`quarc-auth`) and adds backup and sync between your devices. Measurements made on two devices are merged. An STL added to a synced case reaches your other devices; added files cannot be removed one by one. Update the server before the apps: an older server can lose an added file when another device saves.

## Layout

| Folder | What it is |
|---|---|
| [frontend/](frontend/) | React + Vite app: the whole viewer. `src/core/` is plain JavaScript (parsing, volume, panoramic, alignment, STL) with unit tests |
| [backend/](backend/) | Express + SQLite: stores only the cases a signed-in person chose to upload |
| [desktop/](desktop/) | Tauri 2 shell for Windows and macOS; [desktop/src-tauri/teeth-ai/](desktop/src-tauri/teeth-ai/) downloads and runs the optional tooth finder |
| [mobile/](mobile/) | Capacitor 6 shell for Android |
| [e2e/](e2e/) | Browser tests on invented data |
| [logo/](logo/) | Logo source |

## Develop

Node 22 or newer.

```bash
npm ci --prefix frontend
npm run dev --prefix frontend          # the viewer; no server needed

# optional: the sync server on :3912, which the dev server proxies /api to
npm ci --prefix backend
PORT=3912 JWT_SECRET=dev-only npm start --prefix backend
```

Tests:

```bash
npm test --prefix frontend
npm test --prefix backend
npm run build --prefix frontend && npm ci --prefix e2e && npm test --prefix e2e && npm run sync --prefix e2e

# the tooth finder (needs Rust); add "-- --ignored" for the real 300 MB download and a run
cd desktop/src-tauri && cargo test -p voxa-teeth --release
```

Desktop and Android builds carry their own copy of the interface:

```bash
npm ci --prefix desktop && npm run build --prefix desktop       # needs Rust

npm ci --prefix mobile                                           # needs JDK 17+ and the Android SDK
cd frontend && VITE_API_URL=https://your-server:4012 npm run build -- --outDir ../mobile/www --emptyOutDir
cd ../mobile && npx cap sync android && cd android && ./gradlew assembleDebug
```

## Run the server

Only needed for sign-in, backup, sync and the web version. It expects the shared login service `quarc-auth` (part of Quarc Store) on the Docker network `quarcnet-shared`, and a Tailscale certificate in `/var/lib/tailscale/certs`.

```bash
cp .env.example .env      # set JWT_SECRET to the SAME value as quarc-auth
bash deploy.sh            # build and start; the web app is on port 4012
bash check.sh             # verify the running system
bash backup.sh            # database + uploaded files; restore.sh brings them back
```

Uploaded files are patient records: keep the server inside your own network (Tailscale), and protect the backups the same way as the originals. Files are stored on the server as they are, not encrypted by Voxa.

The server address built into the apps is set in [desktop/scripts/build-web.mjs](desktop/scripts/build-web.mjs) and [.github/workflows/release.yml](.github/workflows/release.yml) (and the allowed hosts in [desktop/src-tauri/capabilities/default.json](desktop/src-tauri/capabilities/default.json)).

## Release

Push a tag `vMAJOR.MINOR.PATCH`. GitHub Actions builds the Windows installer, both macOS images and the signed APK, and publishes one release. The Android job needs the repository secrets `KEYSTORE_BASE64` and `KEYSTORE_PASSWORD` (key alias `voxa`). Keep the keystore safe: Android only accepts updates signed with the same key.

The macOS app is not signed with an Apple certificate, so macOS warns on first start (System Settings → Privacy & Security → Open Anyway).

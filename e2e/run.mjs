// End-to-end test in a real Chrome, on an invented case.
//   npm run build --prefix ../frontend
//   npm run phantom            (and pack out/phantom/"Fantom Vaka" as out/fantom.rar or .zip)
//   npm test
// Set CHROME_PATH when Chrome is somewhere unusual.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { zipSync } from '../frontend/node_modules/fflate/esm/index.mjs';
import { startServer } from './server.mjs';
import { makePhantom, scanToPatient, TEETH } from './make-phantom.mjs';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const OUT = join(HERE, 'out');
const SHOTS = join(OUT, 'shots');
const DOWNLOADS = join(OUT, 'downloads');
const PORT = Number(process.env.E2E_PORT || 5190);
const CHROME =
  process.env.CHROME_PATH ||
  ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));

// ---- the case --------------------------------------------------------------

function packPhantom() {
  rmSync(join(OUT, 'phantom'), { recursive: true, force: true });
  const root = makePhantom(join(OUT, 'phantom'));
  const rar = join(OUT, 'fantom.rar');
  if (existsSync(rar)) return rar; // packed with WinRAR beforehand
  const files = {};
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else files[relative(join(OUT, 'phantom'), path).replaceAll('\\', '/')] = new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  const zip = join(OUT, 'fantom.zip');
  writeFileSync(zip, zipSync(files, { level: 1 }));
  return zip;
}

// ---- helpers ---------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let steps = 0;
const step = (name) => console.log(`  ${++steps}. ${name}`);

function helpers(page) {
  const wait = (selector, timeout = 60000) => page.waitForSelector(selector, { timeout });
  const click = async (selector) => {
    await wait(selector);
    await page.click(selector);
  };
  const clickText = async (selector, text) => {
    await wait(selector);
    const found = await page.evaluate(
      (sel, wanted) => {
        const el = [...document.querySelectorAll(sel)].find((e) => e.textContent.includes(wanted));
        el?.click();
        return !!el;
      },
      selector,
      text
    );
    assert.ok(found, `no ${selector} containing "${text}"`);
  };
  const text = (selector) => page.$eval(selector, (el) => el.textContent);
  const attr = (selector, name) => page.$eval(selector, (el, n) => el.getAttribute(n), name);
  const shot = async (name) => {
    await sleep(500);
    await page.screenshot({ path: join(SHOTS, `${name}.png`) });
  };
  const box = async (selector) => (await wait(selector)).boundingBox();
  const drag = async (from, to) => {
    await page.mouse.move(...from);
    await page.mouse.down();
    await page.mouse.move(...to, { steps: 5 });
    await page.mouse.up();
  };
  const openFile = async (path) => {
    const [chooser] = await Promise.all([page.waitForFileChooser(), click('[data-testid=open-files]')]);
    await chooser.accept([path]);
  };
  /** Reads the cases the app has stored. */
  const stored = () =>
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const open = indexedDB.open('voxa');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const db = open.result;
            const tx = db.transaction(['cases', 'files'], 'readonly');
            const cases = tx.objectStore('cases').getAll();
            const files = tx.objectStore('files').count();
            tx.oncomplete = () => {
              db.close();
              resolve({ cases: cases.result.map((c) => ({ ...c, thumb: !!c.thumb, infos: Object.keys(c.infos).length })), files: files.result });
            };
          };
        })
    );
  return { wait, click, clickText, text, attr, shot, box, drag, openFile, stored };
}

// Canvas placement maths of a slice view that has not been zoomed.
function fitted(box, widthMm, heightMm) {
  const scale = Math.min(box.width / widthMm, box.height / heightMm);
  const left = box.x + (box.width - widthMm * scale) / 2;
  const top = box.y + (box.height - heightMm * scale) / 2;
  return { scale, at: (xMm, yMm) => [left + xMm * scale, top + yMm * scale] };
}

const apply = (m, p) => [0, 1, 2].map((i) => m[i] * p[0] + m[4 + i] * p[1] + m[8 + i] * p[2] + m[12 + i]);
const unapply = (m, p) => {
  const d = [p[0] - m[12], p[1] - m[13], p[2] - m[14]];
  return [0, 1, 2].map((i) => m[i * 4] * d[0] + m[i * 4 + 1] * d[1] + m[i * 4 + 2] * d[2]);
};

// ---- the run ---------------------------------------------------------------

async function main() {
  mkdirSync(SHOTS, { recursive: true });
  rmSync(DOWNLOADS, { recursive: true, force: true });
  mkdirSync(DOWNLOADS, { recursive: true });
  const archive = packPhantom();
  const server = await startServer({ port: PORT });
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', ...(process.platform === 'win32' ? ['--use-angle=d3d11'] : []), ...(process.env.CI ? ['--no-sandbox'] : [])],
    defaultViewport: { width: 1400, height: 880 },
    protocolTimeout: 300000,
  });
  const errors = [];
  const watch = (page) => {
    page.on('pageerror', (e) => errors.push(`page: ${e.message}`));
    page.on('console', (m) => {
      // Signed out, the session check is answered with 401 on purpose.
      if (m.type() === 'error' && !/401/.test(m.text())) errors.push(`console: ${m.text()}`);
    });
  };

  try {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    watch(page);
    const cdp = await browser.target().createCDPSession();
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, browserContextId: context.id });
    const h = helpers(page);

    step('empty library, in Turkish');
    await page.goto(server.url, { waitUntil: 'networkidle0' });
    await h.wait('[data-testid=open-files]');
    assert.match(await h.text('[data-testid=open-files]'), /Dosya veya arşiv aç/);
    await h.shot('01-library-empty');

    step('open the archive and keep it on this device');
    await h.openFile(archive);
    await h.wait('[role=dialog] button[type=submit]');
    const found = await h.text('[role=dialog]');
    for (const part of ['140 kesit', 'ust-cene.stl', '12 görüntü', 'FANTOM']) assert.ok(found.includes(part) || (await page.$eval('[role=dialog] input', (i) => i.value)).includes(part), `import dialog lacks ${part}`);
    await h.shot('02-import');
    await h.click('[role=dialog] button[type=submit]');

    step('four views of the CT');
    await h.wait('[data-testid=volume-view]');
    await h.wait('[data-testid=pane3d][data-ready=true]');
    await sleep(500);
    await h.shot('03-quad');
    assert.equal(await h.attr('[data-pane=axial] [data-plane]', 'data-slice'), '70');

    step('wheel scrolls, clicking moves the crosshair');
    const axialBox = await h.box('[data-pane=axial] canvas');
    await page.mouse.move(axialBox.x + 40, axialBox.y + axialBox.height / 2);
    await page.mouse.wheel({ deltaY: 120 });
    await page.mouse.wheel({ deltaY: 120 });
    await sleep(300);
    assert.equal(await h.attr('[data-pane=axial] [data-plane]', 'data-slice'), '72');
    const axial = fitted(axialBox, 100, 100);
    await page.mouse.click(...axial.at(30.25, 60.25));
    await sleep(300);
    assert.equal(await h.attr('[data-pane=sagittal] [data-plane]', 'data-slice'), '60');
    assert.equal(await h.attr('[data-pane=coronal] [data-plane]', 'data-slice'), '120');

    step('measure a distance and an angle');
    await h.click('[data-testid=tool-distance]');
    await h.drag(axial.at(30, 50), axial.at(70, 50));
    await h.wait('[data-testid=measurement-row]');
    const length = Number(/([\d.,]+)\s*mm/.exec(await h.text('[data-testid=measurement-row]'))[1].replace(',', '.'));
    assert.ok(Math.abs(length - 40) < 0.7, `measured ${length} mm instead of 40`);
    await h.click('[data-testid=tool-angle]');
    for (const point of [axial.at(70, 40), axial.at(50, 40), axial.at(50, 20)]) await page.mouse.click(...point);
    await sleep(300);
    const rows = await page.$$eval('[data-testid=measurement-row]', (list) => list.map((e) => e.textContent));
    assert.equal(rows.length, 2);
    assert.match(rows[1], /(89|90|91)[.,]\d°/);
    await h.shot('04-measure');
    await h.click('[data-testid=tool-navigate]');

    step('window presets, slab and DICOM tags');
    await h.click('[data-testid=window-menu]');
    await h.clickText('[role=menuitem]', 'Kemik');
    await h.click('[data-testid=slab-menu]');
    await h.clickText('[role=menuitem]', '10 mm');
    await h.shot('05-bone-slab');
    await h.click('[data-testid=reset]');
    await h.click('[data-testid=tags-button]');
    await h.wait('[data-testid=tags] tr');
    assert.match(await h.text('[data-testid=tags]'), /Patient Name.*DENEME\^FANTOM/);
    await page.keyboard.press('Escape');

    step('single 3D view: presets and cut-away');
    await h.click('[data-testid=layout-3d]');
    await h.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
    await h.shot('06-3d-bone');
    await page.select('[data-pane="3d"] select', 'volume');
    await h.shot('07-3d-volume');
    await page.select('[data-pane="3d"] select', 'mip');
    await h.shot('08-3d-mip');
    await page.select('[data-pane="3d"] select', 'teeth');
    await h.shot('09-3d-teeth');

    step('dental panoramic and cross-sections');
    await h.click('[data-testid=layout-pano]');
    await h.wait('[data-testid=pano-image] canvas');
    await h.wait('[data-testid=cross-section]');
    assert.equal((await page.$$('[data-testid=cross-section]')).length, 5);
    await h.shot('10-pano');
    await h.click('[data-testid=layout-quad]');

    step('2D series: ultrasound clip and X-ray');
    await h.clickText('[data-testid=series-row]', 'ultrason');
    await h.wait('[data-testid=stack-pane][data-ready=true]');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await h.wait('[data-testid=stack-pane][data-ready=true]');
    assert.equal(await page.$eval('[data-testid=stack-pane] input[type=range]', (i) => i.value), '2');
    await h.shot('11-ultrasound');
    await h.clickText('[data-testid=series-row]', 'grafi');
    await h.wait('[data-testid=stack-pane][data-ready=true]');
    await h.shot('12-xray');

    step('documents: PDF, picture, scanner file');
    await h.clickText('[data-testid=document-row]', 'rapor.pdf');
    await h.wait('[data-testid=pdf-view][data-pages="1"]');
    await sleep(800);
    await h.shot('13-pdf');
    await h.clickText('[data-testid=document-row]', 'foto.png');
    await h.wait('[data-testid=image-view][data-ready=true]');
    await h.clickText('[data-testid=document-row]', 'bilgi.json');
    await h.wait('[data-testid=text-view]');
    assert.match(await h.text('[data-testid=text-view]'), /phantom/);

    step('the surface scan on its own');
    await h.clickText('[data-testid=model-row]', 'ust-cene.stl');
    await h.wait('[data-testid=pane3d][data-ready=true]');
    await h.shot('14-stl');

    step('the ruler on a scan: each measurement can be deleted, and reset restores the view');
    const truth = scanToPatient();
    const cusps = [1, 7, 12].map((n) => [TEETH[n].x + 0.5, TEETH[n].y, -12 + TEETH[n].height / 2 - 0.1]);
    const tips = cusps.map((cusp) => unapply(truth, cusp));
    const onScan = (point) =>
      page.evaluate((target) => {
        const scene = document.querySelector('[data-testid=pane3d] > div').voxaScene;
        const rect = scene.element.getBoundingClientRect();
        const [x, y] = scene.project(target);
        return [rect.left + x, rect.top + y];
      }, point);
    const labels = () => page.$$eval('[data-testid=measurement-label]', (list) => list.map((e) => e.textContent));
    const apart = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));
    await h.click('[data-testid=tool-distance]');
    for (const tip of [tips[0], tips[1], tips[1], tips[2]]) {
      await page.mouse.click(...(await onScan(tip)));
      await sleep(150);
    }
    // Sorted: the labels are not necessarily in the order they were made.
    const ascending = (list) => list.sort((a, b) => a - b);
    const shown = ascending((await labels()).map((s) => Number(/[\d.,]+/.exec(s)[0].replace(',', '.'))));
    const real = ascending([apart(tips[0], tips[1]), apart(tips[1], tips[2])]);
    assert.equal(shown.length, 2);
    assert.ok(shown.every((value, i) => Math.abs(value - real[i]) < 1.5), `measured ${shown} mm on the scan`);
    await h.shot('14b-stl-ruler');
    for (const left of [1, 0]) {
      await h.click('[data-testid=measurement-label] button');
      await sleep(200);
      assert.equal((await labels()).length, left);
    }
    assert.equal((await page.$$('[data-testid=measurement-row]')).length, 2); // the two on the CT stay

    await h.click('[data-testid=tool-navigate]');
    const home = await onScan(tips[0]);
    const view = await h.box('[data-testid=pane3d]');
    const middle = [view.x + view.width / 2, view.y + view.height / 2];
    await h.drag(middle, [middle[0] + 160, middle[1] + 90]);
    await page.mouse.wheel({ deltaY: -400 });
    await sleep(500);
    assert.ok(apart(await onScan(tips[0]), home) > 20, 'turning did not move the view');
    await h.click('[data-testid=reset]');
    await sleep(500);
    const off = apart(await onScan(tips[0]), home);
    assert.ok(off < 1, `reset left the view ${off.toFixed(1)} px away`);

    step('place the scan on the CT by matching three points, then fine-tune');
    await h.click('[data-testid=align-button]');
    await h.wait('[data-testid=align] [data-testid=align-ct] [data-testid=pane3d][data-ready=true]');
    await h.wait('[data-testid=align] [data-testid=align-scan] [data-testid=pane3d][data-ready=true]');
    await sleep(600);
    const aim =(side, point, view) =>
      page.evaluate(
        async (selector, target, viewName) => {
          const holder = [...document.querySelectorAll(`${selector} [data-testid=pane3d] > div`)][0];
          const scene = holder.voxaScene;
          if (viewName) scene.setView(viewName);
          await new Promise((r) => setTimeout(r, 200));
          const rect = scene.element.getBoundingClientRect();
          const [x, y] = scene.project(target);
          return [rect.left + x, rect.top + y];
        },
        `[data-testid=${side}]`,
        point,
        view
      );
    for (const cusp of cusps) {
      await page.mouse.click(...(await aim('align-scan', unapply(truth, cusp), 'top')));
      await sleep(150);
      await page.mouse.click(...(await aim('align-ct', cusp, 'top')));
      await sleep(150);
    }
    await h.clickText('[data-testid=align] footer button', 'Hizala');
    await h.wait('[data-testid=align-error]');
    console.log(`     points: ${await h.text('[data-testid=align-error]')}`);
    await h.shot('15-align-points');
    await h.clickText('[data-testid=align] footer button', 'İnce ayar');
    await page.waitForFunction(() => /Yüzeyler/.test(document.querySelector('[data-testid=align-error]')?.textContent || ''), { timeout: 60000 });
    console.log(`     fine-tuned: ${await h.text('[data-testid=align-error]')}`);
    await h.clickText('[data-testid=align] footer button', 'Kaydet');
    await sleep(800);
    let data = await h.stored();
    const matrix = Object.values(data.cases[0].state.transforms)[0].matrix;
    const probes = TEETH.map((t) => [t.x, t.y, -12 + t.height / 2 - 1]);
    const worst = Math.max(...probes.map((p) => Math.hypot(...apply(matrix, unapply(truth, p)).map((v, i) => v - p[i]))));
    console.log(`     worst distance from the true position: ${worst.toFixed(3)} mm`);
    assert.ok(worst < 0.6, `scan placed ${worst} mm off`);

    step('the placed scan shows on the slices and in 3D');
    await h.wait('[data-testid=volume-view]');
    await h.click('[data-testid=layout-quad]');
    await h.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
    await sleep(800);
    await h.shot('16-aligned');

    step('save the CT surface as STL');
    await h.click('[data-testid=export-surface]');
    await h.clickText('[role=dialog] button', 'Oluştur ve kaydet');
    const started = Date.now();
    let exported = null;
    while (!exported && Date.now() - started < 120000) {
      await sleep(500);
      exported = readdirSync(DOWNLOADS).find((f) => f.endsWith('.stl'));
    }
    assert.ok(exported, 'no STL was downloaded');
    await sleep(1000);
    const stl = readFileSync(join(DOWNLOADS, exported));
    const triangles = stl.readUInt32LE(80);
    assert.equal(stl.length, 84 + triangles * 50);
    assert.ok(triangles > 10000, `${triangles} triangles`);

    step('everything is still there after a restart');
    await page.goto(server.url, { waitUntil: 'networkidle0' });
    await page.reload({ waitUntil: 'networkidle0' });
    await h.wait('[data-case]');
    assert.match(await h.text('[data-testid=case-title]'), /FANTOM DENEME/);
    await h.shot('17-library');
    data = await h.stored();
    assert.equal(data.cases.length, 1);
    assert.equal(data.cases[0].sync, 'local');
    assert.ok(data.cases[0].thumb, 'thumbnail');
    assert.equal(data.cases[0].state.annotations.filter((a) => !a.del).length, 2);
    await h.click('[data-case] button');
    await h.wait('[data-testid=measurement-row]');
    assert.equal((await page.$$('[data-testid=measurement-row]')).length, 2);

    step('hiding patient details, and English');
    await page.goto(`${server.url}#/`, { waitUntil: 'networkidle0' });
    await h.click('button[aria-label="Hasta bilgilerini gizle"]');
    assert.doesNotMatch(await h.text('[data-testid=case-title]'), /FANTOM/);
    await h.click('[data-case] button');
    await h.wait('[data-testid=volume-view]');
    assert.doesNotMatch(await page.$eval('body', (b) => b.innerText), /FANTOM DENEME|E2E-0001|01\.01\.1980/);
    await h.click('[data-testid=tags-button]');
    await h.wait('[data-testid=tags] tr');
    assert.doesNotMatch(await h.text('[data-testid=tags]'), /DENEME|E2E-0001/);
    await page.keyboard.press('Escape');
    await page.goto(`${server.url}#/settings`, { waitUntil: 'networkidle0' });
    await h.clickText('button', 'English');
    await h.click('button[aria-label="Hide patient details"]');
    await h.shot('18-settings-en');
    await page.goto(`${server.url}#/`, { waitUntil: 'networkidle0' });
    assert.match(await h.text('[data-testid=open-files]'), /Open files or archive/);

    step('a view-only case leaves nothing behind');
    const before = (await h.stored()).files;
    await h.openFile(fileURLToPath(new URL('../frontend/test/fixtures/locked.rar', import.meta.url)));
    await h.wait('[role=dialog] input[type=password]');
    await page.type('[role=dialog] input[type=password]', 'voxa');
    await page.keyboard.press('Enter');
    await h.wait('[role=dialog] input[value=view]');
    await h.click('[role=dialog] label:has(input[value=view])');
    await h.click('[role=dialog] button[type=submit]');
    await h.wait('[data-testid=volume-view]');
    assert.equal((await h.stored()).files, before);
    await page.reload({ waitUntil: 'networkidle0' });
    await h.wait('[data-case]');
    assert.equal((await page.$$('[data-case]')).length, 1);

    step('signed out, no request about any case ever left the device');
    assert.deepEqual([...new Set(server.log)], ['GET /api/auth/me']);

    step('an installed app with no account sends nothing to any server');
    const installed = await browser.createBrowserContext();
    const app = await installed.newPage();
    watch(app);
    // As much of the Android shell as the page looks at.
    await app.evaluateOnNewDocument(() => {
      window.Capacitor = { isNativePlatform: () => true, Plugins: {}, convertFileSrc: (path) => path };
    });
    const a = helpers(app);
    server.log.length = 0;
    await app.goto(server.url, { waitUntil: 'networkidle0' });
    await a.openFile(archive);
    await a.click('[role=dialog] button[type=submit]');
    await a.wait('[data-testid=volume-view]');
    await app.reload({ waitUntil: 'networkidle0' });
    await a.wait('[data-testid=volume-view]');
    await app.goto(`${server.url}#/`, { waitUntil: 'networkidle0' });
    await a.wait('[data-case]');
    assert.deepEqual(server.log, []);

    step('with no server to be reached, signing in says so and everything else carries on');
    const complaintsBefore = errors.length;
    await app.setRequestInterception(true);
    app.on('request', (req) => (new URL(req.url()).pathname.startsWith('/api/') ? req.abort() : req.continue()));
    await app.goto(`${server.url}#/login`, { waitUntil: 'networkidle0' });
    await a.wait('input[type=password]');
    await app.type('input[autocomplete=username]', 'deneme');
    await app.type('input[type=password]', 'dogru');
    await a.click('button[type=submit]');
    await app.waitForFunction(() => document.body.textContent.includes('Sunucuya ulaşılamıyor'), { timeout: 30000 });
    await a.shot('24-no-server');
    await a.clickText('button', 'Giriş yapmadan devam et');
    await a.click('[data-case] button');
    await a.wait('[data-testid=volume-view]');
    // The one expected complaint is the browser's own, about the request we cut.
    errors.splice(complaintsBefore, errors.length - complaintsBefore, ...errors.slice(complaintsBefore).filter((e) => !/ERR_FAILED|Failed to load resource/.test(e)));
    await installed.close();

    step('phone layout');
    const phone = await context.newPage();
    watch(phone);
    await phone.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const p = helpers(phone);
    await phone.goto(server.url, { waitUntil: 'networkidle0' });
    await p.shot('19-phone-library');
    await p.click('[data-case] button');
    await p.wait('[data-testid=volume-view]');
    await p.shot('20-phone-axial');
    // Dragging a finger up and down scrolls through the slices.
    const area = await p.box('[data-pane=axial] canvas');
    const touch = await phone.touchscreen.touchStart(area.x + area.width / 2, area.y + area.height / 2);
    for (let i = 1; i <= 10; i++) await touch.move(area.x + area.width / 2, area.y + area.height / 2 + i * 6);
    await touch.end();
    await sleep(300);
    assert.notEqual(await p.attr('[data-pane=axial] [data-plane]', 'data-slice'), '70');
    await p.click('[data-testid=layout-3d]');
    await p.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
    await p.shot('21-phone-3d');
    await p.click('[data-testid=layout-pano]');
    await p.wait('[data-testid=cross-section]');
    await p.shot('22-phone-pano');
    await p.click('[data-testid=panel-button]');
    await p.wait('[data-testid=side-panel]');
    await p.shot('23-phone-panel');

    step('the eraser deletes all measurements, after asking');
    await phone.reload({ waitUntil: 'networkidle0' });
    await p.wait('[data-testid=volume-view]');
    await p.click('[data-testid=clear-measurements]');
    await p.click('[role=dialog] button[type=submit]');
    await phone.waitForFunction(() => !document.querySelector('[data-testid=clear-measurements]'), { timeout: 10000 });
    await sleep(500);
    assert.equal((await p.stored()).cases[0].state.annotations.filter((a) => !a.del).length, 0);

    assert.deepEqual(errors, []);
    console.log(`\nall ${steps} steps passed — screenshots in ${SHOTS}`);
  } catch (err) {
    const open = await browser.pages();
    await open[open.length - 1]?.screenshot({ path: join(SHOTS, 'failure.png') }).catch(() => {});
    throw err;
  } finally {
    if (errors.length) console.log(errors.slice(0, 10).join('\n'));
    await browser.close();
    server.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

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
import { makeJaw } from '../frontend/test/helpers/jaw.js';
import { writeStl } from '../frontend/src/core/stl.js';
import { dicomFile, imageElements } from '../frontend/test/helpers/dicom.js';
import { AT as HEAD, makeHead } from '../frontend/test/helpers/head.js';
import { ctOfJaw } from '../frontend/test/helpers/ct-of-jaw.js';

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

/** Two invented jaw scans, with the true width of every tooth. */
function packJaws() {
  const upper = makeJaw({ jaw: 'upper' });
  const lower = makeJaw({ jaw: 'lower' });
  const path = join(OUT, 'cene.zip');
  const files = {
    'Fantom Cene/ust-cene.stl': new Uint8Array(writeStl(upper.positions)),
    'Fantom Cene/alt-cene.stl': new Uint8Array(writeStl(lower.positions)),
  };
  writeFileSync(path, zipSync(files, { level: 1 }));
  return { path, upper, lower };
}

// ---- helpers ---------------------------------------------------------------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let steps = 0;
const step = (name) => console.log(`  ${++steps}. ${name}`);
// Controls on screen that say nothing of what they do, found on every screenshot.
const unnamed = [];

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
    // A button or box with only an icon needs a name: for screen readers, and as the
    // tooltip that explains it.
    const found = await page.evaluate(() => {
      const visible = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
      const named = (el) => {
        const by = (el.getAttribute('aria-labelledby') || '').split(' ').map((id) => document.getElementById(id)?.textContent || '');
        if ([el.getAttribute('aria-label'), el.getAttribute('title'), ...by].some((s) => s?.trim())) return true;
        if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') return !!el.textContent.trim();
        return [...(el.labels || [])].some((label) => label.textContent.trim());
      };
      return [...document.querySelectorAll('button, [role=button], select, input:not([type=hidden]), textarea')].filter((el) => visible(el) && !named(el)).map((el) => el.outerHTML.slice(0, 200));
    });
    for (const html of found) unnamed.push(`${name}: ${html}`);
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

// ---- tooth analysis --------------------------------------------------------

async function bolton(browser, server, watch) {
  const jaws = packJaws();
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page);
  const h = helpers(page);
  const cell = async (fdi) => (await h.text(`[data-testid=tooth-${fdi}]`)).slice(2);
  const ratio = async (id) => Number.parseFloat(await h.text(`[data-testid=bolton-${id}] [data-testid=bolton-ratio]`));
  const analysed = async () => {
    await h.wait('[data-testid=pane3d][data-ready=true]');
    await h.wait('[data-testid=jaw-count-upper]');
    await h.wait('[data-testid=jaw-count-lower]');
    await sleep(300);
  };
  const saved = async () => Object.entries((await h.stored()).cases[0].state.teeth || {});

  step('two jaw scans: the teeth are found and measured, and both Bolton ratios shown');
  await page.goto(server.url, { waitUntil: 'networkidle0' });
  await h.openFile(jaws.path);
  await h.click('[role=dialog] button[type=submit]');
  await analysed();
  let worst = 0;
  for (const jaw of [jaws.upper, jaws.lower]) {
    for (const [fdi, width] of Object.entries(jaw.widths)) worst = Math.max(worst, Math.abs(Number(await cell(fdi)) - width));
  }
  console.log(`     worst tooth width error: ${worst.toFixed(2)} mm`);
  assert.ok(worst < 0.8, `a width is ${worst} mm off`);
  const sum = (jaw, last) => Object.entries(jaw.widths).filter(([fdi]) => fdi % 10 <= last).reduce((total, [, width]) => total + width, 0);
  for (const [id, last] of [['anterior', 3], ['overall', 6]]) {
    const truth = (sum(jaws.lower, last) / sum(jaws.upper, last)) * 100;
    const shown = await ratio(id);
    console.log(`     ${id}: ${shown} % (true ${truth.toFixed(1)} %)`);
    assert.ok(Math.abs(shown - truth) < 3, `${id} ratio ${shown} instead of ${truth}`);
  }
  assert.deepEqual(await saved(), [], 'nothing is saved until the person changes something');
  await h.shot('25-bolton');

  step('detailed colouring numbers every tooth');
  await h.click('[data-testid=colors-detailed]');
  // The two jaws lie over each other; seen from above, the lower teeth face the viewer.
  await h.wait('[data-testid=tooth-label-36]');
  assert.equal((await page.$$('[data-testid^=tooth-label-]')).length, 14);
  await h.click('[data-testid=jaw-show-upper]');
  await sleep(500);
  assert.equal((await page.$$('[data-testid^=tooth-label-]')).length, 14);
  assert.ok(await page.$('[data-testid=tooth-label-16]'));
  await h.shot('26-teeth-upper');
  await h.click('[data-testid=jaw-show-lower]');
  await sleep(500);
  await h.shot('27-teeth-lower');

  step('correcting a tooth by tapping its two ends');
  const before = Number(await cell(11));
  await h.click('[data-testid=tooth-11]');
  await h.click('[data-testid=tooth-place]');
  await h.wait('[data-testid=tooth-pick]');
  await sleep(600);
  // From the tip of tooth 11 to the tip of tooth 12.
  for (const fdi of [11, 12]) {
    const at = await page.evaluate((target) => {
      const scene = document.querySelector('[data-testid=pane3d] > div').voxaScene;
      const rect = scene.element.getBoundingClientRect();
      const [x, y] = scene.project(target);
      return [rect.left + x, rect.top + y];
    }, jaws.upper.centers[fdi]);
    await page.mouse.click(...at);
    await sleep(250);
  }
  await page.waitForFunction(() => !document.querySelector('[data-testid=tooth-pick]'), { timeout: 10000 });
  const [a, b] = [jaws.upper.centers[11], jaws.upper.centers[12]];
  const apart = Math.hypot(a[0] - b[0], a[1] - b[1]);
  const after = Number(await cell(11));
  assert.ok(Math.abs(after - apart) < 0.5, `tapped ${apart.toFixed(1)} mm apart, shows ${after} (was ${before})`);
  await sleep(500);
  assert.equal((await saved()).length, 1);
  await h.shot('28-tooth-corrected');
  await h.click('[data-testid=jaw-auto-upper]');
  await h.click('[role=dialog] button[type=submit]');
  await page.waitForFunction((value) => document.querySelector('[data-testid=tooth-11]').textContent.slice(2) === value, { timeout: 10000 }, before.toFixed(1));

  step('an end of a tooth is dragged: width and ratio follow, saved when let go, and undone');
  await h.click('[data-testid=tooth-11]');
  await h.wait('[data-testid=tooth-end-1]');
  await sleep(500);
  const shownWidth = async () => Number(/· ([\d.]+) mm/.exec(await h.text('[data-testid=tooth-current]'))[1]);
  const middleOf = async (id) => {
    const area = await h.box(`[data-testid=${id}]`);
    return [area.x + area.width / 2, area.y + area.height / 2];
  };
  const [from, to] = [await middleOf('tooth-end-0'), await middleOf('tooth-end-1')];
  const length = Math.hypot(to[0] - from[0], to[1] - from[1]);
  assert.ok(length > 120, `close up, the tooth should be large on screen: ${length.toFixed(0)} px`);
  const widthWas = await shownWidth();
  const ratioWas = await ratio('anterior');
  // Out along the line by a fifth of its length: the width grows by as much.
  const further = [to[0] + (to[0] - from[0]) * 0.2, to[1] + (to[1] - from[1]) * 0.2];
  await page.mouse.move(...to);
  await page.mouse.down();
  await page.mouse.move(...further, { steps: 8 });
  await sleep(300);
  const while_ = await shownWidth();
  assert.ok(Math.abs(while_ - widthWas * 1.2) < 0.4, `dragged a fifth further: ${widthWas} became ${while_}`);
  assert.ok((await ratio('anterior')) < ratioWas, 'a wider upper tooth lowers the ratio');
  assert.equal((await saved())[0][1].points, null, 'nothing is saved during the drag');
  await h.shot('28b-tooth-dragging');
  await page.mouse.up();
  await sleep(500);
  assert.ok((await saved())[0][1].points[11], 'saved once let go');
  assert.ok(Math.abs((await shownWidth()) - while_) < 0.011);
  assert.equal(Number(await cell(11)), Number(while_.toFixed(1)));
  await h.click('[data-testid=tooth-undo]');
  await sleep(500);
  assert.equal(await shownWidth(), widthWas);
  assert.equal((await saved())[0][1].points, null, 'undone back to the automatic teeth');
  assert.equal(await ratio('anterior'), ratioWas);

  step("the program's own measurement stays beside a changed one, and the table is saved");
  await h.click('[data-testid=tooth-11]');
  await h.wait('[data-testid=tooth-end-1]');
  await sleep(500);
  assert.equal(await page.$('[data-testid=tooth-own]'), null, 'nothing to compare before a change');
  const [start, end] = [await middleOf('tooth-end-0'), await middleOf('tooth-end-1')];
  await page.mouse.move(...end);
  await page.mouse.down();
  await page.mouse.move(end[0] + (end[0] - start[0]) * 0.2, end[1] + (end[1] - start[1]) * 0.2, { steps: 8 });
  await page.mouse.up();
  await sleep(500);
  const widened = await shownWidth();
  assert.ok((await h.text('[data-testid=tooth-own]')).includes(widthWas.toFixed(2)));
  await h.shot('28d-tooth-changed');
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, browserContextId: context.id });
  await h.click('[data-testid=bolton-save]');
  const table = join(DOWNLOADS, 'voxa-bolton.csv');
  for (let i = 0; i < 50 && !existsSync(table); i++) await sleep(100);
  const csv = readFileSync(table, 'utf8');
  assert.equal(csv.charCodeAt(0), 0xfeff, 'marked as UTF-8 for spreadsheets');
  assert.ok(csv.slice(1).startsWith('Diş (FDI);Genişlik (mm);'), csv.slice(0, 60));
  const rows = csv.split(/\r?\n/);
  const comma = (value) => value.toFixed(2).replace('.', ',');
  assert.equal(rows.find((line) => line.startsWith('11;')), `11;${comma(widened)};${comma(widthWas)};evet`);
  assert.equal(rows.filter((line) => /^\d\d;/.test(line)).length, 28);
  assert.match(csv, /tıbbi cihaz/);
  await h.click('[data-testid=tooth-restore]');
  await sleep(500);
  assert.equal(await page.$('[data-testid=tooth-own]'), null);
  assert.equal(await shownWidth(), widthWas);
  assert.equal((await saved())[0][1].points, null, 'and the jaw is automatic again');

  step('stepping from tooth to tooth');
  const current = async () => (await h.text('[data-testid=tooth-current]')).slice(0, 2);
  await h.click('[data-testid=tooth-next]');
  assert.equal(await current(), '21');
  await h.click('[data-testid=tooth-prev]');
  assert.equal(await current(), '11');
  await page.keyboard.press('ArrowLeft');
  await sleep(150);
  assert.equal(await current(), '12');
  await page.keyboard.press('ArrowRight');
  await sleep(150);
  assert.equal(await current(), '11');
  await page.keyboard.press('Escape');
  await sleep(150);
  assert.equal(await page.$('[data-testid=tooth-bar]'), null);
  assert.equal(await page.$('[data-testid=tooth-end-0]'), null);
  await h.click('[data-testid=check-teeth]');
  await sleep(500);
  assert.equal(await current(), '17', 'starts at one end of the upper jaw');
  await h.click('[data-testid=tooth-prev]');
  assert.equal(await current(), '47', 'and goes round to the lower jaw');
  await sleep(600);
  await h.shot('28c-tooth-by-tooth');
  await h.click('[data-testid=tooth-close]');
  await sleep(200);
  assert.equal(await page.$('[data-testid=tooth-bar]'), null);

  step('one tooth hidden from the picture; a wrong mark removed and the numbers closed up');
  const onScreen = () =>
    page.evaluate(() => {
      const scene = document.querySelector('[data-testid=pane3d] > div').voxaScene;
      return scene.triangles?.() ?? null;
    });
  await h.click('[data-testid=tooth-14]');
  await h.wait('[data-testid=tooth-bar]');
  await sleep(500);
  const whole = await onScreen();
  const was = await cell(14);
  await h.click('[data-testid=tooth-hide]');
  await sleep(600);
  assert.match(await h.text('[data-testid=tooth-current]'), /14 · gizli/);
  const less = await onScreen();
  assert.ok(less < whole, `${less} of ${whole} triangles drawn`);
  assert.equal(await cell(14), was, 'hiding a tooth changed its width');
  assert.equal(await page.$('[data-testid=tooth-label-14]'), null);
  await h.shot('28e-tooth-hidden');
  await h.click('[data-testid=teeth-unhide]');
  await sleep(600);
  assert.equal(await onScreen(), whole);

  const behind = await cell(15);
  await h.click('[data-testid=tooth-delete]');
  await sleep(300);
  assert.equal(await cell(14), '–');
  await h.click('[data-testid=tooth-close-gap]');
  await sleep(300);
  assert.equal(await cell(14), behind);
  await h.click('[data-testid=tooth-undo]');
  await sleep(300);
  assert.equal(await cell(14), '–');
  assert.equal(await cell(15), behind);
  // Back to the automatic teeth for what follows.
  await h.click('[data-testid=jaw-auto-upper]');
  await h.click('[role=dialog] button[type=submit]');
  await sleep(300);
  assert.equal((await saved())[0][1].points, null);

  step('renumbering, removing a tooth, and that it is remembered');
  await h.click('[data-testid=tooth-17]');
  await h.click('[data-testid=renumber-up]');
  await sleep(200);
  assert.equal(await cell(17), '–');
  assert.notEqual(await cell(18), '–');
  await h.click('[data-testid=renumber-down]');
  await sleep(200);
  assert.equal(await cell(18), '–');
  await h.click('[data-testid=tooth-16]');
  await h.click('[data-testid=tooth-remove]');
  await sleep(200);
  assert.match(await h.text('[data-testid=bolton-overall]'), /16/);
  assert.ok(Number.isNaN(await ratio('overall')));
  assert.ok(await ratio('anterior'), 'the front teeth are still complete');
  await sleep(500);
  await page.reload({ waitUntil: 'networkidle0' });
  await analysed();
  assert.equal(await cell(16), '–');
  assert.match(await h.text('[data-testid=jaw-count-upper]'), /13 diş.*elle düzeltildi/);

  step('with one jaw only, the ratios ask for both scans');
  await page.select('[data-testid=jaw-file-lower]', '');
  await h.wait('[data-testid=bolton-need]');
  assert.equal(await page.$('[data-testid=bolton-overall]'), null);
  const options = await page.$$eval('[data-testid=jaw-file-lower] option', (list) => list.map((o) => o.value));
  await page.select('[data-testid=jaw-file-lower]', options.find((value) => value.endsWith('alt-cene.stl')));
  await h.wait('[data-testid=bolton-anterior]');

  step('tooth analysis on a phone');
  const phone = await context.newPage();
  watch(phone);
  await phone.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  const p = helpers(phone);
  await phone.goto(server.url, { waitUntil: 'networkidle0' });
  await p.click('[data-case] button');
  await p.wait('[data-testid=pane3d][data-ready=true]');
  assert.equal(await phone.$('[data-testid=side-panel]'), null);
  await p.click('[data-testid=colors-detailed]');
  await p.wait('[data-testid=tooth-label-31]');
  await p.shot('29-phone-teeth');
  await p.click('[data-testid=bolton-button]');
  await p.wait('[data-testid=jaw-count-lower]');
  await p.shot('30-phone-bolton');
  await p.click('[data-testid=tooth-31]');
  await p.click('[data-testid=tooth-place]');
  await p.wait('[data-testid=tooth-pick]');
  await phone.waitForFunction(() => !document.querySelector('[data-testid=side-panel]'), { timeout: 5000 });
  await p.shot('31-phone-pick');
  await p.click('[data-testid=tooth-pick] button');
  await p.wait('[data-testid=side-panel]');

  step('on a phone, an end of a tooth is dragged with a finger');
  await p.click('[data-testid=check-teeth]');
  await phone.waitForFunction(() => !document.querySelector('[data-testid=side-panel]'), { timeout: 5000 });
  await p.wait('[data-testid=tooth-end-1]');
  await sleep(600);
  const bar = await p.box('[data-testid=tooth-bar]');
  assert.ok(bar.x >= 0 && bar.x + bar.width <= 390 && bar.y + bar.height <= 780, `the tooth bar fits the screen: ${JSON.stringify(bar)}`);
  const width = async () => Number(/· ([\d.]+) mm/.exec(await p.text('[data-testid=tooth-current]'))[1]);
  const spot = async (id) => {
    const area = await p.box(`[data-testid=${id}]`);
    return [area.x + area.width / 2, area.y + area.height / 2];
  };
  const [one, two] = [await spot('tooth-end-0'), await spot('tooth-end-1')];
  const first = await width();
  const out = (share) => [two[0] + (two[0] - one[0]) * share, two[1] + (two[1] - one[1]) * share];
  await phone.touchscreen.touchStart(...two);
  for (const share of [0.05, 0.1, 0.15]) await phone.touchscreen.touchMove(...out(share));
  await phone.touchscreen.touchEnd();
  await sleep(500);
  const wider = await width();
  assert.ok(wider > first * 1.08 && wider < first * 1.22, `dragged 15 % further: ${first} became ${wider}`);
  await p.shot('31b-phone-drag');
  await p.click('[data-testid=tooth-undo]');
  await sleep(300);
  assert.equal(await width(), first);

  step('on a phone, two fingers move and zoom the 3D view exactly as the fingers do');
  const where = (point) =>
    phone.evaluate((target) => {
      const scene = document.querySelector('[data-testid=pane3d] > div').voxaScene;
      const rect = scene.element.getBoundingClientRect();
      const [x, y] = scene.project(target);
      return [rect.left + x, rect.top + y];
    }, point);
  const paneBox = await p.box('[data-testid=pane3d]');
  const fingerAt = [paneBox.x + paneBox.width * 0.3, paneBox.y + paneBox.height * 0.25];
  const fingerMarks = [[0, 0, 0], [25, 0, 0], [0, 25, 0]];
  const markSpots = () => Promise.all(fingerMarks.map(where));
  const twoFingers = async (starts, moves) => {
    const touches = [];
    for (const at of starts) touches.push(await phone.touchscreen.touchStart(...at));
    for (const to of moves) {
      for (const [n, touch] of touches.entries()) await touch.move(...to(starts[n]));
    }
    for (const touch of touches) await touch.end();
    await sleep(300);
  };
  const fingerStarts = [[fingerAt[0] - 50, fingerAt[1]], [fingerAt[0] + 50, fingerAt[1]]];
  const spotsBefore = await markSpots();
  // The fingers start 100 px apart and end 200 px apart: everything is twice as big about their middle.
  await twoFingers(fingerStarts, [0.25, 0.5].map((share) => ([x, y]) => [x + (x < fingerAt[0] ? -1 : 1) * 100 * share, y]));
  const spotsGrown = await markSpots();
  fingerMarks.forEach((_, n) => {
    const want = [fingerAt[0] + 2 * (spotsBefore[n][0] - fingerAt[0]), fingerAt[1] + 2 * (spotsBefore[n][1] - fingerAt[1])];
    assert.ok(Math.abs(spotsGrown[n][0] - want[0]) < 2.5 && Math.abs(spotsGrown[n][1] - want[1]) < 2.5, `spreading two fingers: mark ${n} is at ${spotsGrown[n].map((v) => v.toFixed(1))}, wanted ${want.map((v) => v.toFixed(1))}`);
  });
  await twoFingers(fingerStarts, [0.5, 1].map((share) => ([x, y]) => [x + 40 * share, y + 30 * share]));
  const spotsSlid = await markSpots();
  fingerMarks.forEach((_, n) => {
    const went = [spotsSlid[n][0] - spotsGrown[n][0], spotsSlid[n][1] - spotsGrown[n][1]];
    assert.ok(Math.abs(went[0] - 40) < 2.5 && Math.abs(went[1] - 30) < 2.5, `sliding two fingers: mark ${n} went ${went.map((v) => v.toFixed(1))}`);
  });
  await context.close();
}

// ---- jaw separation --------------------------------------------------------

/** An invented volume as a DICOM series in a ZIP. */
function packVolume(volume, { archive, folder, description, uid }) {
  const [nx, ny, nz] = volume.dims;
  const files = {};
  for (let k = 0; k < nz; k++) {
    const at = volume.voxelToWorld([0, 0, k]).map((v) => Number(v.toFixed(4)));
    files[`${folder}/CT${String(k + 1).padStart(4, '0')}.dcm`] = new Uint8Array(
      dicomFile(
        imageElements({
          rows: ny,
          columns: nx,
          pixels: volume.data.slice(k * nx * ny, (k + 1) * nx * ny),
          signed: true,
          extra: [
            ['00100010', 'PN', 'DENEME^CENE'],
            ['0008103E', 'LO', description],
            ['0020000D', 'UI', `1.2.826.0.${uid}.1`],
            ['0020000E', 'UI', `1.2.826.0.${uid}.2`],
            ['00200013', 'IS', k + 1],
            ['00200032', 'DS', at],
            ['00200037', 'DS', [1, 0, 0, 0, 1, 0]],
            ['00280030', 'DS', [volume.spacing[1], volume.spacing[0]]],
            ['00281052', 'DS', 0],
            ['00281053', 'DS', 1],
          ],
        })
      )
    );
  }
  const path = join(OUT, archive);
  writeFileSync(path, zipSync(files, { level: 1 }));
  return path;
}

/** The invented two-jaw head as a DICOM series. */
const packHead = () => packVolume(makeHead(), { archive: 'kafa.zip', folder: 'Fantom Kafa', description: 'Fantom iki cene', uid: 2 });

// ---- a scan added to a CT, placed by itself and compared ---------------------

/** A scan as a scanner might save it: turned over and far away. */
const elsewhere = ([x, y, z]) => [y + 55, z * 0.866 - x * 0.5 - 20, z * 0.5 + x * 0.866 + 80];

function ballStl() {
  const at = (i, j) => [10 * Math.sin((Math.PI * i) / 20) * Math.cos((Math.PI * j) / 15), 10 * Math.sin((Math.PI * i) / 20) * Math.sin((Math.PI * j) / 15), 10 * Math.cos((Math.PI * i) / 20)];
  const out = [];
  for (let i = 0; i < 20; i++) for (let j = 0; j < 30; j++) out.push(...at(i, j), ...at(i + 1, j), ...at(i + 1, j + 1), ...at(i, j), ...at(i + 1, j + 1), ...at(i, j + 1));
  return writeStl(Float32Array.from(out));
}

async function scanOnCt(browser, server, watch) {
  const jaw = makeJaw({ jaw: 'upper' });
  const archive = packVolume(ctOfJaw(jaw.positions, 'upper'), { archive: 'tek-cene.zip', folder: 'Fantom Tek Cene', description: 'Fantom ust cene', uid: 3 });
  const turned = new Float32Array(jaw.positions.length);
  for (let i = 0; i < turned.length; i += 3) turned.set(elsewhere(jaw.positions.subarray(i, i + 3)), i);
  const scan = join(OUT, 'ust-cene.stl');
  writeFileSync(scan, Buffer.from(writeStl(turned)));
  const ball = join(OUT, 'top.stl');
  writeFileSync(ball, Buffer.from(ballStl()));

  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page);
  await page.evaluateOnNewDocument(fakeToothFinder);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('fake-teeth', '1');
    window.aiOneJaw = 'upper';
  });
  const h = helpers(page);
  const addStl = async (path, rows) => {
    const [chooser] = await Promise.all([page.waitForFileChooser(), h.click('[data-testid=add-model]')]);
    await chooser.accept([path]);
    await page.waitForFunction((n) => document.querySelectorAll('[data-testid=model-row]').length === n, { timeout: 30000 }, rows);
  };
  const auto = async (button) => {
    await h.wait('[data-testid=align]');
    await page.waitForSelector(`${button}:not([disabled])`, { timeout: 30000 });
    await h.click(button);
    await page.waitForSelector('[data-testid=align-auto], [data-testid=align-failed]', { timeout: 120000 });
  };

  step('an STL is added to a CT that came without one');
  await page.goto(server.url, { waitUntil: 'networkidle0' });
  await h.openFile(archive);
  await h.click('[role=dialog] button[type=submit]');
  await h.wait('[data-testid=volume-view]');
  assert.equal(await page.$('[data-testid=model-row]'), null);
  const before = await h.stored();
  await addStl(scan, 1);
  const after = await h.stored();
  assert.equal(after.files, before.files + 1);
  assert.equal(after.cases[0].summary.meshes.length, 1);
  assert.match(after.cases[0].manifest.at(-1).path, /^added\/[^/]+\/ust-cene\.stl$/);

  step('the scan is placed by itself, and nothing is saved before Save');
  await h.click('[data-testid=align-button]');
  await auto('[data-testid=align-auto-button]');
  assert.ok(await page.$('[data-testid=align-auto]'), await h.text('[data-testid=align]'));
  assert.equal(await h.attr('[data-testid=align-auto]', 'data-weak'), 'false');
  console.log(`     ${await h.text('[data-testid=align-auto]')}`);
  await sleep(700);
  await h.shot('50-auto-place');
  assert.deepEqual((await h.stored()).cases[0].state.transforms, {});
  await h.clickText('[data-testid=align] footer button', 'Kaydet');
  await sleep(800);
  const matrix = Object.values((await h.stored()).cases[0].state.transforms)[0].matrix;
  let worst = 0;
  for (let i = 0; i < turned.length; i += 3 * 977) {
    const p = apply(matrix, [turned[i], turned[i + 1], turned[i + 2]]);
    worst = Math.max(worst, Math.hypot(...p.map((v, a) => v - jaw.positions[i + a])));
  }
  console.log(`     worst distance from the true position: ${worst.toFixed(3)} mm`);
  assert.ok(worst < 0.5, `scan placed ${worst} mm off`);

  step('an STL without teeth is not placed, and says why');
  await addStl(ball, 2);
  await page.$$eval('[data-testid=model-row]', (rows) => rows.find((r) => r.textContent.includes('top.stl')).parentElement.querySelector('[data-testid=align-button]').click());
  await auto('[data-testid=align-auto-button]');
  assert.match(await h.text('[data-testid=align-failed]'), /diş kronları bulunamadı/);
  await h.click('[data-testid=align] header button');

  step('the placed scan is compared with the found teeth');
  await h.wait('[data-testid=volume-view]');
  await h.click('[data-testid=layout-3d]');
  await h.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
  await h.click('[data-testid=ai-button]');
  await h.click('[data-testid=ai-run]');
  await h.wait('[data-testid=ai-panel][data-status=done]');
  await h.click('[data-testid=compare-run]');
  await page.waitForSelector('[data-testid=compare-panel][data-status=done], [data-testid=compare-panel][data-status=failed]', { timeout: 120000 });
  assert.equal(await h.attr('[data-testid=compare-panel]', 'data-status'), 'done', await h.text('[data-testid=compare-panel]'));
  console.log(`     ${await h.text('[data-testid=compare-all]')}`);
  const rows = await page.$$eval('[data-testid^=compare-tooth-]', (list) => list.map((row) => [...row.children].map((c) => c.textContent)));
  assert.ok(rows.length >= 8, `${rows.length} teeth compared`);
  // The stand-in draws what is dense in this CT, so the scan lies on it or just outside.
  const typical = rows.map((row) => Number(row[2])).sort((a, b) => a - b);
  assert.ok(typical[typical.length >> 1] < 0.35, `typical differences ${typical}`);
  await sleep(700);
  await h.shot('51-compare');

  step('the comparison saves as a table');
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DOWNLOADS, browserContextId: context.id });
  await h.click('[data-testid=compare-save]');
  const table = join(DOWNLOADS, 'voxa-compare.csv');
  for (let i = 0; i < 50 && !existsSync(table); i++) await sleep(100);
  const csv = readFileSync(table, 'utf8');
  assert.equal(csv.charCodeAt(0), 0xfeff, 'marked as UTF-8 for spreadsheets');
  const lines = csv.slice(1).split('\r\n');
  assert.equal(lines[0], 'Çene;Diş;Fark (mm);Tipik (mm);≤ 0,25 mm (%)');
  // The same figures as on screen, with the signs and decimals a spreadsheet reads as numbers.
  const plain = (value) => value.replace('−', '-').replace('+', '').replace('.', ',').replace('%', '');
  assert.deepEqual(
    lines.filter((line) => /^Üst çene;\d\d;/.test(line)),
    rows.map((row) => ['Üst çene', ...row.map(plain)].join(';'))
  );
  assert.ok(lines.some((line) => line.startsWith('Üst çene;Tüm kronlar;')), 'a line for the whole jaw');
  assert.match(csv, /tıbbi cihaz/);

  step('the comparison panel folds to what is needed to read the colours');
  await h.click('[data-testid=panel-fold]');
  assert.equal((await page.$$('[data-testid^=compare-tooth-]')).length, 0);
  assert.ok(await page.$('[data-testid=compare-all]'));
  await h.shot('51b-compare-folded');
  await h.click('[data-testid=panel-fold]');
  await h.wait('[data-testid^=compare-tooth-]');
  // The CT and the drawn teeth are out of the way: what is under the pointer is the scan.
  const hit = await page.evaluate(() => {
    const scene = document.querySelector('[data-pane="3d"] [data-testid=pane3d] > div').voxaScene;
    const rect = scene.element.getBoundingClientRect();
    const found = new Set();
    for (let x = 0.2; x <= 0.8; x += 0.05) for (let y = 0.2; y <= 0.8; y += 0.05) found.add(scene.pick(rect.left + rect.width * x, rect.top + rect.height * y, { only: 'mesh' })?.path ?? null);
    return [...found].filter(Boolean);
  });
  assert.equal(hit.length, 1, `on screen: ${hit}`);
  assert.match(hit[0], /ust-cene\.stl$/);
  await h.click('[data-testid=compare-close]');
  await h.wait('[data-testid=ai-count]');

  step('the added scan and its placing are still there after a restart');
  await page.reload({ waitUntil: 'networkidle0' });
  await h.wait('[data-testid=volume-view]');
  assert.equal((await page.$$('[data-testid=model-row]')).length, 2);
  assert.deepEqual(Object.values((await h.stored()).cases[0].state.transforms)[0].matrix, matrix);
  await context.close();
}

async function jawSeparation(browser, server, watch, downloads) {
  const archive = packHead();
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page);
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, browserContextId: context.id });
  const h = helpers(page);
  // What the 3D view has at a given point of the scan, looking from the front.
  const depthAt = (point) =>
    page.evaluate((target) => {
      const scene = document.querySelector('[data-pane="3d"] [data-testid=pane3d] > div').voxaScene;
      const rect = scene.element.getBoundingClientRect();
      const [x, y] = scene.project(target);
      return scene.pick(rect.left + x, rect.top + y)?.point[1] ?? null;
    }, point);

  step('a CT: the upper and lower jaw are separated, and either can be hidden');
  await page.goto(server.url, { waitUntil: 'networkidle0' });
  await h.openFile(archive);
  await h.click('[role=dialog] button[type=submit]');
  await h.wait('[data-testid=volume-view]');
  await h.click('[data-testid=layout-3d]');
  await h.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
  assert.equal(await page.$('[data-testid=ai-button]'), null, 'there is no tooth finder in a browser');
  await h.click('[data-testid=jaws-button]');
  await h.wait('[data-testid=jaws-panel][data-status=done]');
  await sleep(500);
  await h.shot('32-jaws');
  const front = [HEAD.upperTooth[1], HEAD.lowerTooth[1]];
  for (const [i, name] of ['upperTooth', 'lowerTooth'].entries()) {
    const depth = await depthAt(HEAD[name]);
    assert.ok(Math.abs(depth - front[i]) < 5, `${name} at depth ${depth}`);
  }
  await h.click('[data-testid=jaw-visible-upper]');
  await sleep(400);
  const behind = await depthAt(HEAD.upperTooth);
  assert.ok(behind === null || behind > HEAD.upperTooth[1] + 10, `the hidden upper tooth is still at ${behind}`);
  assert.ok(Math.abs((await depthAt(HEAD.lowerTooth)) - front[1]) < 5, 'the lower jaw stayed');
  await h.shot('33-jaws-lower');
  await h.click('[data-testid=jaw-colors-standard]');
  await h.shot('34-jaws-standard');

  step('one jaw saved as STL');
  await h.click('[data-testid=jaws-save]');
  assert.equal(await page.$eval('[data-testid=export-part]', (el) => el.value), 'lower');
  await h.clickText('[role=dialog] button', 'Oluştur ve kaydet');
  const started = Date.now();
  let saved = null;
  while (!saved && Date.now() - started < 120000) {
    await sleep(500);
    saved = readdirSync(downloads).find((f) => f.endsWith('lower-jaw.stl'));
  }
  assert.ok(saved, 'no STL was downloaded');
  await sleep(1000);
  const stl = readFileSync(join(downloads, saved));
  const triangles = stl.readUInt32LE(80);
  assert.equal(stl.length, 84 + triangles * 50);
  assert.ok(triangles > 3000, `${triangles} triangles`);
  let highestInFront = -Infinity;
  for (let n = 0; n < triangles; n++) {
    for (let corner = 0; corner < 3; corner++) {
      const offset = 84 + n * 50 + 12 + corner * 12;
      if (stl.readFloatLE(offset + 4) < -15) highestInFront = Math.max(highestInFront, stl.readFloatLE(offset + 8));
    }
  }
  assert.ok(highestInFront < 1.5, `the upper teeth came along: ${highestInFront.toFixed(1)} mm`);

  step('reset brings the hidden jaw back');
  await h.click('[data-testid=reset]');
  await sleep(500);
  assert.ok(Math.abs((await depthAt(HEAD.upperTooth)) - front[0]) < 5);

  step('the same on a phone screen');
  // Turning touch on reloads the page.
  await page.setViewport({ width: 390, height: 780, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  await h.wait('[data-testid=volume-view]');
  await h.click('[data-testid=layout-3d]');
  await h.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
  await h.click('[data-testid=jaws-button]');
  await h.wait('[data-testid=jaws-panel][data-status=done]');
  await sleep(500);
  await h.shot('35-phone-jaws');
  // The whole panel is on screen, and nothing makes the page scroll sideways.
  const box = await page.$eval('[data-testid=jaws-panel]', (el) => el.getBoundingClientRect().toJSON());
  assert.ok(box.left >= 0 && box.right <= 390 && box.bottom <= 780, JSON.stringify(box));
  assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390);
  await context.close();
}

// ---- the optional tooth finder ----------------------------------------------

/**
 * Stands in for the desktop app's tooth finder (the real one is tested in
 * desktop/src-tauri/teeth-ai). "Teeth" are whatever is dense, numbered by where it
 * lies, in the same form as the network answers.
 */
function fakeToothFinder() {
  const installed = () => localStorage.getItem('fake-teeth') === '1';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  let stop = false;
  let busy = false;
  const cancelled = () => Object.assign(new Error('stopped'), { code: 'cancelled' });
  window.aiCalls = [];
  window.__voxaTeethBridge = {
    status: async () => ({ supported: true, installed: installed(), installedBytes: installed() ? 137e6 : 0, downloadBytes: 310e6, memoryBytes: 8 * 2 ** 30, freeBytes: 50 * 2 ** 30, cores: 12, busy: false }),
    async install(onProgress) {
      window.aiCalls.push('install');
      stop = false;
      for (let n = 1; n <= 10; n++) {
        await sleep(80);
        if (stop) throw cancelled();
        onProgress({ phase: 'download', done: n * 31e6, total: 310e6 });
      }
      localStorage.setItem('fake-teeth', '1');
    },
    cancel: async () => {
      stop = true;
    },
    remove: async () => localStorage.removeItem('fake-teeth'),
    async run(image, [D, H, W], onProgress) {
      // Like the engine: one run at a time, and a stop is only seen at the end of a block.
      if (busy) throw Object.assign(new Error('at work'), { code: 'busy' });
      busy = true;
      window.aiCalls.push(`run ${D}x${H}x${W}`);
      stop = false;
      try {
        for (let n = 1; n <= 8; n++) {
          await sleep(window.aiBlockMs || 40);
          if (stop) {
            await sleep(window.aiStopMs || 0);
            throw cancelled();
          }
          onProgress({ done: n, total: 8 });
        }
      } finally {
        busy = false;
      }
      let height = 0;
      let count = 0;
      for (let s = 0, p = 0; s < D; s++) for (let a = 0; a < H * W; a++, p++) if (image[p] >= 1900) (height += s), count++;
      const bite = height / count;
      const out = new Uint8Array(image.length * 4);
      for (let s = 0, p = 0; s < D; s++) {
        for (let a = 0; a < H; a++) {
          for (let r = 0; r < W; r++, p++) {
            if (image[p] < 1900) continue;
            // r runs towards the patient's right, in steps of 0.5 mm; the place is that of
            // the nearest of the invented head's seven teeth (test/helpers/head.js).
            const fromMiddle = r - (W - 1) / 2;
            const side = Math.abs(fromMiddle) / 2;
            const centres = [2.4, 7, 11.4, 15.2, 18.6, 22, 25.2];
            const place = 1 + centres.reduce((best, x, n) => (Math.abs(side - x) < Math.abs(side - centres[best]) ? n : best), 0);
            const upper = window.aiOneJaw === 'upper' || s > bite;
            const quadrant = upper ? (fromMiddle > 0 ? 1 : 2) : fromMiddle > 0 ? 4 : 3;
            out[p * 4] = (quadrant - 1) * 8 + place;
            out[p * 4 + 1] = 255;
          }
        }
      }
      return out;
    },
  };
}

async function toothFinder(browser, server, watch, downloads) {
  const archive = packHead();
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page);
  await page.evaluateOnNewDocument(fakeToothFinder);
  const cdp = await browser.target().createCDPSession();
  await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: downloads, browserContextId: context.id });
  const h = helpers(page);
  const status = (value) => h.wait(`[data-testid=ai-panel][data-status=${value}]`);
  const calls = () => page.evaluate(() => window.aiCalls);
  const rows = () =>
    page.evaluate(
      () =>
        new Promise((resolve) => {
          const open = indexedDB.open('voxa');
          open.onsuccess = () => {
            const count = open.result.transaction('toothAi').objectStore('toothAi').count();
            count.onsuccess = () => {
              open.result.close();
              resolve(count.result);
            };
          };
        })
    );
  // Which tooth the 3D view shows at a point of the scan, looking from the front.
  const toothAt = (point) =>
    page.evaluate((target) => {
      const scene = document.querySelector('[data-pane="3d"] [data-testid=pane3d] > div').voxaScene;
      const rect = scene.element.getBoundingClientRect();
      const [x, y] = scene.project(target);
      return scene.pick(rect.left + x, rect.top + y, { only: 'mesh' })?.path?.replace('tooth-ai:', '') ?? null;
    }, point);
  const open3d = async () => {
    await h.wait('[data-testid=volume-view]');
    await h.click('[data-testid=layout-3d]');
    await h.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
  };

  step('tooth finder: offered once, never downloaded unasked');
  await page.goto(server.url, { waitUntil: 'networkidle0' });
  await h.openFile(archive);
  await h.click('[role=dialog] button[type=submit]');
  await open3d();
  await h.wait('[data-testid=ai-hint]');
  await h.shot('40-ai-offer');
  await h.click('[data-testid=ai-hint-no]');
  assert.equal(await page.$('[data-testid=ai-hint]'), null);
  assert.deepEqual(await calls(), []);
  await page.reload({ waitUntil: 'networkidle0' });
  await open3d();
  await h.wait('[data-testid=ai-button]');
  await sleep(500);
  assert.equal(await page.$('[data-testid=ai-hint]'), null, 'asked a second time');

  step('tooth finder: what it needs and where it comes from, before the download');
  await h.click('[data-testid=ai-button]');
  await status('absent');
  await h.click('[data-testid=ai-about]');
  await h.wait('[data-testid=ai-dialog]');
  const dialog = await h.text('[data-testid=ai-dialog]');
  for (const part of ['296 MB', '8 GB', '16 GB', '600 MB', 'Apache-2.0', 'CC BY-NC-SA', 'tıbbi cihaz değildir', 'GitHub']) assert.ok(dialog.includes(part), `the dialog does not mention ${part}`);
  assert.equal(await h.attr('[data-testid=ai-computer-memory]', 'data-short'), 'recommended');
  assert.equal(await h.attr('[data-testid=ai-computer-cores]', 'data-short'), '');
  const button = await page.$eval('[data-testid=ai-download]', (el) => el.getBoundingClientRect().toJSON());
  assert.ok(button.bottom <= 880 && button.top >= 0, 'the download button is out of sight');
  await h.shot('41-ai-requirements');
  assert.deepEqual(await calls(), [], 'reading about it downloads nothing');
  await h.click('[data-testid=ai-download]');
  await h.wait('[data-testid=ai-download-cancel]');
  await h.click('[data-testid=ai-download-cancel]');
  await h.wait('[data-testid=ai-download]');
  await h.click('[data-testid=ai-download]');
  await h.wait('[data-testid=ai-installed]');
  await h.click('[role=dialog] button[aria-label=close]');
  await status('ready');

  step('tooth finder: teeth with their numbers, in the right places');
  await h.click('[data-testid=ai-run]');
  await status('done');
  await sleep(700);
  assert.match(await h.text('[data-testid=ai-count]'), /^28 diş bulundu/);
  assert.equal(await page.$('[data-testid=ai-edges]'), null, 'a 0.5 mm scan is no finer than the network');
  await h.shot('42-ai-teeth');
  assert.equal(await toothAt([-2.4, HEAD.upperTooth[1], 4]), '11', 'upper right incisor');
  assert.equal(await toothAt([2.4, HEAD.upperTooth[1], 4]), '21', 'upper left incisor');
  assert.equal(await toothAt([-2.4, HEAD.lowerTooth[1], -4]), '41');
  assert.ok(await page.$('[data-testid=ai-label-11]'));
  assert.equal(await rows(), 1);
  // Made one line high, the panel leaves the model free and the teeth stay drawn.
  await h.click('[data-testid=panel-fold]');
  assert.equal(await page.$('[data-testid=ai-view-teeth]'), null);
  assert.match(await h.text('[data-testid=ai-count]'), /^28 diş bulundu/);
  assert.equal(await toothAt([-2.4, HEAD.upperTooth[1], 4]), '11');
  await h.shot('42b-ai-folded');
  await h.click('[data-testid=panel-fold]');
  await h.wait('[data-testid=ai-view-teeth]');

  step('tooth finder: hiding a tooth, a row, the numbers; over the scan; saving');
  await h.click('[data-testid=ai-tooth-11]');
  await sleep(400);
  assert.notEqual(await toothAt([-2.4, HEAD.upperTooth[1], 4]), '11');
  assert.equal(await page.$('[data-testid=ai-label-11]'), null);
  await h.click('[data-testid=ai-row-upper]');
  await sleep(400);
  assert.equal(await toothAt([2.4, HEAD.upperTooth[1], 4]), null);
  assert.equal(await toothAt([-2.4, HEAD.lowerTooth[1], -4]), '41');
  await h.click('[data-testid=ai-row-upper]');
  await h.click('[data-testid=ai-numbers]');
  await sleep(300);
  assert.equal((await page.$$('[data-testid^=ai-label-]')).length, 0);
  await h.click('[data-testid=ai-numbers]');
  await h.click('[data-testid=ai-view-both]');
  await sleep(600);
  await h.shot('43-ai-on-scan');
  // Over the scan, a tooth behind what is nearer is hidden, and so is its number; the
  // choice to show teeth in front of everything brings them all back.
  const numbersShown = () => page.$$eval('[data-testid^=ai-label-]', (list) => list.length);
  const lookFrom = (name) => page.evaluate((view) => document.querySelector('[data-testid=pane3d] > div').voxaScene.setView(view), name);
  // Which numbers the scan hides is worked out a little after each drawing, and a slow machine
  // draws slowly: wait for the answer rather than for a fixed time.
  const numbersBecome = async (ok, what) => {
    const deadline = Date.now() + 40000;
    let n = await numbersShown();
    while (!ok(n) && Date.now() < deadline) {
      await sleep(200);
      n = await numbersShown();
    }
    assert.ok(ok(n), `${what}: ${n} numbers are shown`);
    return n;
  };
  await numbersBecome((n) => n === 28, 'from the front the scan hides no tooth');
  await lookFrom('back');
  const fromBack = await numbersBecome((n) => n < 28, 'from behind the scan hides some teeth');
  assert.ok(fromBack > 0, 'from behind no number is shown');
  await h.shot('43b-ai-from-behind');
  await h.click('[data-testid=ai-through]');
  await numbersBecome((n) => n === 28, 'showing teeth in front of the scan leaves a number out');
  await h.shot('43c-ai-through');
  await h.click('[data-testid=ai-through]');
  await lookFrom('front');
  await numbersBecome((n) => n === 28, 'back in front, the scan hides no tooth');

  // Changing between the teeth alone, the scan and both leaves the view where it is.
  const marksOnScreen = () =>
    page.evaluate(() => {
      const scene = document.querySelector('[data-testid=pane3d] > div').voxaScene;
      return [[0, 0, 0], [20, 10, 0], [-15, 5, -8]].map((point) => scene.project(point));
    });
  await page.evaluate(() => document.querySelector('[data-testid=pane3d] > div').voxaScene.zoomBy(1.7, 300, 300));
  const area = await h.box('[data-testid=pane3d]');
  await page.mouse.move(area.x + area.width * 0.6, area.y + area.height * 0.6);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(area.x + area.width * 0.6 + 50, area.y + area.height * 0.6 - 30, { steps: 5 });
  await page.mouse.up({ button: 'right' });
  await sleep(300);
  const kept = await marksOnScreen();
  for (const id of ['teeth', 'scan', 'both', 'teeth', 'both']) {
    await h.click(`[data-testid=ai-view-${id}]`);
    await sleep(600);
    const now = await marksOnScreen();
    now.forEach((spot, n) => {
      assert.ok(Math.hypot(spot[0] - kept[n][0], spot[1] - kept[n][1]) < 1, `changing to "${id}" moved the view: point ${n} went from ${kept[n].map((v) => v.toFixed(1))} to ${spot.map((v) => v.toFixed(1))}`);
    });
  }
  await lookFrom('front');
  await sleep(400);
  await h.click('[data-testid=layout-quad]');
  await sleep(700);
  await h.shot('44-ai-outlines');
  await h.click('[data-testid=layout-3d]');
  await h.click('[data-testid=ai-save]');
  const file = () => readdirSync(downloads).find((f) => f.endsWith('-teeth.stl'));
  for (let i = 0; i < 100 && !file(); i++) await sleep(100);
  await sleep(500);
  const stl = readFileSync(join(downloads, file()));
  assert.equal(stl.length, 84 + stl.readUInt32LE(80) * 50);
  assert.ok(stl.readUInt32LE(80) > 1000);

  step('tooth finder: found teeth are there again without running it again');
  await page.reload({ waitUntil: 'networkidle0' });
  await open3d();
  await h.click('[data-testid=ai-button]');
  await status('done');
  assert.deepEqual(await calls(), []);
  await h.click('[data-testid=ai-view-teeth]');
  await sleep(600);
  assert.equal(await toothAt([-2.4, HEAD.upperTooth[1], 4]), '11');

  step('tooth finder: discarding, and stopping a run half way');
  await h.click('[data-testid=ai-discard]');
  await status('ready');
  await sleep(300);
  assert.equal(await rows(), 0);
  await page.evaluate(() => (window.aiBlockMs = 600));
  await h.click('[data-testid=ai-run]');
  await h.wait('[data-testid=ai-cancel]');
  await page.waitForFunction(() => window.aiCalls.some((c) => c.startsWith('run')), { timeout: 30000 });
  await h.click('[data-testid=ai-cancel]');
  await status('ready');
  await sleep(800);
  assert.equal(await h.attr('[data-testid=ai-panel]', 'data-status'), 'ready', 'a stopped run must not finish later');
  assert.equal(await rows(), 0);

  // Stopped and started again at once, while the network is still ending the first run.
  await page.evaluate(() => (window.aiStopMs = 4000));
  const runs = async () => (await calls()).filter((c) => c.startsWith('run')).length;
  const before = await runs();
  await h.click('[data-testid=ai-run]');
  await page.waitForFunction((n) => window.aiCalls.filter((c) => c.startsWith('run')).length > n, { timeout: 30000 }, before);
  await h.click('[data-testid=ai-cancel]');
  await status('ready');
  await h.click('[data-testid=ai-run]');
  await page.waitForSelector('[data-testid=ai-panel][data-status=done], [data-testid=ai-panel][data-status=failed]', { timeout: 60000 });
  assert.equal(await h.attr('[data-testid=ai-panel]', 'data-status'), 'done', 'running again right after stopping');
  assert.equal((await runs()) - before, 2);
  await h.click('[data-testid=ai-discard]');
  await status('ready');

  step('tooth finder: deleting the case deletes what was found; removing it in Settings');
  await page.evaluate(() => (window.aiBlockMs = window.aiStopMs = 0));
  await h.click('[data-testid=ai-run]');
  await status('done');
  assert.equal(await rows(), 1);
  await page.goto(`${server.url}#/`, { waitUntil: 'networkidle0' });
  await h.click('[data-case] .icon-btn');
  await h.clickText('[role=menuitem]', 'Sil');
  await h.click('[role=dialog] button[type=submit]');
  await page.waitForFunction(() => !document.querySelector('[data-case]'), { timeout: 10000 });
  await sleep(300);
  assert.equal(await rows(), 0);
  await page.goto(`${server.url}#/settings`, { waitUntil: 'networkidle0' });
  await h.click('[data-testid=settings-ai-remove]');
  await h.click('[role=dialog] button[type=submit]');
  await page.waitForFunction(() => !document.querySelector('[data-testid=settings-ai-remove]'), { timeout: 10000 });
  await h.wait('[data-testid=settings-ai-about]');
  await h.shot('45-ai-settings');
  await context.close();
}

// ---- a scan finer than the network: its edges refine the teeth ---------------

async function fineScan(browser, server, watch, downloads) {
  const archive = packVolume(makeHead({ spacing: 0.4 }), { archive: 'kafa-ince.zip', folder: 'Fantom Ince', description: 'Fantom ince kesit', uid: 3 });
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page);
  await page.evaluateOnNewDocument(fakeToothFinder);
  await page.evaluateOnNewDocument(() => localStorage.setItem('fake-teeth', '1'));
  const cdp = await browser.target().createCDPSession();
  const h = helpers(page);
  // Each save goes to a folder of its own, so the two files can be told apart.
  const saved = async (name) => {
    const folder = join(downloads, name);
    mkdirSync(folder, { recursive: true });
    await cdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: folder, browserContextId: context.id });
    await h.click('[data-testid=ai-save]');
    const found = () => readdirSync(folder).find((f) => f.endsWith('-teeth.stl'));
    for (let i = 0; i < 100 && !found(); i++) await sleep(100);
    await sleep(500);
    const stl = readFileSync(join(folder, found()));
    const count = stl.readUInt32LE(80);
    const marks = new Set();
    for (let t = 0; t < count; t++) marks.add(stl.readUInt16LE(84 + t * 50 + 48));
    return { count, marks: [...marks].sort(), title: stl.subarray(0, 80).toString('latin1').replace(/\x00+$/, '') };
  };

  step('tooth finder: on a fine scan the edges are fitted to the CT, and can be switched off');
  await page.goto(server.url, { waitUntil: 'networkidle0' });
  await h.openFile(archive);
  await h.click('[role=dialog] button[type=submit]');
  await h.wait('[data-testid=volume-view]');
  await h.click('[data-testid=layout-3d]');
  await h.wait('[data-pane="3d"] [data-testid=pane3d][data-ready=true]');
  await h.click('[data-testid=ai-button]');
  await h.click('[data-testid=ai-run]');
  await h.wait('[data-testid=ai-panel][data-status=done]');
  assert.equal(await page.$eval('[data-testid=ai-edges]', (box) => box.checked), true);
  await sleep(700);
  await h.shot('46-ai-fitted');
  const fitted = await saved('fitted');
  await h.click('[data-testid=ai-edges]');
  const plain = await saved('plain');
  assert.equal(fitted.count, plain.count * 4, `${plain.count} triangles as drawn, ${fitted.count} fitted`);
  // Every triangle of the file says which tooth it belongs to.
  assert.equal(fitted.marks.length, 28, `${fitted.marks}`);
  assert.ok(fitted.marks.includes(11) && fitted.marks.includes(47), `${fitted.marks}`);
  assert.deepEqual([fitted.title, plain.title], ['Voxa teeth, edges fitted to the CT', 'Voxa teeth, as the model drew them']);
  await h.click('[data-testid=ai-edges]');
  assert.equal((await saved('again')).count, fitted.count);
  await h.click('[data-testid=layout-quad]');
  await sleep(900);
  await h.shot('47-ai-fitted-outlines');
  await context.close();
}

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

    step('the flat views: zooming is about the pointer, Shift and drag pans, + and - zoom');
    const slicesAt = async (point) => {
      await page.mouse.click(...point);
      await sleep(250);
      return [await h.attr('[data-pane=sagittal] [data-plane]', 'data-slice'), await h.attr('[data-pane=coronal] [data-plane]', 'data-slice')];
    };
    const there = axial.at(72.25, 22.25);
    const named = await slicesAt(there);
    await slicesAt(axial.at(30.25, 60.25));
    await page.mouse.move(...there);
    await page.keyboard.down('Control');
    await page.mouse.wheel({ deltaY: -100 });
    await page.mouse.wheel({ deltaY: -100 });
    await page.keyboard.up('Control');
    await sleep(300);
    assert.deepEqual(await slicesAt(there), named, 'Ctrl + wheel did not zoom about the pointer');
    const slid = [there[0] + 40, there[1] + 25];
    await page.keyboard.down('Shift');
    await page.mouse.move(...there);
    await page.mouse.down();
    await page.mouse.move(...slid, { steps: 5 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    assert.deepEqual(await slicesAt(slid), named, 'Shift + drag did not carry the picture with the pointer');
    const aside = [slid[0] + 60, slid[1]];
    const beside = await slicesAt(aside);
    await page.mouse.move(...slid);
    await page.keyboard.press('Equal');
    await sleep(250);
    assert.notDeepEqual(await slicesAt(aside), beside, '= did not zoom in');
    await page.mouse.move(...slid);
    await page.keyboard.press('Minus');
    await sleep(250);
    assert.deepEqual(await slicesAt(aside), beside, '- did not undo =');
    await page.keyboard.press('r');
    await sleep(300);
    assert.deepEqual(await slicesAt(axial.at(30.25, 60.25)), ['60', '120'], 'reset did not bring the flat view back');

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
    // Every tool is named on screen, and the menus say what they set.
    assert.equal(await h.text('[data-testid=tool-distance]'), 'Mesafe');
    assert.equal(await h.text('[data-testid=slab-menu]'), 'KalınlıkTek kesit');
    await h.click('[data-testid=window-menu]');
    await h.clickText('[role=menuitem]', 'Kemik');
    assert.equal(await h.text('[data-testid=window-menu]'), 'Hazır ayarKemik');
    await h.click('[data-testid=slab-menu]');
    await h.clickText('[role=menuitem]', '10 mm');
    assert.equal(await h.text('[data-testid=slab-menu]'), 'Kalınlık10 mm');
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

    step('the 3D view: dragging goes exactly as far as the pointer, the wheel zooms about the pointer, = and - zoom');
    const spot0 = await onScan(tips[0]);
    const across = apart(spot0, await onScan(tips[2]));
    const dragWith = async (button, by, shift = false) => {
      if (shift) await page.keyboard.down('Shift');
      await page.mouse.move(...middle);
      await page.mouse.down({ button });
      await page.mouse.move(middle[0] + by[0], middle[1] + by[1], { steps: 6 });
      await page.mouse.up({ button });
      if (shift) await page.keyboard.up('Shift');
      await sleep(200);
    };
    let moved = [0, 0];
    for (const [button, by, shift] of [['right', [120, 70]], ['left', [-60, -40], true], ['middle', [30, 0]]]) {
      await dragWith(button, by, shift);
      moved = [moved[0] + by[0], moved[1] + by[1]];
      const now = await onScan(tips[0]);
      assert.ok(apart(now, [spot0[0] + moved[0], spot0[1] + moved[1]]) < 1.5, `${shift ? 'shift + ' : ''}${button} button: dragged to ${moved}, the scan went ${(now[0] - spot0[0]).toFixed(1)},${(now[1] - spot0[1]).toFixed(1)}`);
    }
    assert.ok(Math.abs(apart(await onScan(tips[0]), await onScan(tips[2])) - across) < 1.5, 'moving turned or zoomed the picture');
    assert.equal((await labels()).length, 0, 'moving placed a point');
    const anchor = await onScan(tips[1]);
    const gap = async () => apart(await onScan(tips[0]), await onScan(tips[1]));
    const wide = await gap();
    await page.mouse.move(...anchor);
    await page.mouse.wheel({ deltaY: -100 });
    await sleep(300);
    assert.ok(apart(await onScan(tips[1]), anchor) < 1.5, 'the point under the pointer moved while zooming');
    const grew = (await gap()) / wide;
    assert.ok(grew > 1.12 && grew < 1.25, `one notch of the wheel zoomed by ${grew.toFixed(3)}`);
    await page.keyboard.press('Equal');
    await sleep(200);
    const keyed = (await gap()) / wide / grew;
    assert.ok(Math.abs(keyed - 1.25) < 0.03, `= zoomed by ${keyed.toFixed(3)}`);
    await page.keyboard.press('Minus');
    await sleep(200);
    assert.ok(Math.abs((await gap()) / wide / grew - 1) < 0.03, '- did not undo =');
    await h.click('[data-testid=reset]');
    await sleep(400);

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

    await bolton(browser, server, watch);
    await jawSeparation(browser, server, watch, DOWNLOADS);
    await toothFinder(browser, server, watch, DOWNLOADS);
    await fineScan(browser, server, watch, DOWNLOADS);
    await scanOnCt(browser, server, watch);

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
    assert.deepEqual(unnamed, [], 'every control on screen says what it does');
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

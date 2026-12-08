// Two devices and the real backend: upload only what was chosen, open it
// elsewhere, merge measurements, delete everywhere.
//   npm run build --prefix ../frontend && npm install --prefix ../backend
//   node sync.mjs
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { startServer } from './server.mjs';

const require = createRequire(import.meta.url);
const SECRET = 'e2e-secret';
const DATA = mkdtempSync(join(tmpdir(), 'voxa-sync-'));
process.env.DATA_DIR = DATA;
process.env.JWT_SECRET = SECRET;
const { createApp } = require('../backend/src/index.js');
const { getDb, closeDb } = require('../backend/src/db.js');

const FIXTURE = fileURLToPath(new URL('../frontend/test/fixtures/case.rar', import.meta.url));
const CHROME =
  process.env.CHROME_PATH ||
  ['C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((p) => existsSync(p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let steps = 0;
const step = (name) => console.log(`  ${++steps}. ${name}`);

async function until(check, what, timeout = 30000) {
  const end = Date.now() + timeout;
  for (;;) {
    if (await check()) return;
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

const backend = createApp().listen(0, '127.0.0.1');
await new Promise((r) => backend.once('listening', r));
const server = await startServer({ port: Number(process.env.E2E_PORT || 5193), api: `http://127.0.0.1:${backend.address().port}`, secret: SECRET });
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', ...(process.env.CI ? ['--no-sandbox'] : [])],
  defaultViewport: { width: 1280, height: 820 },
  protocolTimeout: 300000,
});
const errors = [];

/** A fresh "device": its own storage and cookies. */
async function device(name) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(server.url, { waitUntil: 'networkidle0' });
  const wait = (s) => page.waitForSelector(s, { timeout: 60000 });
  const click = async (s) => {
    await wait(s);
    await page.click(s);
  };
  const clickText = async (selector, text) => {
    await page.waitForFunction((sel, t) => [...document.querySelectorAll(sel)].some((e) => e.textContent.trim() === t), { timeout: 30000 }, selector, text);
    await page.$$eval(selector, (list, t) => list.find((e) => e.textContent.trim() === t).click(), text);
  };
  return {
    page,
    wait,
    click,
    clickText,
    async home() {
      await page.goto(`${server.url}#/`, { waitUntil: 'networkidle0' });
      await page.reload({ waitUntil: 'networkidle0' });
      await wait('[data-testid=open-files]');
    },
    async signIn(username) {
      await page.goto(`${server.url}#/login`, { waitUntil: 'networkidle0' });
      await page.type('input[autocomplete=username]', username);
      await page.type('input[type=password]', 'dogru');
      await click('button[type=submit]');
      await wait('[data-testid=open-files]');
    },
    async add(keep) {
      const [chooser] = await Promise.all([page.waitForFileChooser(), click('[data-testid=open-files]')]);
      await chooser.accept([FIXTURE]);
      await click(`[role=dialog] label:has(input[value=${keep}])`);
      await click('[role=dialog] button[type=submit]');
    },
    async menu(title, item) {
      await page.$$eval('[data-case]', (cards, t) => cards.find((c) => c.querySelector('[data-testid=case-title]').textContent === t).querySelector('button[aria-label="Diğer işlemler"]').click(), title);
      await clickText('[role=menuitem]', item);
    },
    titles: () => page.$$eval('[data-testid=case-title]', (list) => list.map((e) => e.textContent)),
    card: (title) => page.$$eval('[data-case]', (cards, t) => cards.find((c) => c.querySelector('[data-testid=case-title]').textContent === t)?.textContent || '', title),
    async open(title) {
      await page.$$eval('[data-case]', (cards, t) => cards.find((c) => c.querySelector('[data-testid=case-title]').textContent === t).querySelector('button').click(), title);
    },
    async rename(title, next) {
      await this.menu(title, 'Yeniden adlandır');
      const input = await wait('[role=dialog] input');
      await input.click({ clickCount: 3 });
      await input.type(next);
      await page.keyboard.press('Enter');
    },
    async measure(row) {
      await wait('[data-testid=volume-view]');
      await click('[data-testid=tool-distance]');
      const box = await (await wait('[data-pane=axial] canvas')).boundingBox();
      const y = box.y + box.height * row;
      await page.mouse.move(box.x + box.width * 0.4, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * 0.6, y, { steps: 4 });
      await page.mouse.up();
    },
    measurements: async () => (await page.$$('[data-testid=measurement-row]')).length,
  };
}

const serverCases = () => getDb().prepare('SELECT * FROM cases WHERE deleted = 0').all();
const storedFiles = () => {
  const root = join(DATA, 'files');
  if (!existsSync(root)) return 0;
  return readdirSync(root).reduce((n, user) => n + readdirSync(join(root, user)).length, 0);
};

try {
  const first = await device('first');

  step('signed in, a case kept on the device is never sent');
  await first.signIn('deneme');
  server.log.length = 0;
  await first.add('device');
  await first.wait('[data-testid=case-title]');
  await first.home();
  await sleep(3500);
  assert.equal(serverCases().length, 0);
  assert.equal(storedFiles(), 0);
  assert.deepEqual(server.log.filter((l) => !/^GET \/api\/(auth\/me|cases)$/.test(l)), []);
  const [localTitle] = await first.titles();
  await first.rename(localTitle, 'Yalnız burada');

  step('a case chosen for the server is uploaded');
  await first.add('server');
  await until(() => serverCases().length === 1 && storedFiles() > 0, 'upload');
  await first.home();
  const cloudTitle = (await first.titles()).find((t) => t !== 'Yalnız burada');
  await first.rename(cloudTitle, 'Ortak vaka');
  await until(() => serverCases()[0].title === 'Ortak vaka', 'rename to reach the server');
  const uploaded = JSON.parse(serverCases()[0].manifest);
  assert.equal(storedFiles(), new Set(uploaded.map((f) => f.sha256)).size);

  step('another device sees it, downloads it and opens it');
  const second = await device('second');
  await second.signIn('deneme');
  await until(async () => (await second.titles()).includes('Ortak vaka'), 'the list');
  assert.deepEqual(await second.titles(), ['Ortak vaka']);
  await second.open('Ortak vaka');
  await until(async () => (await second.card('Ortak vaka')).includes('Bu cihazda ve sunucuda'), 'download');
  await second.open('Ortak vaka');
  await second.wait('[data-testid=volume-view]');

  step('measurements from both devices come together');
  await second.measure(0.4);
  await until(() => JSON.parse(serverCases()[0].state).annotations.length === 1, 'first measurement upload');
  await first.home();
  await first.open('Ortak vaka');
  await until(async () => (await first.measurements()) === 1, 'measurement on the first device');
  await first.measure(0.6);
  await until(() => JSON.parse(serverCases()[0].state).annotations.length === 2, 'second measurement upload');
  await second.home();
  await second.open('Ortak vaka');
  await until(async () => (await second.measurements()) === 2, 'both on the second device');

  step('a scan added on one device reaches the other, and saving there does not lose it');
  const scan = join(DATA, 'sonradan.stl');
  const facet = ['facet normal 0 0 1', 'outer loop', 'vertex 0 0 0', 'vertex 9 0 0', 'vertex 0 9 0', 'endloop', 'endfacet'].join('\n');
  writeFileSync(scan, `solid t\n${facet}\n${facet}\nendsolid t\n`);
  const manifest = () => JSON.parse(serverCases()[0].manifest);
  const filesBefore = manifest().length;
  const storedBefore = storedFiles();
  const modelRows = async (on) => (await on.page.$$('[data-testid=model-row]')).length;
  await first.home();
  await first.open('Ortak vaka');
  await first.wait('[data-testid=add-model]');
  const modelsBefore = await modelRows(first);
  const [chooser] = await Promise.all([first.page.waitForFileChooser(), first.click('[data-testid=add-model]')]);
  await chooser.accept([scan]);
  await until(() => manifest().length === filesBefore + 1 && storedFiles() === storedBefore + 1, 'the added scan on the server');
  assert.match(manifest().find((f) => f.path.startsWith('added/')).path, /sonradan\.stl$/);
  await second.home();
  await second.open('Ortak vaka');
  await until(async () => (await modelRows(second)) === modelsBefore + 1, 'the scan listed on the second device');
  await second.measure(0.5);
  await until(() => JSON.parse(serverCases()[0].state).annotations.length === 3, 'a measurement after the scan');
  assert.equal(manifest().length, filesBefore + 1, 'the file was lost by saving from the other device');

  // Freed and downloaded again, the case still has it.
  await second.home();
  await second.menu('Ortak vaka', 'Cihazdan kaldır (sunucuda kalır)');
  await until(async () => (await second.card('Ortak vaka')).includes('Sunucuda — indirmek için dokunun'), 'freed');
  await second.open('Ortak vaka');
  await until(async () => (await second.card('Ortak vaka')).includes('Bu cihazda ve sunucuda'), 'downloaded again');
  await second.open('Ortak vaka');
  await until(async () => (await modelRows(second)) === modelsBefore + 1, 'the scan after downloading again');

  step('another account sees nothing');
  const stranger = await device('stranger');
  await stranger.signIn('ikinci');
  await sleep(2500);
  assert.deepEqual(await stranger.titles(), []);

  step('removing from the server keeps it here and takes it off the other device');
  await first.home();
  await first.menu('Ortak vaka', 'Sunucudan kaldır');
  await first.clickText('[role=dialog] button', 'Sunucudan kaldır');
  await until(() => serverCases().length === 0 && storedFiles() === 0, 'server copy removed');
  assert.ok((await first.titles()).includes('Ortak vaka'));
  await second.home();
  await until(async () => (await second.titles()).length === 0, 'second device drops its copy');

  step('uploading again works, and deleting removes it everywhere');
  await first.menu('Ortak vaka', 'Sunucuya yükle');
  await until(() => serverCases().length === 1 && storedFiles() > 0, 'second upload');
  await second.home();
  await until(async () => (await second.titles()).includes('Ortak vaka'), 'it returns');
  await first.home();
  await first.menu('Ortak vaka', 'Her yerden sil');
  await first.clickText('[role=dialog] button', 'Sil');
  await until(() => serverCases().length === 0 && storedFiles() === 0, 'deleted on the server');
  await second.home();
  await until(async () => (await second.titles()).length === 0, 'deleted on the other device');
  assert.deepEqual(await first.titles(), ['Yalnız burada']);
  const rows = getDb().prepare('SELECT title, summary, state, thumb FROM cases').all();
  assert.deepEqual(rows, [{ title: '', summary: '{}', state: '{}', thumb: null }]);

  assert.deepEqual(errors, []);
  console.log(`\nall ${steps} sync steps passed`);
} catch (err) {
  const open = (await Promise.all(browser.browserContexts().map((c) => c.pages()))).flat();
  for (const [i, page] of open.entries()) await page.screenshot({ path: fileURLToPath(new URL(`./out/sync-failure-${i}.png`, import.meta.url)) }).catch(() => {});
  console.error(errors.join('\n'));
  console.error(err);
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
  backend.closeAllConnections();
  backend.close();
  closeDb();
  rmSync(DATA, { recursive: true, force: true });
}

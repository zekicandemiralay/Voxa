const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const jwt = require('jsonwebtoken');

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'voxa-api-'));
process.env.JWT_SECRET = 'test-secret';

const { createApp } = require('../src/index');
const { getDb, closeDb } = require('../src/db');
const { collectGarbage, filePath } = require('../src/services/fileStore');
const { mergeState, mergeFiles, withFiles } = require('../src/services/merge');

let server;
let base;

before(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => {
  server.closeAllConnections();
  server.close();
  closeDb();
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
});

// The same claims quarc-auth puts in its token.
const cookie = (id, extra = {}) => `token=${jwt.sign({ id, username: `u-${id}`, role: 'user', sid: 's' }, 'test-secret', { expiresIn: 3600, ...extra })}`;
const alice = cookie('alice');
const bora = cookie('bora');

async function call(who, method, url, { body, headers = {}, raw } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: {
      ...(who ? { cookie: who } : {}),
      ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      ...(raw !== undefined ? { 'content-type': 'application/octet-stream' } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  const type = res.headers.get('content-type') || '';
  return { status: res.status, headers: res.headers, body: type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer()) };
}

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const blob = (seed, size = 1000) => Buffer.from(Array.from({ length: size }, (_, i) => (i * 7 + seed) % 251));
const upload = (who, data) => call(who, 'PUT', `/api/files/${sha(data)}?offset=0&total=${data.length}`, { raw: data });
const entry = (data, name) => ({ path: name, size: data.length, kind: 'dicom', sha256: sha(data) });
const casePut = (files, extra = {}) => ({ title: 'Vaka', titleAt: 10, createdAt: 5, summary: { title: 'Vaka' }, manifest: files, state: {}, thumb: null, ...extra });

test('nothing works without a valid login', async () => {
  assert.equal((await call(null, 'GET', '/api/cases')).status, 401);
  assert.equal((await call('token=nonsense', 'GET', '/api/cases')).status, 401);
  const wrongKey = `token=${jwt.sign({ id: 'alice' }, 'other-secret')}`;
  assert.equal((await call(wrongKey, 'GET', '/api/cases')).status, 401);
  const expired = cookie('alice', { expiresIn: -10 });
  assert.equal((await call(expired, 'GET', '/api/cases')).status, 401);
  assert.equal((await call(null, 'GET', '/api/health')).status, 200);
});

test('the server refuses to start without a secret', () => {
  const secret = process.env.JWT_SECRET;
  delete process.env.JWT_SECRET;
  assert.throws(() => createApp(), /JWT_SECRET/);
  process.env.JWT_SECRET = secret;
});

test('other websites are turned away; the apps and our own page are not', async () => {
  const from = (origin, extra = {}) => call(alice, 'GET', '/api/cases', { headers: { origin, ...extra } });
  assert.equal((await from('https://evil.example')).status, 403);
  assert.equal((await from('null')).status, 403);
  for (const origin of ['http://tauri.localhost', 'tauri://localhost', 'https://localhost', base]) {
    const res = await from(origin);
    assert.equal(res.status, 200, origin);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
    assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
  }
  const preflight = await call(null, 'OPTIONS', '/api/cases/abcdefgh', { headers: { origin: 'http://tauri.localhost', 'access-control-request-method': 'PUT' } });
  assert.equal(preflight.status, 204);
  assert.match(preflight.headers.get('access-control-allow-methods'), /PUT/);
  const denied = await call(null, 'OPTIONS', '/api/cases/abcdefgh', { headers: { origin: 'https://evil.example', 'access-control-request-method': 'DELETE' } });
  assert.equal(denied.status, 403);
});

test('files arrive in pieces, are checked, and belong to one account', async () => {
  const data = blob(1, 5000);
  const url = `/api/files/${sha(data)}`;
  assert.deepEqual((await call(alice, 'POST', '/api/files/missing', { body: { shas: [sha(data)] } })).body, { missing: [sha(data)] });
  assert.deepEqual((await call(alice, 'PUT', `${url}?offset=0&total=5000`, { raw: data.subarray(0, 2000) })).body, { received: 2000 });
  assert.deepEqual((await call(alice, 'GET', `${url}/status`)).body, { exists: false, received: 2000 });
  const wrong = await call(alice, 'PUT', `${url}?offset=0&total=5000`, { raw: data });
  assert.equal(wrong.status, 409);
  assert.equal(wrong.body.received, 2000);
  assert.deepEqual((await call(alice, 'PUT', `${url}?offset=2000&total=5000`, { raw: data.subarray(2000) })).body, { exists: true });

  const got = await call(alice, 'GET', url);
  assert.equal(got.status, 200);
  assert.ok(got.body.equals(data));
  assert.equal(got.headers.get('cache-control'), 'no-store');
  assert.equal((await call(bora, 'GET', url)).status, 404);
  assert.deepEqual((await call(bora, 'GET', `${url}/status`)).body, { exists: false, received: 0 });
});

test('a damaged upload is thrown away, and limits hold', async () => {
  const data = blob(2);
  const bad = await call(alice, 'PUT', `/api/files/${sha(data)}?offset=0&total=${data.length}`, { raw: blob(3) });
  assert.equal(bad.status, 422);
  assert.deepEqual((await call(alice, 'GET', `/api/files/${sha(data)}/status`)).body, { exists: false, received: 0 });

  assert.equal((await call(alice, 'PUT', `/api/files/${sha(data)}?offset=0&total=10`, { raw: data })).status, 413);
  process.env.MAX_FILE_BYTES = '100';
  assert.equal((await upload(alice, data)).status, 413);
  delete process.env.MAX_FILE_BYTES;
  process.env.MAX_USER_BYTES = '100';
  assert.equal((await upload(alice, data)).status, 413);
  delete process.env.MAX_USER_BYTES;
  assert.equal((await call(alice, 'GET', '/api/files/..%2F..%2Fvoxa.db')).status, 400);
});

test('a case is complete once its files are there, and only its owner sees it', async () => {
  const a = blob(10);
  const b = blob(11);
  const files = [entry(a, 'CT/1.dcm'), entry(b, 'CT/2.dcm')];
  await upload(alice, a);
  let saved = await call(alice, 'PUT', '/api/cases/case-0001', { body: casePut(files) });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.complete, false);
  await upload(alice, b);
  const list = (await call(alice, 'GET', '/api/cases')).body.cases;
  assert.deepEqual(list.map((c) => [c.id, c.complete, c.deleted]), [['case-0001', true, false]]);
  const full = (await call(alice, 'GET', '/api/cases/case-0001')).body;
  assert.equal(full.title, 'Vaka');
  assert.equal(full.manifest.length, 2);

  assert.equal((await call(bora, 'GET', '/api/cases/case-0001')).status, 404);
  assert.deepEqual((await call(bora, 'GET', '/api/cases')).body, { cases: [] });
  assert.equal((await call(bora, 'DELETE', '/api/cases/case-0001')).status, 404);
  assert.equal((await call(alice, 'PUT', '/api/cases/short', { body: casePut(files) })).status, 400);
  assert.equal((await call(alice, 'PUT', '/api/cases/case-0002', { body: casePut([{ path: 'x', size: 1, sha256: 'no' }]) })).status, 400);
});

test('two devices: measurements merge, the newest name wins', async () => {
  const a = blob(10);
  const b = blob(11);
  const files = [entry(a, 'CT/1.dcm'), entry(b, 'CT/2.dcm')];
  const first = { annotations: [{ id: 'm1', u: 100, kind: 'distance' }], transforms: { 's.stl': { matrix: [1], u: 5 } } };
  const second = { annotations: [{ id: 'm2', u: 90 }, { id: 'm1', u: 200, del: true }], transforms: {} };
  const one = (await call(alice, 'PUT', '/api/cases/case-0001', { body: casePut(files, { state: first, title: 'Yeni ad', titleAt: 500 }) })).body;
  const two = (await call(alice, 'PUT', '/api/cases/case-0001', { body: casePut(files, { state: second, title: 'Eski ad', titleAt: 400 }) })).body;
  assert.ok(two.updatedAt > one.updatedAt);
  assert.equal(two.title, 'Yeni ad');
  assert.deepEqual(two.state.annotations.map((x) => [x.id, !!x.del]), [['m1', true], ['m2', false]]);
  assert.deepEqual(two.state.transforms['s.stl'].matrix, [1]);

  const web = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'merge.js')).href);
  const left = { ...first, arch: { points: [[1, 2]], u: 7 }, teeth: { 'u.stl': { jaw: 'upper', u: 3 } } };
  const right = { ...second, arch: { points: [[3, 4]], u: 9 }, teeth: { 'u.stl': { jaw: 'lower', u: 8 }, 'l.stl': { jaw: 'lower', u: 1 } } };
  assert.equal(mergeState(left, right).teeth['u.stl'].jaw, 'lower');
  assert.deepEqual(Object.keys(mergeState(left, right).teeth).sort(), ['l.stl', 'u.stl']);
  assert.deepEqual(mergeState(left, right), web.mergeState(left, right));
  assert.deepEqual(mergeState(right, left), web.mergeState(right, left));
  assert.deepEqual(mergeState(null, left), web.mergeState(null, left));
});

test('a file added on one device is not lost when another saves without knowing of it', async () => {
  const a = blob(20);
  const b = blob(21);
  const scan = blob(22, 500);
  const files = [entry(a, 'CT/1.dcm'), entry(b, 'CT/2.dcm')];
  const added = { ...entry(scan, 'added/one/upper.stl'), kind: 'stl', triangles: 8 };
  await upload(bora, a);
  await upload(bora, b);
  const put = async (manifest, extra) => (await call(bora, 'PUT', '/api/cases/case-grow', { body: casePut(manifest, extra) })).body;
  assert.equal((await put(files)).complete, true);
  assert.equal((await put([...files, added])).complete, false);
  await upload(bora, scan);

  // The device that never saw the scan saves a measurement.
  const stale = await put(files, { state: { annotations: [{ id: 'm', u: 1 }] } });
  assert.deepEqual(stale.manifest.map((f) => f.path), ['CT/1.dcm', 'CT/2.dcm', 'added/one/upper.stl']);
  assert.equal(stale.complete, true);
  const full = (await call(bora, 'GET', '/api/cases/case-grow')).body;
  assert.equal(full.manifest.length, 3);
  assert.deepEqual(full.summary.meshes, [{ path: 'added/one/upper.stl', triangles: 8 }]);
  assert.equal(full.summary.files, 3);
  assert.equal(full.summary.bytes, 2500);
  assert.deepEqual((await call(bora, 'GET', `/api/files/${sha(scan)}`)).body, scan);

  const web = await import(pathToFileURL(path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'merge.js')).href);
  const other = [files[0], { ...added, path: 'added/two/lower.stl' }];
  assert.deepEqual(mergeFiles(files, other), web.mergeFiles(files, other));
  assert.equal(mergeFiles(files, other).length, 3);
  assert.deepEqual(withFiles({ title: 'x' }, mergeFiles(files, other)), web.withFiles({ title: 'x' }, mergeFiles(files, other)));
});

test('deleting removes the files and the details, and stays deleted', async () => {
  const a = blob(10);
  const b = blob(11);
  const shared = blob(12);
  await upload(alice, shared);
  await call(alice, 'PUT', '/api/cases/case-keep', { body: casePut([entry(shared, 'k.dcm'), entry(a, 'a.dcm')]) });
  assert.equal((await call(alice, 'DELETE', '/api/cases/case-0001')).status, 200);

  assert.equal((await call(alice, 'GET', '/api/cases/case-0001')).status, 404);
  assert.equal((await call(alice, 'GET', `/api/files/${sha(b)}`)).status, 404);
  assert.ok(!fs.existsSync(filePath('alice', sha(b))));
  assert.equal((await call(alice, 'GET', `/api/files/${sha(a)}`)).status, 200, 'another case still uses it');
  const stored = getDb().prepare('SELECT * FROM cases WHERE id = ?').get('case-0001');
  assert.deepEqual([stored.title, stored.summary, stored.manifest, stored.state, stored.thumb], ['', '{}', '[]', '{}', null]);
  const listed = (await call(alice, 'GET', '/api/cases')).body.cases.find((c) => c.id === 'case-0001');
  assert.equal(listed.deleted, true);

  const files = [entry(a, 'a.dcm')];
  assert.equal((await call(alice, 'PUT', '/api/cases/case-0001', { body: casePut(files) })).status, 410);
  const again = await call(alice, 'PUT', '/api/cases/case-0001', { body: casePut(files, { revive: true }) });
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.state.annotations, [], 'nothing from before the deletion returns');
  assert.equal((await call(alice, 'DELETE', '/api/cases/never-seen-1')).status, 404);
});

test('files whose case never arrived are cleared after a day', async () => {
  const orphan = blob(40);
  await upload(bora, orphan);
  collectGarbage(getDb());
  assert.equal((await call(bora, 'GET', `/api/files/${sha(orphan)}`)).status, 200);
  collectGarbage(getDb(), Date.now() + 2 * 24 * 3600 * 1000);
  assert.equal((await call(bora, 'GET', `/api/files/${sha(orphan)}`)).status, 404);
});

test('a login past half its life is renewed with the same claims', async () => {
  const now = Math.floor(Date.now() / 1000);
  const old = jwt.sign({ id: 'alice', username: 'a', role: 'user', sid: 'sid-9', iat: now - 3000, exp: now + 600 }, 'test-secret');
  const res = await call(`token=${old}`, 'GET', '/api/cases');
  const renewed = /token=([^;]+)/.exec(res.headers.get('set-cookie') || '')?.[1];
  assert.ok(renewed, 'a new cookie');
  const claims = jwt.verify(renewed, 'test-secret');
  assert.deepEqual([claims.id, claims.sid, claims.exp - claims.iat], ['alice', 'sid-9', 3600]);
});

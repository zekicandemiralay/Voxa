// A case on the server: its list of files, what it is, and what was measured on
// it. Every query is scoped to the signed-in user.
const express = require('express');
const { getDb } = require('../db');
const { SHA_RE, hasFile, removeUnreferenced } = require('../services/fileStore');
const { mergeState, mergeFiles, withFiles } = require('../services/merge');

const router = express.Router();

const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const MAX_FILES = 20000;
const MAX_THUMB = 400 * 1024;

const isObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const row = (db, userId, id) => db.prepare('SELECT * FROM cases WHERE user_id = ? AND id = ?').get(userId, id);

/** A case is complete when every file in its list has arrived. */
function isComplete(db, userId, manifest) {
  return manifest.length > 0 && manifest.every((f) => hasFile(db, userId, f.sha256));
}

function cleanManifest(manifest) {
  if (!Array.isArray(manifest) || manifest.length === 0 || manifest.length > MAX_FILES) return null;
  const out = [];
  for (const f of manifest) {
    if (!isObject(f) || typeof f.path !== 'string' || !f.path || f.path.length > 1024) return null;
    if (!Number.isInteger(f.size) || f.size < 0 || !SHA_RE.test(f.sha256 || '')) return null;
    out.push({ path: f.path, size: f.size, kind: String(f.kind || 'other').slice(0, 20), sha256: f.sha256, ...(Number.isInteger(f.triangles) ? { triangles: f.triangles } : {}) });
  }
  return out;
}

router.param('id', (req, res, next, id) => (ID_RE.test(id) ? next() : res.status(400).json({ error: 'invalid id' })));

router.get('/', (req, res) => {
  const db = getDb();
  const rows = db.prepare('SELECT id, updated_at, deleted, manifest FROM cases WHERE user_id = ?').all(req.user.id);
  res.json({
    cases: rows.map((r) => ({ id: r.id, updatedAt: r.updated_at, deleted: !!r.deleted, complete: !r.deleted && isComplete(db, req.user.id, JSON.parse(r.manifest)) })),
  });
});

router.get('/:id', (req, res) => {
  const db = getDb();
  const r = row(db, req.user.id, req.params.id);
  if (!r || r.deleted) return res.status(404).json({ error: 'not found' });
  const manifest = JSON.parse(r.manifest);
  return res.json({
    id: r.id,
    title: r.title,
    titleAt: r.title_at,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    summary: JSON.parse(r.summary),
    manifest,
    state: JSON.parse(r.state),
    thumb: r.thumb,
    complete: isComplete(db, req.user.id, manifest),
  });
});

router.put('/:id', (req, res) => {
  const db = getDb();
  const userId = req.user.id;
  const body = isObject(req.body) ? req.body : {};
  const manifest = cleanManifest(body.manifest);
  if (!manifest) return res.status(400).json({ error: 'invalid file list' });
  const title = typeof body.title === 'string' ? body.title.slice(0, 300) : '';
  const titleAt = Number(body.titleAt) || 0;
  const summary = isObject(body.summary) ? body.summary : {};
  const state = isObject(body.state) ? body.state : {};
  const thumb = typeof body.thumb === 'string' && body.thumb.startsWith('data:image/') && body.thumb.length <= MAX_THUMB ? body.thumb : null;

  const saved = db.transaction(() => {
    const old = row(db, userId, req.params.id);
    // A device that has not heard about a deletion must not bring the case back
    // by saving a measurement; uploading it again on purpose does (revive).
    if (old?.deleted && body.revive !== true) return null;
    const before = old && !old.deleted ? old : null;
    // A device may not have heard of a file another one added: keep every file.
    const files = before ? mergeFiles(manifest, JSON.parse(before.manifest)) : manifest;
    const keepTitle = before && before.title_at > titleAt;
    const next = {
      user_id: userId,
      id: req.params.id,
      title: keepTitle ? before.title : title,
      title_at: keepTitle ? before.title_at : titleAt,
      created_at: before ? before.created_at : Number(body.createdAt) || Date.now(),
      updated_at: Math.max(Date.now(), (old?.updated_at || 0) + 1),
      summary: JSON.stringify(files.length > manifest.length ? withFiles(summary, files) : summary),
      manifest: JSON.stringify(files),
      state: JSON.stringify(mergeState(before ? JSON.parse(before.state) : null, state)),
      thumb: thumb || before?.thumb || null,
    };
    db.prepare(
      `INSERT OR REPLACE INTO cases (user_id, id, title, title_at, created_at, updated_at, summary, manifest, state, thumb, deleted)
       VALUES (@user_id, @id, @title, @title_at, @created_at, @updated_at, @summary, @manifest, @state, @thumb, 0)`
    ).run(next);
    return { next, files, dropped: before ? JSON.parse(before.manifest).map((f) => f.sha256) : [] };
  })();

  if (!saved) return res.status(410).json({ error: 'deleted' });
  if (saved.dropped.length) removeUnreferenced(db, userId, saved.dropped);
  return res.json({
    state: JSON.parse(saved.next.state),
    title: saved.next.title,
    titleAt: saved.next.title_at,
    updatedAt: saved.next.updated_at,
    complete: isComplete(db, userId, saved.files),
    manifest: saved.files,
  });
});

router.delete('/:id', (req, res) => {
  const db = getDb();
  const userId = req.user.id;
  const old = row(db, userId, req.params.id);
  if (!old) return res.status(404).json({ error: 'not found' });
  if (!old.deleted) {
    const shas = JSON.parse(old.manifest).map((f) => f.sha256);
    // Only an empty marker stays behind: nothing about the patient.
    db.prepare(
      `UPDATE cases SET deleted = 1, title = '', title_at = 0, summary = '{}', manifest = '[]', state = '{}', thumb = NULL, updated_at = ?
       WHERE user_id = ? AND id = ?`
    ).run(Math.max(Date.now(), old.updated_at + 1), userId, req.params.id);
    removeUnreferenced(db, userId, shas);
    db.pragma('wal_checkpoint(TRUNCATE)');
  }
  return res.json({ ok: true });
});

module.exports = router;

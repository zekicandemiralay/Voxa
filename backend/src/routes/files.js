const express = require('express');
const { getDb } = require('../db');
const store = require('../services/fileStore');

const router = express.Router();
const { SHA_RE } = store;

router.param('sha', (req, res, next, sha) => (SHA_RE.test(sha) ? next() : res.status(400).json({ error: 'invalid hash' })));

// How much of this account's storage is used (for Settings).
router.get('/usage', (req, res) => {
  res.json({ bytes: store.totalBytes(getDb(), req.user.id), limit: store.MAX_USER_BYTES() || null });
});

// Which of these files does the server still need?
router.post('/missing', (req, res) => {
  const shas = Array.isArray(req.body?.shas) ? req.body.shas : null;
  if (!shas || shas.length > 20000 || !shas.every((s) => SHA_RE.test(s))) return res.status(400).json({ error: 'invalid hashes' });
  const db = getDb();
  return res.json({ missing: [...new Set(shas)].filter((sha) => !store.hasFile(db, req.user.id, sha)) });
});

// Does the server have this file? If not, how much of it arrived so far.
router.get('/:sha/status', (req, res) => {
  const { sha } = req.params;
  if (store.hasFile(getDb(), req.user.id, sha)) return res.json({ exists: true });
  return res.json({ exists: false, received: store.partialSize(req.user.id, sha) });
});

// Two uploads of the same file at once would interleave their bytes.
const busy = new Set();

// One chunk: PUT /api/files/<sha256>?offset=<already sent>&total=<file size>,
// raw bytes as the body. When the last chunk lands the whole file is hashed; it
// is only kept if the hash is the one in the address.
router.put('/:sha', async (req, res) => {
  const { sha } = req.params;
  const userId = req.user.id;
  const offset = Number(req.query.offset ?? 0);
  const total = Number(req.query.total);
  const refuse = (status, body) => {
    req.resume();
    return res.status(status).json(body);
  };
  if (!req.is('application/octet-stream')) return refuse(415, { error: 'send raw bytes' });
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(total) || total < 0 || offset > total) return refuse(400, { error: 'invalid offset/total' });
  if (total > store.MAX_FILE_BYTES()) return refuse(413, { error: 'file too large' });

  const db = getDb();
  if (store.hasFile(db, userId, sha)) return refuse(200, { exists: true });
  const key = `${userId}/${sha}`;
  if (busy.has(key)) return refuse(409, { error: 'upload in progress' });
  const have = store.partialSize(userId, sha);
  if (offset !== have) return refuse(409, { error: 'offset mismatch', received: have });
  const quota = store.MAX_USER_BYTES();
  if (quota && store.totalBytes(db, userId) + total > quota) return refuse(413, { error: 'storage limit reached', limit: quota });

  busy.add(key);
  try {
    const written = await store.appendChunk(userId, sha, req, total - offset);
    const received = offset + written;
    if (received < total) return res.json({ received });
    const actual = await store.hashFile(store.partPath(userId, sha));
    if (actual !== sha) {
      store.abandonUpload(userId, sha);
      return res.status(422).json({ error: 'hash mismatch, upload discarded' });
    }
    store.commitUpload(db, userId, sha, total);
    return res.json({ exists: true });
  } catch (err) {
    if (err.code === 'TOO_LARGE') {
      store.abandonUpload(userId, sha);
      return res.status(413).json({ error: 'more data than declared' });
    }
    if (err.code === 'ABORTED') return undefined; // the client went away; it asks for status and resumes
    console.error(err);
    return res.status(500).json({ error: 'could not store the file' });
  } finally {
    busy.delete(key);
  }
});

router.get('/:sha', (req, res) => {
  const { sha } = req.params;
  if (!store.hasFile(getDb(), req.user.id, sha)) return res.status(404).json({ error: 'not found' });
  return res.sendFile(store.filePath(req.user.id, sha), {
    cacheControl: false,
    headers: { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' },
  });
});

module.exports = router;

// Where uploaded files live: <DATA_DIR>/files/<user>/<sha256>. Files are named
// by the SHA-256 of their bytes (so a re-upload is a no-op and a damaged upload
// can never pass for the real one) and belong to one user.
//
// Uploads arrive in chunks and are resumable: the partial file is kept in
// <DATA_DIR>/uploads, the client asks how many bytes arrived and continues from
// there. Only a complete file whose hash matches is moved into place.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('../db');

const SHA_RE = /^[0-9a-f]{64}$/;
const MAX_FILE_BYTES = () => Number(process.env.MAX_FILE_BYTES) || 2 * 1024 * 1024 * 1024;
// Optional cap on everything one account may store (0 / unset = unlimited).
const MAX_USER_BYTES = () => Number(process.env.MAX_USER_BYTES) || 0;
// A file this young may belong to a case that is still being uploaded.
const ORPHAN_GRACE_MS = 24 * 60 * 60 * 1000;
const PARTIAL_MAX_AGE_MS = 24 * 60 * 60 * 1000;

const safeUser = (userId) => String(userId).replace(/[^a-zA-Z0-9_-]/g, '_');
const filesDir = (userId) => path.join(DATA_DIR(), 'files', safeUser(userId));
const uploadsDir = () => path.join(DATA_DIR(), 'uploads');
const filePath = (userId, sha) => path.join(filesDir(userId), sha);
const partPath = (userId, sha) => path.join(uploadsDir(), `${safeUser(userId)}-${sha}.part`);

const hasFile = (db, userId, sha) => !!db.prepare('SELECT 1 FROM files WHERE user_id = ? AND sha256 = ?').get(userId, sha);
const totalBytes = (db, userId) => db.prepare('SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE user_id = ?').get(userId).n;

function partialSize(userId, sha) {
  try {
    return fs.statSync(partPath(userId, sha)).size;
  } catch {
    return 0;
  }
}

function hashFile(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    fs.createReadStream(file)
      .on('data', (d) => hash.update(d))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

// Appends one chunk (a request body stream) to the partial file. Resolves to
// the number of bytes written; rejects if the chunk would exceed `limit`.
function appendChunk(userId, sha, stream, limit) {
  fs.mkdirSync(uploadsDir(), { recursive: true });
  return new Promise((resolve, reject) => {
    const out = fs.createWriteStream(partPath(userId, sha), { flags: 'a' });
    let written = 0;
    let failed = false;
    const fail = (err) => {
      if (failed) return;
      failed = true;
      out.destroy();
      reject(err);
    };
    stream.on('data', (buf) => {
      written += buf.length;
      if (written > limit) {
        stream.unpipe(out);
        stream.resume();
        fail(Object.assign(new Error('chunk too large'), { code: 'TOO_LARGE' }));
      }
    });
    stream.on('aborted', () => fail(Object.assign(new Error('aborted'), { code: 'ABORTED' })));
    stream.on('error', fail);
    out.on('error', fail);
    out.on('finish', () => {
      if (!failed) resolve(written);
    });
    stream.pipe(out);
  });
}

function commitUpload(db, userId, sha, size) {
  fs.mkdirSync(filesDir(userId), { recursive: true });
  fs.renameSync(partPath(userId, sha), filePath(userId, sha));
  db.prepare('INSERT OR REPLACE INTO files (user_id, sha256, size, created_at) VALUES (?, ?, ?, ?)').run(userId, sha, size, Date.now());
}

const abandonUpload = (userId, sha) => fs.rmSync(partPath(userId, sha), { force: true });

/** Every hash some case of this user (not deleted) still points to. */
function referenced(db, userId) {
  const set = new Set();
  for (const row of db.prepare('SELECT manifest FROM cases WHERE user_id = ? AND deleted = 0').all(userId)) {
    for (const file of JSON.parse(row.manifest)) set.add(file.sha256);
  }
  return set;
}

function removeFile(db, userId, sha) {
  fs.rmSync(filePath(userId, sha), { force: true });
  abandonUpload(userId, sha);
  db.prepare('DELETE FROM files WHERE user_id = ? AND sha256 = ?').run(userId, sha);
}

/** Right after a case is deleted or changed: remove what nothing points to any more. */
function removeUnreferenced(db, userId, shas) {
  const keep = referenced(db, userId);
  for (const sha of new Set(shas)) if (!keep.has(sha)) removeFile(db, userId, sha);
}

/** Now and then: files whose case never arrived, and abandoned partial uploads. */
function collectGarbage(db, now = Date.now()) {
  for (const { user_id: userId } of db.prepare('SELECT DISTINCT user_id FROM files').all()) {
    const keep = referenced(db, userId);
    for (const file of db.prepare('SELECT sha256, created_at FROM files WHERE user_id = ?').all(userId)) {
      if (!keep.has(file.sha256) && now - file.created_at > ORPHAN_GRACE_MS) removeFile(db, userId, file.sha256);
    }
  }
  let names = [];
  try {
    names = fs.readdirSync(uploadsDir());
  } catch {
    return;
  }
  for (const name of names) {
    const part = path.join(uploadsDir(), name);
    try {
      if (now - fs.statSync(part).mtimeMs > PARTIAL_MAX_AGE_MS) fs.rmSync(part, { force: true });
    } catch {
      /* already gone */
    }
  }
}

module.exports = {
  SHA_RE,
  MAX_FILE_BYTES,
  MAX_USER_BYTES,
  filePath,
  partPath,
  hasFile,
  totalBytes,
  partialSize,
  hashFile,
  appendChunk,
  commitUpload,
  abandonUpload,
  removeUnreferenced,
  collectGarbage,
};

// Everything the server stores lives under DATA_DIR (one Docker volume): the
// SQLite database, and the uploaded files in files/<user>/<sha256>.
// Only cases a person chose to upload ever reach this server.
const Database = require('better-sqlite3');
const fs = require('fs');
const path = require('path');

const DATA_DIR = () => process.env.DATA_DIR || path.join(__dirname, '..', 'data');

let db = null;

function getDb() {
  if (db) return db;
  fs.mkdirSync(DATA_DIR(), { recursive: true });
  db = new Database(path.join(DATA_DIR(), 'voxa.db'));
  db.pragma('journal_mode = WAL');
  // Deleted rows are overwritten, not just unlinked: these are medical records.
  db.pragma('secure_delete = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS cases (
      user_id    TEXT NOT NULL,
      id         TEXT NOT NULL,
      title      TEXT NOT NULL DEFAULT '',
      title_at   INTEGER NOT NULL DEFAULT 0,   -- device clock; the newest rename wins
      created_at INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,             -- server clock, always increasing per case
      summary    TEXT NOT NULL DEFAULT '{}',
      manifest   TEXT NOT NULL DEFAULT '[]',
      state      TEXT NOT NULL DEFAULT '{}',   -- measurements, arch, scan positions
      thumb      TEXT,
      deleted    INTEGER NOT NULL DEFAULT 0,   -- a tombstone, so other devices learn of it
      PRIMARY KEY (user_id, id)
    );
    CREATE TABLE IF NOT EXISTS files (
      user_id    TEXT NOT NULL,
      sha256     TEXT NOT NULL,
      size       INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, sha256)
    );
  `);
  return db;
}

function closeDb() {
  db?.close();
  db = null;
}

module.exports = { getDb, closeDb, DATA_DIR };

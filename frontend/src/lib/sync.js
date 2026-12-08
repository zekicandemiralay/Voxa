// Optional sync with the Quarc server. Only cases the person chose to upload
// (sync: 'cloud') ever appear in a request; local ones are never mentioned.
import { apiUrl } from './apiUrl';
import { db } from './db';
import { emit, on } from './events';
import { emptyState, mergeFiles, mergeState, withFiles } from './merge';
import { askPersistentStorage } from './storage';
import { dicomInfoOf, mimeFor } from '../core/ingest';

const CHUNK = 8 * 1024 * 1024;
const PARALLEL = 4;

export class ServerError extends Error {
  constructor(status, message) {
    super(message || `HTTP ${status}`);
    this.status = status;
    this.code = status === 401 || status === 403 ? 'signin' : status === 413 ? 'too-large' : status >= 500 ? 'server' : status === 0 ? 'network' : 'request';
  }
}

async function request(path, options = {}) {
  let res;
  try {
    res = await fetch(apiUrl(path), { credentials: 'include', ...options });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ServerError(0, err.message);
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ServerError(res.status, body.error);
  }
  return res;
}

const json = async (path, options) => (await request(path, options)).json();
const send = (method, path, body) => json(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

export async function sha256(blob) {
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function pool(items, worker, width = PARALLEL) {
  let next = 0;
  let failed = null;
  await Promise.all(
    Array.from({ length: Math.min(width, items.length) }, async () => {
      while (next < items.length && !failed) {
        const item = items[next++];
        try {
          await worker(item);
        } catch (err) {
          failed = failed || err;
        }
      }
    })
  );
  if (failed) throw failed;
}

async function uploadFile(sha, blob, signal, onBytes) {
  const status = await json(`/api/files/${sha}/status`, { signal });
  if (status.exists) {
    onBytes(blob.size);
    return;
  }
  let offset = Math.min(status.received || 0, blob.size);
  onBytes(offset);
  while (offset < blob.size) {
    const chunk = blob.slice(offset, offset + CHUNK);
    const body = await chunk.arrayBuffer();
    const res = await json(`/api/files/${sha}?offset=${offset}&total=${blob.size}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream' },
      body,
      signal,
    });
    const end = res.exists ? blob.size : res.received;
    onBytes(end - offset);
    offset = end;
  }
}

const casePayload = (record) => ({
  title: record.title,
  titleAt: record.titleAt,
  createdAt: record.createdAt,
  summary: record.summary,
  manifest: record.manifest,
  state: record.state || emptyState(),
  thumb: record.thumb,
});

/** Uploads a case and from then on keeps it in step. */
export async function uploadCase(id, userId, { onProgress, signal } = {}) {
  let record = await db.cases.get(id);
  if (!record) throw new Error('case not found');
  if (record.ownerId && record.ownerId !== userId) throw new ServerError(403, 'not your case');

  // Fingerprint every file first: the server keeps files by their SHA-256.
  const total = record.manifest.reduce((sum, f) => sum + f.size, 0);
  const manifest = [];
  for (const file of record.manifest) {
    signal?.throwIfAborted();
    if (file.sha256) {
      manifest.push(file);
      continue;
    }
    const row = await db.files.get([id, file.path]);
    if (!row) throw new Error(`missing file ${file.path}`);
    manifest.push({ ...file, sha256: await sha256(row.blob) });
    onProgress?.({ stage: 'prepare', done: manifest.length, total: record.manifest.length });
  }
  await db.cases.update(id, { manifest, sync: 'cloud', ownerId: userId, dirty: true, uploaded: false });
  emit('cases');

  const { missing } = await send('POST', '/api/files/missing', { shas: manifest.map((f) => f.sha256) });
  const wanted = new Set(missing);
  let sent = manifest.filter((f) => !wanted.has(f.sha256)).reduce((sum, f) => sum + f.size, 0);
  const bySha = new Map(manifest.filter((f) => wanted.has(f.sha256)).map((f) => [f.sha256, f]));
  await pool([...bySha.values()], async (file) => {
    signal?.throwIfAborted();
    const row = await db.files.get([id, file.path]);
    await uploadFile(file.sha256, row.blob, signal, (n) => {
      sent += n;
      onProgress?.({ stage: 'upload', done: Math.min(sent, total), total });
    });
  });

  record = await db.cases.get(id);
  // `revive`: this is a deliberate upload, even if the case was once removed from the server.
  const saved = await send('PUT', `/api/cases/${id}`, { ...casePayload(record), revive: true });
  await db.cases.update(id, { dirty: false, uploaded: !!saved.complete, serverUpdatedAt: saved.updatedAt });
  emit('cases');
}

/** Sends files added to a synced case since it was uploaded, before the case lists them. */
async function sendAdded(record) {
  const shas = new Map();
  for (const file of record.manifest.filter((f) => !f.sha256)) {
    const row = await db.files.get([record.id, file.path]);
    if (!row) throw new Error(`missing file ${file.path}`);
    const sha = await sha256(row.blob);
    await uploadFile(sha, row.blob, undefined, () => {});
    shas.set(file.path, sha);
  }
  if (!shas.size) return record;
  return db.transaction('rw', db.cases, async () => {
    const current = await db.cases.get(record.id);
    if (!current) return record;
    current.manifest = current.manifest.map((f) => (shas.has(f.path) ? { ...f, sha256: shas.get(f.path) } : f));
    await db.cases.put(current);
    return current;
  });
}

/** Downloads one file of a case and keeps it only if it is whole. */
async function fetchFile(id, file, signal) {
  const res = await request(`/api/files/${file.sha256}`, { signal });
  const blob = new Blob([await res.arrayBuffer()], { type: mimeFor(file.path) });
  // Never keep a cut-off download or an error page as "the file".
  if (blob.size !== file.size || (await sha256(blob)) !== file.sha256) throw new ServerError(502, 'damaged download');
  const row = { caseId: id, path: file.path, blob };
  await db.files.put(row);
  return row;
}

/**
 * Takes over files another device added to a case. If this device holds the case's files,
 * the new ones are fetched first, so a case never lists a file it only half has.
 */
async function takeFiles(id, manifest) {
  const local = await db.cases.get(id);
  if (!local || !manifest) return;
  const known = new Set(local.manifest.map((f) => f.path));
  const added = manifest.filter((f) => !known.has(f.path));
  if (!added.length) return;
  if (local.onDevice) for (const file of added) await fetchFile(id, file);
  await db.transaction('rw', db.cases, async () => {
    const current = await db.cases.get(id);
    if (!current) return;
    current.manifest = mergeFiles(current.manifest, added);
    current.summary = withFiles(current.summary, current.manifest);
    await db.cases.put(current);
  });
}

async function pushDirty(userId) {
  for (let record of await db.cases.where('ownerId').equals(userId).toArray()) {
    if (record.sync !== 'cloud' || !record.dirty || !record.uploaded) continue;
    record = await sendAdded(record);
    let saved;
    try {
      saved = await send('PUT', `/api/cases/${record.id}`, casePayload(record));
    } catch (err) {
      if (err.status === 410) continue; // deleted on another device: the pull below removes it here
      throw err;
    }
    // The server may know files from another device: take them before noting this save as seen.
    await takeFiles(record.id, saved.manifest);
    await db.transaction('rw', db.cases, async () => {
      const current = await db.cases.get(record.id);
      if (!current) return;
      // Something may have changed while the request was on its way: keep it for the next round.
      const unchanged = current.updatedAt === record.updatedAt;
      current.state = mergeState(current.state, saved.state);
      if (saved.titleAt > current.titleAt) {
        current.title = saved.title;
        current.titleAt = saved.titleAt;
      }
      current.dirty = !unchanged;
      current.serverUpdatedAt = saved.updatedAt;
      await db.cases.put(current);
    });
    emit('cases');
  }
}

async function pushDeletes(userId) {
  for (const item of await db.pending.toArray()) {
    if (item.userId !== userId) continue;
    try {
      await request(`/api/cases/${item.id}`, { method: 'DELETE' });
    } catch (err) {
      if (err.status !== 404) throw err;
    }
    await db.pending.delete(item.id);
  }
}

async function pull(userId) {
  const { cases } = await json('/api/cases');
  const waiting = new Set((await db.pending.toArray()).map((p) => p.id));
  for (const remote of cases) {
    if (waiting.has(remote.id)) continue;
    const local = await db.cases.get(remote.id);
    if (remote.deleted) {
      // Deleted on another device: remove our copy too, unless it was already made local-only.
      if (local && local.sync === 'cloud' && local.ownerId === userId) {
        await db.transaction('rw', db.cases, db.files, db.toothAi, async () => {
          await db.files.where('caseId').equals(remote.id).delete();
          await db.toothAi.where('caseId').equals(remote.id).delete();
          await db.cases.delete(remote.id);
        });
      }
      continue;
    }
    if (local && (local.sync !== 'cloud' || local.ownerId !== userId)) continue;
    if (local && local.serverUpdatedAt === remote.updatedAt && local.uploaded === remote.complete) continue;
    const full = await json(`/api/cases/${remote.id}`);
    await takeFiles(remote.id, full.manifest);
    await db.transaction('rw', db.cases, async () => {
      const current = await db.cases.get(remote.id);
      if (!current) {
        await db.cases.put({
          id: full.id,
          title: full.title,
          titleAt: full.titleAt,
          createdAt: full.createdAt,
          updatedAt: Date.now(),
          openedAt: full.createdAt,
          ownerId: userId,
          sync: 'cloud',
          uploaded: full.complete,
          onDevice: false,
          temporary: false,
          summary: full.summary,
          manifest: full.manifest,
          infos: {},
          state: full.state,
          thumb: full.thumb,
          dirty: false,
          serverUpdatedAt: full.updatedAt,
        });
        return;
      }
      current.state = mergeState(current.state, full.state);
      if (full.titleAt > current.titleAt) {
        current.title = full.title;
        current.titleAt = full.titleAt;
      }
      current.thumb = current.thumb || full.thumb;
      current.uploaded = full.complete;
      current.serverUpdatedAt = full.updatedAt;
      await db.cases.put(current);
    });
  }
  emit('cases');
}

/** Fetches the files of a synced case so it can be viewed (also offline). */
export async function downloadCase(id, { onProgress, signal } = {}) {
  const record = await db.cases.get(id);
  if (!record) throw new Error('case not found');
  await askPersistentStorage();
  const total = record.manifest.reduce((sum, f) => sum + f.size, 0);
  let done = 0;
  const infos = {};
  await pool(record.manifest, async (file) => {
    signal?.throwIfAborted();
    let row = await db.files.get([id, file.path]);
    if (!row || row.blob.size !== file.size) row = await fetchFile(id, file, signal);
    if (file.kind === 'dicom') infos[file.path] = await dicomInfoOf(row.blob);
    done += file.size;
    onProgress?.({ stage: 'download', done, total });
  });
  await db.cases.update(id, { onDevice: true, infos });
  emit('cases');
}

/** Takes the case off the server; this device keeps its copy as a local case. */
export async function removeFromServer(id) {
  const record = await db.cases.get(id);
  if (!record) return;
  if (!record.onDevice) throw Object.assign(new Error('download first'), { code: 'download-first' });
  try {
    await request(`/api/cases/${id}`, { method: 'DELETE' });
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  await db.cases.update(id, { sync: 'local', ownerId: null, uploaded: false, dirty: false, serverUpdatedAt: undefined });
  emit('cases');
}

/** Deletes a synced case everywhere. Works offline: the server is told later. */
export async function deleteEverywhere(id, userId) {
  await db.transaction('rw', db.cases, db.files, db.toothAi, db.pending, async () => {
    await db.pending.put({ id, userId });
    await db.files.where('caseId').equals(id).delete();
    await db.toothAi.where('caseId').equals(id).delete();
    await db.cases.delete(id);
  });
  emit('cases');
  syncNow(userId).catch(() => {});
}

let running = null;

export function syncNow(userId) {
  if (!userId) return Promise.resolve();
  if (!running) {
    running = (async () => {
      try {
        await pushDeletes(userId);
        await pushDirty(userId);
        await pull(userId);
        emit('sync-state', { ok: true, at: Date.now() });
      } catch (err) {
        emit('sync-state', { ok: false, code: err.code || 'network' });
        throw err;
      } finally {
        running = null;
      }
    })();
  }
  return running;
}

/** Keeps synced cases up to date while signed in. */
export function startSyncLoop(userId) {
  const tick = () => {
    if (navigator.onLine !== false && document.visibilityState === 'visible') syncNow(userId).catch(() => {});
  };
  let soon = null;
  const later = () => {
    clearTimeout(soon);
    soon = setTimeout(tick, 2500);
  };
  const timer = setInterval(tick, 60_000);
  window.addEventListener('online', tick);
  document.addEventListener('visibilitychange', tick);
  const off = on('dirty', later);
  tick();
  return () => {
    clearInterval(timer);
    clearTimeout(soon);
    window.removeEventListener('online', tick);
    document.removeEventListener('visibilitychange', tick);
    off();
  };
}

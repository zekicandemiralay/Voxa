// The library: creating, reading and changing cases.
//
// A case is "local" (never leaves this device — no request is ever made about
// it) or "cloud" (the person chose to upload it to their Quarc server).
// "Temporary" cases are only viewed: they live in memory and are gone when the
// app closes.
import { db } from './db';
import { newId } from './id';
import { emptyState, mergeState } from './merge';
import { emit } from './events';
import { askPersistentStorage } from './storage';

const temporary = new Map(); // id -> { record, blobs: Map<path, Blob> }

export const isTemporary = (id) => temporary.has(id);

const manifestOf = (entries) =>
  entries.map((e) => ({ path: e.path, size: e.size, kind: e.kind, ...(e.triangles ? { triangles: e.triangles } : {}) }));

const infosOf = (entries) => Object.fromEntries(entries.filter((e) => e.info).map((e) => [e.path, e.info]));

export async function createCase({ entries, summary, keep = true }) {
  const now = Date.now();
  const record = {
    id: newId(),
    title: summary.title,
    titleAt: now,
    createdAt: now,
    updatedAt: now,
    openedAt: now,
    ownerId: null,
    sync: 'local',
    onDevice: true,
    temporary: !keep,
    summary,
    manifest: manifestOf(entries),
    infos: infosOf(entries),
    state: emptyState(),
    thumb: null,
    dirty: false,
  };
  if (!keep) {
    temporary.set(record.id, { record, blobs: new Map(entries.map((e) => [e.path, e.blob])) });
    return record;
  }
  await askPersistentStorage();
  try {
    await db.transaction('rw', db.cases, db.files, async () => {
      await db.files.bulkPut(entries.map((e) => ({ caseId: record.id, path: e.path, blob: e.blob })));
      await db.cases.put(record);
    });
  } catch (err) {
    if (/quota/i.test(err?.name + err?.message + (err?.inner?.name || ''))) throw Object.assign(new Error('storage-full'), { code: 'storage-full' });
    throw err;
  }
  emit('cases');
  return record;
}

export async function getCase(id) {
  return temporary.get(id)?.record || (await db.cases.get(id)) || null;
}

export async function getBlob(caseId, path) {
  const memory = temporary.get(caseId);
  if (memory) return memory.blobs.get(path) || null;
  return (await db.files.get([caseId, path]))?.blob || null;
}

export async function getBytes(caseId, path) {
  const blob = await getBlob(caseId, path);
  if (!blob) throw Object.assign(new Error(`missing file ${path}`), { code: 'missing-file' });
  return new Uint8Array(await blob.arrayBuffer());
}

/** Local cases are for whoever uses this device; synced ones only for their owner. */
export const visibleTo = (record, userId) => !record.ownerId || record.ownerId === userId;

export async function listCases(userId) {
  const stored = await db.cases.toArray();
  const all = [...stored, ...[...temporary.values()].map((t) => t.record)];
  return all.filter((c) => visibleTo(c, userId)).sort((a, b) => (b.openedAt || b.updatedAt) - (a.openedAt || a.updatedAt));
}

/** Applies `change(record)`; `touch` marks it as something to send to the server. */
export async function updateCase(id, change, { touch = false } = {}) {
  const apply = (record) => {
    change(record);
    if (touch) {
      record.updatedAt = Date.now();
      if (record.sync === 'cloud') record.dirty = true;
    }
    return record;
  };
  const memory = temporary.get(id);
  if (memory) {
    apply(memory.record);
    emit('cases');
    return memory.record;
  }
  let result = null;
  await db.transaction('rw', db.cases, async () => {
    const record = await db.cases.get(id);
    if (!record) return;
    result = apply(record);
    await db.cases.put(record);
  });
  emit('cases');
  if (touch && result?.sync === 'cloud') emit('dirty');
  return result;
}

export const renameCase = (id, title) =>
  updateCase(
    id,
    (c) => {
      c.title = title;
      c.titleAt = Date.now();
    },
    { touch: true }
  );

export const patchState = (id, patch) =>
  updateCase(
    id,
    (c) => {
      c.state = mergeState(c.state, patch);
    },
    { touch: true }
  );

export const markOpened = (id) => updateCase(id, (c) => (c.openedAt = Date.now()));

export const setThumb = (id, thumb) => updateCase(id, (c) => (c.thumb = thumb), { touch: true });

/** Turns a view-only case into one that is kept on this device. */
export async function keepCase(id) {
  const memory = temporary.get(id);
  if (!memory) return;
  await askPersistentStorage();
  const record = { ...memory.record, temporary: false };
  await db.transaction('rw', db.cases, db.files, async () => {
    await db.files.bulkPut([...memory.blobs].map(([path, blob]) => ({ caseId: id, path, blob })));
    await db.cases.put(record);
  });
  temporary.delete(id);
  emit('cases');
}

/** Removes the case from this device only. */
export async function deleteLocal(id) {
  if (temporary.delete(id)) {
    emit('cases');
    return;
  }
  await db.transaction('rw', db.cases, db.files, db.toothAi, async () => {
    await db.files.where('caseId').equals(id).delete();
    await db.toothAi.where('caseId').equals(id).delete();
    await db.cases.delete(id);
  });
  emit('cases');
}

/** Frees the space of a synced case but keeps it in the library. */
export async function removeDownload(id) {
  const record = await db.cases.get(id);
  if (!record || record.sync !== 'cloud' || !record.uploaded) return;
  await db.transaction('rw', db.cases, db.files, db.toothAi, async () => {
    await db.files.where('caseId').equals(id).delete();
    await db.toothAi.where('caseId').equals(id).delete();
    await db.cases.put({ ...record, onDevice: false, infos: {} });
  });
  emit('cases');
}

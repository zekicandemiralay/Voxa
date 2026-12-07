// From whatever the person picked (files, a folder, a RAR/ZIP) to the list of
// things a case is made of, plus a summary for the library.
import { archiveType, baseName, classify, extensionOf, isJunk } from './classify.js';
import { extractArchive, ArchiveError } from './archive.js';
import { readDicomInfo, personName } from './dicom/parse.js';
import { groupSeries } from './dicom/series.js';

const HEADER_BYTES = 1024 * 1024;
const MAX_DEPTH = 2;

const MIME = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  webp: 'image/webp',
  json: 'application/json',
};

export const mimeFor = (path) => MIME[extensionOf(path)] || 'application/octet-stream';

const headOf = async (blob, length = 512) => new Uint8Array(await blob.slice(0, length).arrayBuffer());
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());

/** Header of a DICOM blob, reading only as much of the file as needed. */
export async function dicomInfoOf(blob) {
  if (blob.size > HEADER_BYTES) {
    try {
      const info = readDicomInfo(await bytesOf(blob.slice(0, HEADER_BYTES)));
      if (info.hasPixelData) return info;
    } catch {
      /* the header is longer than that: read it all */
    }
  }
  return readDicomInfo(await bytesOf(blob));
}

function uniquePath(path, taken) {
  if (!taken.has(path)) return path;
  const dot = path.lastIndexOf('.');
  const cut = dot > path.lastIndexOf('/') ? dot : path.length;
  for (let n = 2; ; n++) {
    const candidate = `${path.slice(0, cut)} (${n})${path.slice(cut)}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * @param {{path: string, blob: Blob}[]} inputs
 * @param {{password?: string, onProgress?: (p: {stage: string, done: number, total: number}) => void}} options
 * @returns {Promise<{entries: object[], problems: {path: string, code: string}[]}>}
 */
export async function ingest(inputs, { password, onProgress } = {}) {
  const entries = [];
  const problems = [];
  const taken = new Set();

  async function add(path, blob, depth) {
    if (isJunk(path) || !blob.size) return;
    const head = await headOf(blob);
    const kind = classify(path, head);

    if (kind === 'archive') {
      const type = archiveType(head, path);
      if (depth >= MAX_DEPTH) {
        problems.push({ path, code: 'nested-archive' });
        return;
      }
      const prefix = depth === 0 ? '' : `${path.replace(/\.[^./]+$/, '')}/`;
      try {
        await extractArchive(type, await bytesOf(blob), {
          password,
          onFile: async (name, bytes, done, total) => {
            onProgress?.({ stage: 'unpack', done, total });
            await add(prefix + name, new Blob([bytes], { type: mimeFor(name) }), depth + 1);
          },
        });
      } catch (err) {
        // A password prompt (or a broken outer archive) stops the whole import; an inner one is only reported.
        if (depth === 0 || err.code === 'password' || err.code === 'wrong-password') throw err;
        problems.push({ path, code: err instanceof ArchiveError ? err.code : 'damaged' });
      }
      return;
    }

    const name = uniquePath(path.replace(/^\/+/, ''), taken);
    const entry = { path: name, size: blob.size, kind, blob };
    if (kind === 'dicom') {
      try {
        entry.info = await dicomInfoOf(blob);
      } catch {
        entry.kind = 'other';
        problems.push({ path: name, code: 'bad-dicom' });
      }
    }
    if (entry.kind === 'stl') {
      const count = blob.size >= 84 ? new DataView((await headOf(blob, 84)).buffer).getUint32(80, true) : 0;
      if (84 + count * 50 === blob.size) entry.triangles = count;
    }
    taken.add(name);
    entries.push(entry);
  }

  let done = 0;
  for (const input of inputs) {
    await add(input.path, input.blob, 0);
    onProgress?.({ stage: 'read', done: ++done, total: inputs.length });
  }
  return { entries, problems };
}

// Scanner software often writes the patient into a small JSON next to the scan.
async function patientFromJson(entries) {
  for (const entry of entries.filter((e) => e.kind === 'info' && e.size < 2_000_000)) {
    try {
      // TextDecoder drops a leading byte-order mark by itself.
      const text = new TextDecoder('utf-8').decode(await bytesOf(entry.blob));
      const json = JSON.parse(text);
      const name = json?.patientInfo?.Name || json?.patientInfo?.name || json?.patientName || json?.patient?.name;
      if (typeof name === 'string' && name.trim()) return personName(name.trim());
    } catch {
      /* not JSON we understand */
    }
  }
  return undefined;
}

/** Series, models and documents of a case, and a title to suggest. */
export async function summarize(entries, fallbackName = '') {
  const dicom = entries.filter((e) => e.kind === 'dicom').map((e) => ({ key: e.path, info: e.info }));
  const series = groupSeries(dicom);
  const first = dicom.find((d) => d.info.patientName)?.info || dicom[0]?.info || {};
  const patientName = first.patientName || (await patientFromJson(entries));
  const meshes = entries.filter((e) => e.kind === 'stl').map((e) => ({ path: e.path, triangles: e.triangles }));
  const documents = entries.filter((e) => e.kind === 'pdf' || e.kind === 'image').map((e) => ({ path: e.path, kind: e.kind }));

  const folder = entries[0]?.path.includes('/') ? entries[0].path.split('/')[0] : '';
  const fallback = fallbackName.replace(/\.(rar|zip|dcm|stl)$/i, '') || folder || baseName(entries[0]?.path || '');

  return {
    title: patientName || fallback || 'Voxa',
    patientName,
    patientId: first.patientId,
    patientBirthDate: first.patientBirthDate,
    patientSex: first.patientSex,
    studyDate: first.studyDate,
    series: series.map((s) => ({ id: s.id, kind: s.kind, modality: s.modality, description: s.description, count: s.count, rows: s.rows, columns: s.columns })),
    meshes,
    documents,
    bytes: entries.reduce((sum, e) => sum + e.size, 0),
    files: entries.length,
  };
}

/** True when there is something Voxa can show. */
export const isViewable = (entries) => entries.some((e) => ['dicom', 'stl', 'pdf', 'image'].includes(e.kind));

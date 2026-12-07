// Unpacking RAR and ZIP case archives, one file at a time so that a large case
// does not have to be held in memory twice.
import { unzipSync } from 'fflate';

export class ArchiveError extends Error {
  /** code: 'password' | 'wrong-password' | 'damaged' | 'unsupported' */
  constructor(code, detail = '') {
    super(`${code} ${detail}`.trim());
    this.code = code;
  }
}

// The unrar engine is WebAssembly; the app and the tests locate it differently.
let rarLoader = null;
export function setRarLoader(loader) {
  rarLoader = loader;
}

async function extractRar(bytes, { password, onFile }) {
  if (!rarLoader) throw new ArchiveError('unsupported', 'no rar engine');
  const { createExtractorFromData, wasmBinary } = await rarLoader();
  const data = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
  const fail = (err) => {
    const reason = err?.reason || '';
    if (reason === 'ERAR_MISSING_PASSWORD') throw new ArchiveError('password');
    if (reason === 'ERAR_BAD_PASSWORD') throw new ArchiveError('wrong-password');
    // Without the password an encrypted RAR often reports bad data instead.
    if (reason === 'ERAR_BAD_DATA' && password) throw new ArchiveError('wrong-password');
    if (err instanceof ArchiveError) throw err;
    throw new ArchiveError('damaged', err?.message || reason);
  };

  let headers;
  try {
    const extractor = await createExtractorFromData({ wasmBinary, data, password });
    const list = extractor.getFileList();
    headers = [...list.fileHeaders];
  } catch (err) {
    fail(err);
  }
  const files = headers.filter((h) => !h.flags.directory);
  if (!password && files.some((h) => h.flags.encrypted)) throw new ArchiveError('password');

  try {
    const extractor = await createExtractorFromData({ wasmBinary, data, password });
    const { files: extracted } = extractor.extract();
    let done = 0;
    for (const file of extracted) {
      if (file.fileHeader.flags.directory) continue;
      if (!file.extraction) throw new ArchiveError('damaged', file.fileHeader.name);
      done++;
      await onFile(file.fileHeader.name.replaceAll('\\', '/'), file.extraction, done, files.length);
    }
  } catch (err) {
    fail(err);
  }
}

// True when any entry of the central directory has the "encrypted" flag.
function zipEncrypted(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i--) {
    if (view.getUint32(i, true) !== 0x06054b50) continue;
    let at = view.getUint32(i + 16, true);
    const count = view.getUint16(i + 10, true);
    for (let n = 0; n < count && at + 46 <= bytes.length; n++) {
      if (view.getUint32(at, true) !== 0x02014b50) break;
      if (view.getUint16(at + 8, true) & 1) return true;
      at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    }
    break;
  }
  return false;
}

async function extractZip(bytes, { onFile }) {
  if (zipEncrypted(bytes)) throw new ArchiveError('unsupported', 'encrypted zip');
  const names = [];
  try {
    unzipSync(bytes, {
      filter: (file) => {
        if (!file.name.endsWith('/')) names.push(file.name);
        return false;
      },
    });
  } catch (err) {
    throw new ArchiveError('damaged', err.message);
  }
  const BATCH = 24;
  let done = 0;
  for (let i = 0; i < names.length; i += BATCH) {
    const wanted = new Set(names.slice(i, i + BATCH));
    let unpacked;
    try {
      unpacked = unzipSync(bytes, { filter: (file) => wanted.has(file.name) });
    } catch (err) {
      throw new ArchiveError('damaged', err.message);
    }
    for (const name of names.slice(i, i + BATCH)) {
      done++;
      if (unpacked[name]) await onFile(name.replaceAll('\\', '/'), unpacked[name], done, names.length);
    }
  }
}

/** Calls onFile(path, bytes, done, total) for every file in the archive. */
export async function extractArchive(type, bytes, { password, onFile }) {
  if (type === 'rar') return extractRar(bytes, { password, onFile });
  if (type === 'zip') return extractZip(bytes, { onFile });
  throw new ArchiveError('unsupported', type);
}

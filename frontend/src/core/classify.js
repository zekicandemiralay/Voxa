// What a file is, judged by its first bytes and then its name.
import { hasDicomMagic, looksLikeBareDicom } from './dicom/parse.js';

export const extensionOf = (path) => {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
};

export const baseName = (path) => path.slice(path.lastIndexOf('/') + 1);

const starts = (bytes, ...values) => values.every((v, i) => bytes[i] === v);

export function archiveType(head, path = '') {
  if (starts(head, 0x52, 0x61, 0x72, 0x21, 0x1a, 0x07)) return 'rar';
  if (starts(head, 0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) return '7z';
  if (starts(head, 0x50, 0x4b, 0x03, 0x04)) {
    // Office documents are zip files too; those are not case archives.
    return ['docx', 'xlsx', 'pptx', 'odt', 'ods', 'apk', 'jar'].includes(extensionOf(path)) ? null : 'zip';
  }
  return null;
}

export function isJunk(path) {
  const name = baseName(path).toLowerCase();
  return path.includes('__MACOSX/') || name === '.ds_store' || name === 'thumbs.db' || name === 'desktop.ini' || name.startsWith('._');
}

const DICOM_EXTENSIONS = new Set(['', 'dcm', 'dicom', 'ima', 'img']);

/** 'dicom' | 'stl' | 'pdf' | 'image' | 'info' | 'archive' | 'other' */
export function classify(path, head) {
  if (hasDicomMagic(head)) return 'dicom';
  const ext = extensionOf(path);
  if (starts(head, 0x25, 0x50, 0x44, 0x46)) return 'pdf';
  if (starts(head, 0x89, 0x50, 0x4e, 0x47) || starts(head, 0xff, 0xd8, 0xff) || starts(head, 0x47, 0x49, 0x46, 0x38)) return 'image';
  if ((ext === 'bmp' && starts(head, 0x42, 0x4d)) || (ext === 'webp' && starts(head, 0x52, 0x49, 0x46, 0x46))) return 'image';
  if (archiveType(head, path)) return 'archive';
  if (ext === 'stl') return 'stl';
  if (ext === 'json') return 'info';
  // Files without a preamble are common in old exports, with .dcm, a number, or no extension.
  if ((DICOM_EXTENSIONS.has(ext) || /^\d+$/.test(ext)) && looksLikeBareDicom(head)) return 'dicom';
  return 'other';
}

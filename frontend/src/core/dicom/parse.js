// Reading a DICOM file's header into a plain object. Pixel data is decoded
// separately (decode.js), so listing a 450 slice series stays cheap.
import dicomParser from 'dicom-parser';
import { inflateSync } from 'fflate';

export const IMPLICIT_LE = '1.2.840.10008.1.2';
export const EXPLICIT_BE = '1.2.840.10008.1.2.2';
export const DEFLATED = '1.2.840.10008.1.2.1.99';
export const SOP_ENCAPSULATED_PDF = '1.2.840.10008.5.1.4.1.1.104.1';

// dicom-parser wants the whole array back: the untouched meta header followed by the inflated dataset.
function inflater(byteArray, position) {
  const inflated = inflateSync(byteArray.subarray(position));
  const out = new Uint8Array(position + inflated.length);
  out.set(byteArray.subarray(0, position), 0);
  out.set(inflated, position);
  return out;
}

export function hasDicomMagic(bytes) {
  return bytes.length > 132 && bytes[128] === 0x44 && bytes[129] === 0x49 && bytes[130] === 0x43 && bytes[131] === 0x4d;
}

// Files written without the 128 byte preamble: they start straight with a group 0002 or 0008 tag.
export function looksLikeBareDicom(bytes) {
  if (bytes.length < 16) return false;
  const group = bytes[0] | (bytes[1] << 8);
  const element = bytes[2] | (bytes[3] << 8);
  return (group === 0x0008 || group === 0x0002) && element <= 0x0100;
}

export function parseDataSet(bytes, { headerOnly = false } = {}) {
  const options = { inflater };
  if (headerOnly) options.untilTag = 'x7fe00010';
  try {
    return dicomParser.parseDicom(bytes, options);
  } catch (err) {
    if (hasDicomMagic(bytes) || !looksLikeBareDicom(bytes)) throw toError(err);
    try {
      return dicomParser.parseDicom(bytes, { ...options, TransferSyntaxUID: IMPLICIT_LE });
    } catch (second) {
      throw toError(second);
    }
  }
}

function toError(err) {
  if (err instanceof Error) return err;
  return new Error(typeof err === 'string' ? err : err?.exception || 'Unreadable DICOM file');
}

// ---- text -----------------------------------------------------------------

const CHARSETS = {
  'ISO_IR 100': 'windows-1252',
  'ISO_IR 101': 'iso-8859-2',
  'ISO_IR 109': 'iso-8859-3',
  'ISO_IR 110': 'iso-8859-4',
  'ISO_IR 144': 'iso-8859-5',
  'ISO_IR 127': 'iso-8859-6',
  'ISO_IR 126': 'iso-8859-7',
  'ISO_IR 138': 'iso-8859-8',
  'ISO_IR 148': 'windows-1254', // Turkish
  'ISO_IR 166': 'windows-874',
  'ISO_IR 192': 'utf-8',
  GB18030: 'gb18030',
  GBK: 'gbk',
  'ISO 2022 IR 149': 'euc-kr',
  'ISO 2022 IR 87': 'iso-2022-jp',
};

export function decoderFor(characterSet) {
  const names = String(characterSet || '').split('\\').map((s) => s.trim()).filter(Boolean);
  const label = names.map((n) => CHARSETS[n] || CHARSETS[n.replace('ISO 2022 IR ', 'ISO_IR ')]).find(Boolean);
  try {
    return new TextDecoder(label || 'windows-1252');
  } catch {
    return new TextDecoder('windows-1252');
  }
}

function text(ds, tag, decoder) {
  const el = ds.elements[tag];
  if (!el || !el.length || el.length === 0xffffffff) return undefined;
  const raw = ds.byteArray.subarray(el.dataOffset, el.dataOffset + el.length);
  const value = decoder.decode(raw).replace(/\0+$/g, '').trim();
  return value || undefined;
}

/** "Family^Given^Middle" -> "Given Middle Family" */
export function personName(value) {
  if (!value) return undefined;
  const [family = '', given = '', middle = '', prefix = '', suffix = ''] = value.split('=')[0].split('^').map((s) => s.trim());
  const out = [prefix, given, middle, family, suffix].filter(Boolean).join(' ');
  return out || undefined;
}

function numbers(ds, tag, decoder) {
  const value = text(ds, tag, decoder);
  if (value === undefined) return undefined;
  const out = value.split('\\').map(Number);
  return out.every(Number.isFinite) ? out : undefined;
}

const number = (ds, tag, decoder) => numbers(ds, tag, decoder)?.[0];

function uint16(ds, tag) {
  const el = ds.elements[tag];
  if (!el || el.length < 2) return undefined;
  return ds.uint16(tag);
}

// ---- functional groups (enhanced CT/MR: one file, geometry per frame) -------

function firstItem(ds, tag) {
  return ds?.elements?.[tag]?.items?.[0]?.dataSet;
}

function groupInfo(ds, decoder) {
  if (!ds) return {};
  const position = firstItem(ds, 'x00209113');
  const orientation = firstItem(ds, 'x00209116');
  const measures = firstItem(ds, 'x00289110');
  const transform = firstItem(ds, 'x00289145');
  const voi = firstItem(ds, 'x00289132');
  const out = {};
  const set = (key, value) => {
    if (value !== undefined) out[key] = value;
  };
  if (position) set('imagePosition', numbers(position, 'x00200032', decoder));
  if (orientation) set('imageOrientation', numbers(orientation, 'x00200037', decoder));
  if (measures) {
    set('pixelSpacing', numbers(measures, 'x00280030', decoder));
    set('sliceThickness', number(measures, 'x00180050', decoder));
  }
  if (transform) {
    set('intercept', number(transform, 'x00281052', decoder));
    set('slope', number(transform, 'x00281053', decoder));
  }
  if (voi) {
    set('windowCenter', number(voi, 'x00281050', decoder));
    set('windowWidth', number(voi, 'x00281051', decoder));
  }
  return out;
}

function perFrameInfo(ds, decoder) {
  const perFrame = ds.elements.x52009230?.items;
  if (!perFrame?.length) return undefined;
  const shared = groupInfo(firstItem(ds, 'x52009229'), decoder);
  return perFrame.map((item) => ({ ...shared, ...groupInfo(item.dataSet, decoder) }));
}

// ---- the header --------------------------------------------------------------

export function infoFromDataSet(ds) {
  const ascii = new TextDecoder('windows-1252');
  const characterSet = text(ds, 'x00080005', ascii);
  const dec = decoderFor(characterSet);
  const t = (tag) => text(ds, tag, dec);
  const n = (tag) => number(ds, tag, dec);
  const ns = (tag) => numbers(ds, tag, dec);

  const pixelSpacing = ns('x00280030');
  const imagerSpacing = ns('x00181164') || ns('x00182010');

  const info = {
    transferSyntax: t('x00020010') || IMPLICIT_LE,
    sopClass: t('x00080016') || t('x00020002'),
    sopUID: t('x00080018'),
    studyUID: t('x0020000d'),
    seriesUID: t('x0020000e'),
    frameOfReferenceUID: t('x00200052'),
    seriesNumber: n('x00200011'),
    seriesDescription: t('x0008103e'),
    studyDescription: t('x00081030'),
    modality: t('x00080060'),
    manufacturer: t('x00080070'),
    model: t('x00081090'),
    institution: t('x00080080'),
    bodyPart: t('x00180015'),
    patientName: personName(t('x00100010')),
    patientId: t('x00100020'),
    patientBirthDate: t('x00100030'),
    patientSex: t('x00100040'),
    studyDate: t('x00080020'),
    studyTime: t('x00080030'),
    acquisitionNumber: n('x00200012'),
    echoNumber: n('x00180086'),
    temporalPosition: n('x00200100'),
    imageType: t('x00080008'),

    rows: uint16(ds, 'x00280010'),
    columns: uint16(ds, 'x00280011'),
    frames: n('x00280008') || 1,
    samplesPerPixel: uint16(ds, 'x00280002') || 1,
    photometric: t('x00280004') || 'MONOCHROME2',
    planarConfiguration: uint16(ds, 'x00280006') || 0,
    bitsAllocated: uint16(ds, 'x00280100'),
    bitsStored: uint16(ds, 'x00280101'),
    highBit: uint16(ds, 'x00280102'),
    pixelRepresentation: uint16(ds, 'x00280103') || 0,

    slope: n('x00281053') ?? 1,
    intercept: n('x00281052') ?? 0,
    rescaleType: t('x00281054'),
    windowCenter: n('x00281050'),
    windowWidth: n('x00281051'),

    // For X-ray the detector spacing is better than nothing, but it is not the size in the patient.
    pixelSpacing: pixelSpacing || imagerSpacing,
    pixelSpacingFromDetector: !pixelSpacing && !!imagerSpacing,
    sliceThickness: n('x00180050'),
    spacingBetweenSlices: n('x00180088'),
    imagePosition: ns('x00200032'),
    imageOrientation: ns('x00200037'),
    instanceNumber: n('x00200013'),
    sliceLocation: n('x00201041'),
    frameTime: n('x00181063'),
    hasPixelData: !!ds.elements.x7fe00010,
  };
  const perFrame = perFrameInfo(ds, dec);
  if (perFrame) info.perFrame = perFrame;
  if (info.sopClass === SOP_ENCAPSULATED_PDF) info.encapsulatedPdf = true;
  return info;
}

export function readDicomInfo(bytes) {
  // Enhanced multi-frame keeps the per-frame geometry in sequences before the pixel data, so
  // stopping at the pixel data loses nothing.
  return infoFromDataSet(parseDataSet(bytes, { headerOnly: true }));
}

// Every readable tag, for the "DICOM tags" panel.
export function listTags(bytes, limit = 600) {
  const ds = parseDataSet(bytes, { headerOnly: true });
  const dec = decoderFor(text(ds, 'x00080005', new TextDecoder('windows-1252')));
  const out = [];
  for (const key of Object.keys(ds.elements).sort()) {
    if (out.length >= limit) break;
    const el = ds.elements[key];
    const tag = `(${key.slice(1, 5)},${key.slice(5)})`.toUpperCase();
    let value;
    if (el.items) value = `[${el.items.length}]`;
    else if (el.length === 0) value = '';
    else if (['US', 'SS'].includes(el.vr) && el.length === 2) value = String(el.vr === 'US' ? ds.uint16(key) : ds.int16(key));
    else if (['UL', 'SL'].includes(el.vr) && el.length === 4) value = String(el.vr === 'UL' ? ds.uint32(key) : ds.int32(key));
    else if (el.length > 256 || ['OB', 'OW', 'OF', 'UN'].includes(el.vr)) value = `<${el.length} bytes>`;
    else {
      value = text(ds, key, dec) || '';
      if (/[\x00-\x08\x0e-\x1f]/.test(value)) value = `<${el.length} bytes>`;
    }
    out.push({ tag, vr: el.vr || '', value });
  }
  return out;
}

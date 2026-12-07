// Writes small DICOM files for the tests. Everything here is invented data.
import { deflateRawSync } from 'node:zlib';

export const TS = {
  implicit: '1.2.840.10008.1.2',
  explicit: '1.2.840.10008.1.2.1',
  deflated: '1.2.840.10008.1.2.1.99',
  bigEndian: '1.2.840.10008.1.2.2',
  jpegBaseline: '1.2.840.10008.1.2.4.50',
  jpegLossless: '1.2.840.10008.1.2.4.70',
  jpegLs: '1.2.840.10008.1.2.4.80',
  j2k: '1.2.840.10008.1.2.4.90',
  rle: '1.2.840.10008.1.2.5',
};

const LONG = new Set(['OB', 'OW', 'OF', 'SQ', 'UT', 'UN']);
const encoder = new TextEncoder();

const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

const bytesOf = (size, write) => {
  const out = new Uint8Array(size);
  write(new DataView(out.buffer));
  return out;
};

function valueBytes(vr, value, little) {
  if (value instanceof Uint8Array) return value;
  if (vr === 'US' || vr === 'SS' || vr === 'UL' || vr === 'SL') {
    const list = [].concat(value);
    const size = vr === 'UL' || vr === 'SL' ? 4 : 2;
    return bytesOf(list.length * size, (view) =>
      list.forEach((n, i) => {
        if (vr === 'US') view.setUint16(i * 2, n, little);
        else if (vr === 'SS') view.setInt16(i * 2, n, little);
        else if (vr === 'UL') view.setUint32(i * 4, n, little);
        else view.setInt32(i * 4, n, little);
      })
    );
  }
  const text = Array.isArray(value) ? value.join('\\') : String(value);
  return encoder.encode(text);
}

function pad(bytes, vr) {
  if (bytes.length % 2 === 0) return bytes;
  return concat([bytes, new Uint8Array([vr === 'UI' || LONG.has(vr) ? 0 : 0x20])]);
}

const tagBytes = (tag, little) =>
  bytesOf(4, (view) => {
    view.setUint16(0, parseInt(tag.slice(0, 4), 16), little);
    view.setUint16(2, parseInt(tag.slice(4), 16), little);
  });

const u32 = (n, little = true) => bytesOf(4, (view) => view.setUint32(0, n, little));

const item = (data) => concat([tagBytes('FFFEE000', true), u32(data.length), data]);

function element([tag, vr, value], { explicit, little }) {
  let data;
  let undefinedLength = false;
  if (vr === 'SQ') {
    data = concat(value.map((elements) => item(dataset(elements, { explicit, little }))));
  } else if (value?.encapsulated) {
    data = concat([item(new Uint8Array(0)), ...value.encapsulated.map((f) => item(pad(f, 'OB'))), tagBytes('FFFEE0DD', true), u32(0)]);
    undefinedLength = true;
  } else {
    data = pad(valueBytes(vr, value, little), vr);
  }
  const length = undefinedLength ? 0xffffffff : data.length;
  if (!explicit) return concat([tagBytes(tag, little), u32(length, little), data]);
  const name = encoder.encode(vr);
  if (LONG.has(vr)) return concat([tagBytes(tag, little), name, new Uint8Array(2), u32(length, little), data]);
  return concat([tagBytes(tag, little), name, bytesOf(2, (view) => view.setUint16(0, length, little)), data]);
}

const dataset = (elements, mode) => concat([...elements].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((e) => element(e, mode)));

export function dicomFile(elements, { transferSyntax = TS.explicit, preamble = true, sopClass = '1.2.840.10008.5.1.4.1.1.2' } = {}) {
  const explicit = transferSyntax !== TS.implicit;
  const little = transferSyntax !== TS.bigEndian;
  let body = dataset(elements, { explicit, little });
  if (transferSyntax === TS.deflated) body = new Uint8Array(deflateRawSync(body));
  if (!preamble) return body;
  const meta = dataset(
    [
      ['00020001', 'OB', new Uint8Array([0, 1])],
      ['00020002', 'UI', sopClass],
      ['00020003', 'UI', '1.2.3.4'],
      ['00020010', 'UI', transferSyntax],
    ],
    { explicit: true, little: true }
  );
  const groupLength = element(['00020000', 'UL', meta.length], { explicit: true, little: true });
  return concat([new Uint8Array(128), encoder.encode('DICM'), groupLength, meta, body]);
}

/** Raw little- (or big-) endian bytes of a typed array. */
export function pixelBytes(array, little = true) {
  if (array.BYTES_PER_ELEMENT === 1) return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  return bytesOf(array.length * 2, (view) => array.forEach((v, i) => view.setUint16(i * 2, v & 0xffff, little)));
}

/** The elements of one image. `pixels` is a typed array, or { encapsulated: [Uint8Array] }. */
export function imageElements({
  rows,
  columns,
  pixels,
  bits = 16,
  stored = bits,
  signed = false,
  samples = 1,
  photometric = samples === 3 ? 'RGB' : 'MONOCHROME2',
  frames,
  little = true,
  modality = 'CT',
  extra = [],
}) {
  const list = [
    ['00080060', 'CS', modality],
    ['00280002', 'US', samples],
    ['00280004', 'CS', photometric],
    ['00280010', 'US', rows],
    ['00280011', 'US', columns],
    ['00280100', 'US', bits],
    ['00280101', 'US', stored],
    ['00280102', 'US', stored - 1],
    ['00280103', 'US', signed ? 1 : 0],
    ['7FE00010', bits > 8 && !pixels?.encapsulated ? 'OW' : 'OB', pixels?.encapsulated ? pixels : pixelBytes(pixels, little)],
    ...extra,
  ];
  if (frames) list.push(['00280008', 'IS', frames]);
  if (samples === 3) list.push(['00280006', 'US', 0]);
  return list;
}

/** One CT slice with its place in the patient. */
export function ctSlice({
  index,
  rows = 8,
  columns = 10,
  position = [0, 0, index * 2],
  orientation = [1, 0, 0, 0, 1, 0],
  spacing = [0.5, 0.5],
  series = '1.2.3.100',
  value = (u, v) => index * 100 + v * 10 + u,
  slope = 1,
  intercept = 0,
  extra = [],
  transferSyntax,
}) {
  const pixels = new Int16Array(rows * columns);
  for (let v = 0; v < rows; v++) for (let u = 0; u < columns; u++) pixels[v * columns + u] = value(u, v);
  return dicomFile(
    imageElements({
      rows,
      columns,
      pixels,
      signed: true,
      extra: [
        ['00100010', 'PN', 'ORNEK^HASTA'],
        ['00100020', 'LO', 'TEST-1'],
        ['0020000D', 'UI', '1.2.3.10'],
        ['0020000E', 'UI', series],
        ['00200013', 'IS', index + 1],
        ['00200032', 'DS', position],
        ['00200037', 'DS', orientation],
        ['00280030', 'DS', spacing],
        ['00281052', 'DS', intercept],
        ['00281053', 'DS', slope],
        ...extra,
      ],
    }),
    { transferSyntax }
  );
}

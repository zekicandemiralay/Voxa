// Pixel data -> typed arrays, for every transfer syntax the app supports.
//
// decodeFrames(bytes) returns { info, frames: [TypedArray] }. Grayscale frames
// hold the stored values (rescale slope/intercept NOT applied); colour frames
// are RGB, 3 bytes per pixel.
import dicomParser from 'dicom-parser';
import jpeg from 'jpeg-js';
import { Decoder as LosslessDecoder } from 'jpeg-lossless-decoder-js';
import { parseDataSet, infoFromDataSet, EXPLICIT_BE } from './parse.js';
import { loadCharls, loadOpenJpeg } from './codecs.js';

const UNCOMPRESSED = new Set([
  '1.2.840.10008.1.2',
  '1.2.840.10008.1.2.1',
  '1.2.840.10008.1.2.1.99',
  EXPLICIT_BE,
]);
const JPEG_BASELINE = new Set(['1.2.840.10008.1.2.4.50', '1.2.840.10008.1.2.4.51']);
const JPEG_LOSSLESS = new Set(['1.2.840.10008.1.2.4.57', '1.2.840.10008.1.2.4.70']);
const JPEG_LS = new Set(['1.2.840.10008.1.2.4.80', '1.2.840.10008.1.2.4.81']);
const JPEG_2000 = new Set([
  '1.2.840.10008.1.2.4.90',
  '1.2.840.10008.1.2.4.91',
  '1.2.840.10008.1.2.4.201', // HTJ2K
  '1.2.840.10008.1.2.4.202',
  '1.2.840.10008.1.2.4.203',
]);
const RLE = '1.2.840.10008.1.2.5';

export function isSupportedSyntax(uid) {
  return UNCOMPRESSED.has(uid) || JPEG_BASELINE.has(uid) || JPEG_LOSSLESS.has(uid) || JPEG_LS.has(uid) || JPEG_2000.has(uid) || uid === RLE;
}

export class UnsupportedDicomError extends Error {
  constructor(code, detail) {
    super(`${code}: ${detail}`);
    this.code = code;
    this.detail = detail;
  }
}

/** Which typed array holds one stored sample. */
export function arrayTypeFor(info) {
  if (info.bitsAllocated <= 8) return info.pixelRepresentation ? Int8Array : Uint8Array;
  if (info.bitsAllocated <= 16) return info.pixelRepresentation ? Int16Array : Uint16Array;
  return info.pixelRepresentation ? Int32Array : Uint32Array;
}

// Bits above BitsStored are not part of the value (some devices keep overlays there).
function cleanBits(frame, info) {
  const { bitsStored, bitsAllocated, pixelRepresentation } = info;
  if (!bitsStored || bitsStored >= bitsAllocated || bitsAllocated > 16) return frame;
  const shift = 32 - bitsStored;
  if (pixelRepresentation) {
    for (let i = 0; i < frame.length; i++) frame[i] = (frame[i] << shift) >> shift;
  } else {
    const mask = (1 << bitsStored) - 1;
    for (let i = 0; i < frame.length; i++) frame[i] &= mask;
  }
  return frame;
}

function typedCopy(bytes, Type, length) {
  const out = new Type(length);
  const view = new Uint8Array(out.buffer);
  view.set(bytes.subarray(0, Math.min(bytes.length, view.length)));
  return out;
}

function swapBytes(bytes, size) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i + size <= bytes.length; i += size) {
    for (let b = 0; b < size; b++) out[i + b] = bytes[i + size - 1 - b];
  }
  return out;
}

function nativeFrames(ds, info, wanted) {
  const el = ds.elements.x7fe00010;
  const { rows, columns, samplesPerPixel, bitsAllocated } = info;
  const pixels = rows * columns;
  const all = ds.byteArray.subarray(el.dataOffset, el.dataOffset + el.length);

  if (bitsAllocated === 1) {
    return wanted.map((f) => {
      const out = new Uint8Array(pixels);
      for (let i = 0; i < pixels; i++) {
        const bit = f * pixels + i;
        out[i] = (all[bit >> 3] >> (bit & 7)) & 1;
      }
      return out;
    });
  }

  const sampleBytes = Math.ceil(bitsAllocated / 8);
  // YBR_FULL_422 stores two Y samples for every Cb/Cr pair.
  const is422 = info.photometric === 'YBR_FULL_422';
  const frameBytes = is422 ? pixels * 2 * sampleBytes : pixels * samplesPerPixel * sampleBytes;
  const Type = arrayTypeFor(info);

  return wanted.map((f) => {
    const start = f * frameBytes;
    if (start + frameBytes > all.length + 1) throw new UnsupportedDicomError('truncated', `frame ${f + 1}`);
    let chunk = all.subarray(start, start + frameBytes);
    if (info.transferSyntax === EXPLICIT_BE && sampleBytes > 1) chunk = swapBytes(chunk, sampleBytes);
    if (is422) {
      const out = new Uint8Array(pixels * 3);
      for (let i = 0, o = 0; i + 3 < chunk.length; i += 4, o += 6) {
        out[o] = chunk[i];
        out[o + 1] = chunk[i + 2];
        out[o + 2] = chunk[i + 3];
        out[o + 3] = chunk[i + 1];
        out[o + 4] = chunk[i + 2];
        out[o + 5] = chunk[i + 3];
      }
      return out;
    }
    return cleanBits(typedCopy(chunk, Type, pixels * samplesPerPixel), info);
  });
}

// ---- encapsulated (compressed) --------------------------------------------

const startsJpeg = (bytes) => bytes[0] === 0xff && bytes[1] === 0xd8;
const startsJ2k = (bytes) => bytes[0] === 0xff && bytes[1] === 0x4f;

/** The compressed bytes of one frame, which may be split over several fragments. */
function encapsulatedFrame(ds, info, frame) {
  const el = ds.elements.x7fe00010;
  const fragments = el.fragments || [];
  if (!fragments.length) throw new UnsupportedDicomError('truncated', 'no pixel fragments');
  if (info.frames === 1) return dicomParser.readEncapsulatedPixelDataFromFragments(ds, el, 0, fragments.length);
  if (el.basicOffsetTable?.length) return dicomParser.readEncapsulatedImageFrame(ds, el, frame);
  if (fragments.length === info.frames) return dicomParser.readEncapsulatedPixelDataFromFragments(ds, el, frame, 1);
  // No offset table and several fragments per frame: a new frame starts where a codestream starts.
  const starts = [];
  for (let i = 0; i < fragments.length; i++) {
    const at = fragments[i].position;
    const head = ds.byteArray.subarray(at, at + 2);
    if (startsJpeg(head) || startsJ2k(head)) starts.push(i);
  }
  if (starts.length !== info.frames) throw new UnsupportedDicomError('fragments', `${fragments.length} fragments for ${info.frames} frames`);
  const end = frame + 1 < starts.length ? starts[frame + 1] : fragments.length;
  return dicomParser.readEncapsulatedPixelDataFromFragments(ds, el, starts[frame], end - starts[frame]);
}

export function decodeRle(data, info) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  const segments = view.getUint32(0, true);
  const offsets = [];
  for (let i = 0; i < segments; i++) offsets.push(view.getUint32(4 + i * 4, true));

  const pixels = info.rows * info.columns;
  const sampleBytes = info.bitsAllocated / 8;
  const spp = info.samplesPerPixel;
  const out = new Uint8Array(pixels * spp * sampleBytes);
  if (segments !== spp * sampleBytes) throw new UnsupportedDicomError('rle', `${segments} segments`);

  for (let s = 0; s < segments; s++) {
    const sample = Math.floor(s / sampleBytes);
    const byte = sampleBytes - 1 - (s % sampleBytes); // segments are most significant byte first
    let at = offsets[s];
    const end = s + 1 < segments ? offsets[s + 1] : data.length;
    let written = 0;
    const put = (value) => {
      out[(written * spp + sample) * sampleBytes + byte] = value;
      written++;
    };
    while (at < end && written < pixels) {
      const header = (data[at++] << 24) >> 24;
      if (header >= 0) {
        for (let i = 0; i <= header && at < end && written < pixels; i++) put(data[at++]);
      } else if (header !== -128) {
        const value = data[at++];
        for (let i = 0; i < 1 - header && written < pixels; i++) put(value);
      }
    }
  }
  const Type = arrayTypeFor(info);
  return cleanBits(new Type(out.buffer, 0, pixels * spp), info);
}

function decodeBaseline(data, info) {
  let image;
  try {
    image = jpeg.decode(data, {
      useTArray: true,
      formatAsRGBA: false,
      colorTransform: info.samplesPerPixel === 3 ? info.photometric !== 'RGB' : undefined,
      maxMemoryUsageInMB: 1024,
    });
  } catch (err) {
    throw new UnsupportedDicomError('jpeg', err.message);
  }
  const pixels = info.rows * info.columns;
  if (info.samplesPerPixel === 3) return image.data.slice(0, pixels * 3);
  const out = new Uint8Array(pixels);
  for (let i = 0; i < pixels; i++) out[i] = image.data[i * 3];
  return out;
}

function decodeLossless(data, info) {
  const pixels = info.rows * info.columns * info.samplesPerPixel;
  const wide = info.bitsAllocated > 8;
  const decoder = new LosslessDecoder();
  const copy = data.slice();
  const decoded = decoder.decode(copy.buffer, copy.byteOffset, copy.length, wide ? 2 : 1);
  const buffer = decoded.buffer || decoded;
  const Type = arrayTypeFor(info);
  const out = new Type(pixels);
  const source = wide ? new Uint16Array(buffer, 0, pixels) : new Uint8Array(buffer, 0, pixels);
  out.set(source); // same bits; the constructor type decides the sign
  return cleanBits(out, info);
}

function fromDecodedBuffer(decoded, frameInfo, info) {
  const pixels = info.rows * info.columns * info.samplesPerPixel;
  const bytes = decoded.slice(); // the codec's heap is reused
  if (frameInfo.bitsPerSample <= 8) {
    return info.bitsAllocated <= 8 ? bytes.subarray(0, pixels) : arrayTypeFor(info).from(bytes.subarray(0, pixels));
  }
  const Type = info.pixelRepresentation ? Int16Array : Uint16Array;
  return cleanBits(new Type(bytes.buffer, 0, pixels), { ...info, bitsStored: info.bitsStored, bitsAllocated: 16 });
}

async function decodeWithCodec(data, info, kind) {
  const module = kind === 'jls' ? await loadCharls() : await loadOpenJpeg();
  const decoder = kind === 'jls' ? new module.JpegLSDecoder() : new module.J2KDecoder();
  try {
    decoder.getEncodedBuffer(data.length).set(data);
    decoder.decode();
    return fromDecodedBuffer(decoder.getDecodedBuffer(), decoder.getFrameInfo(), info);
  } catch (err) {
    throw new UnsupportedDicomError(kind, String(err?.message || err));
  } finally {
    decoder.delete?.();
  }
}

async function encapsulatedFrames(ds, info, wanted) {
  const ts = info.transferSyntax;
  const out = [];
  for (const f of wanted) {
    const data = encapsulatedFrame(ds, info, f);
    if (ts === RLE) out.push(decodeRle(data, info));
    else if (JPEG_BASELINE.has(ts)) out.push(decodeBaseline(data, info));
    else if (JPEG_LOSSLESS.has(ts)) out.push(decodeLossless(data, info));
    else if (JPEG_LS.has(ts)) out.push(await decodeWithCodec(data, info, 'jls'));
    else out.push(await decodeWithCodec(data, info, 'j2k'));
  }
  return out;
}

// ---- colour ------------------------------------------------------------------

function toRgb(frame, info, ds) {
  const pixels = info.rows * info.columns;
  const { photometric } = info;

  if (photometric === 'PALETTE COLOR') {
    const luts = ['x00281201', 'x00281202', 'x00281203'].map((tag, c) => {
      const el = ds.elements[tag];
      const descriptorTag = `x002811${['01', '02', '03'][c]}`;
      const entries = ds.uint16(descriptorTag, 0) || 65536;
      const first = ds.uint16(descriptorTag, 1) || 0;
      const bits = ds.uint16(descriptorTag, 2) || 16;
      if (!el) throw new UnsupportedDicomError('palette', 'missing lookup table');
      const values = new Uint8Array(entries);
      for (let i = 0; i < entries; i++) {
        if (el.length >= entries * 2) {
          const v = ds.byteArray[el.dataOffset + i * 2] | (ds.byteArray[el.dataOffset + i * 2 + 1] << 8);
          values[i] = bits > 8 ? v >> 8 : v & 0xff;
        } else {
          values[i] = ds.byteArray[el.dataOffset + i];
        }
      }
      return { values, first };
    });
    const out = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) {
      for (let c = 0; c < 3; c++) {
        const { values, first } = luts[c];
        out[i * 3 + c] = values[Math.max(0, Math.min(values.length - 1, frame[i] - first))];
      }
    }
    return out;
  }

  let rgb = frame instanceof Uint8Array ? frame : Uint8Array.from(frame, (v) => v >> Math.max(0, (info.bitsStored || 8) - 8));
  const native = UNCOMPRESSED.has(info.transferSyntax) || info.transferSyntax === RLE;
  if (info.planarConfiguration === 1 && native && photometric !== 'YBR_FULL_422') {
    const interleaved = new Uint8Array(pixels * 3);
    for (let i = 0; i < pixels; i++) {
      interleaved[i * 3] = rgb[i];
      interleaved[i * 3 + 1] = rgb[pixels + i];
      interleaved[i * 3 + 2] = rgb[pixels * 2 + i];
    }
    rgb = interleaved;
  }
  // The JPEG and JPEG 2000 decoders already hand back RGB for their YBR variants.
  if (photometric.startsWith('YBR_FULL') && native) {
    const out = new Uint8ClampedArray(pixels * 3);
    for (let i = 0; i < pixels * 3; i += 3) {
      const y = rgb[i];
      const cb = rgb[i + 1] - 128;
      const cr = rgb[i + 2] - 128;
      out[i] = y + 1.402 * cr;
      out[i + 1] = y - 0.344136 * cb - 0.714136 * cr;
      out[i + 2] = y + 1.772 * cb;
    }
    rgb = new Uint8Array(out.buffer);
  }
  return rgb;
}

// ---- entry point --------------------------------------------------------------

/**
 * @param {Uint8Array} bytes a whole DICOM file
 * @param {{frames?: number[]}} options which frames to decode (default: all)
 */
export async function decodeFrames(bytes, options = {}) {
  const ds = parseDataSet(bytes);
  const info = infoFromDataSet(ds);
  const el = ds.elements.x7fe00010;
  if (!el) throw new UnsupportedDicomError('nopixels', info.modality || '');
  if (!info.rows || !info.columns || !info.bitsAllocated) throw new UnsupportedDicomError('noheader', 'missing image size');
  if (!isSupportedSyntax(info.transferSyntax)) throw new UnsupportedDicomError('syntax', info.transferSyntax);

  const wanted = options.frames || Array.from({ length: info.frames }, (_, i) => i);
  let frames = el.encapsulatedPixelData ? await encapsulatedFrames(ds, info, wanted) : nativeFrames(ds, info, wanted);

  const color = info.samplesPerPixel === 3 || info.photometric === 'PALETTE COLOR';
  if (color) frames = frames.map((f) => toRgb(f, info, ds));
  return { info, frames, color };
}

/** The bytes of a PDF wrapped in a DICOM object. */
export function encapsulatedPdf(bytes) {
  const ds = parseDataSet(bytes);
  const el = ds.elements.x00420011;
  if (!el) return null;
  return ds.byteArray.slice(el.dataOffset, el.dataOffset + el.length);
}

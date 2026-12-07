// Loads the WebAssembly decoders from disk, and offers encoders to make test data.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createExtractorFromData } from 'node-unrar-js';
import { setCodecLoaders } from '../../src/core/dicom/codecs.js';
import { setRarLoader } from '../../src/core/archive.js';

const require = createRequire(import.meta.url);
const wasm = (id) => readFileSync(require.resolve(id));

setCodecLoaders({
  charls: async () => require('@cornerstonejs/codec-charls/decodewasmjs')({ wasmBinary: wasm('@cornerstonejs/codec-charls/decodewasm') }),
  openJpeg: async () => require('@cornerstonejs/codec-openjpeg/decodewasmjs')({ wasmBinary: wasm('@cornerstonejs/codec-openjpeg/decodewasm') }),
});

setRarLoader(async () => {
  const file = wasm('node-unrar-js/esm/js/unrar.wasm');
  return { createExtractorFromData, wasmBinary: file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength) };
});

async function encode(kind, pixels, { width, height, bitsPerSample }) {
  const packageName = kind === 'charls' ? '@cornerstonejs/codec-charls' : '@cornerstonejs/codec-openjpeg';
  const library = await require(`${packageName}/wasmjs`)({ wasmBinary: wasm(`${packageName}/wasm`) });
  const encoder = kind === 'charls' ? new library.JpegLSEncoder() : new library.J2KEncoder();
  const frame = { width, height, bitsPerSample, componentCount: 1, isSigned: false };
  const target = encoder.getDecodedBuffer(frame);
  if (kind !== 'charls') encoder.setDecompositions(3); // the test images are tiny
  target.set(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
  encoder.encode();
  return new Uint8Array(encoder.getEncodedBuffer()).slice();
}

export const encodeJpegLs = (pixels, frame) => encode('charls', pixels, frame);
export const encodeJ2k = (pixels, frame) => encode('openjpeg', pixels, frame);

/**
 * A minimal lossless JPEG (process 14, predictor 1) encoder for 16-bit grayscale,
 * using one fixed Huffman table with 5-bit codes for the 17 difference categories.
 */
export function encodeJpegLossless(pixels, width, height, precision = 16) {
  const bytes = [];
  const marker = (code, payload = []) => {
    bytes.push(0xff, code);
    if (code === 0xd8 || code === 0xd9) return;
    const length = payload.length + 2;
    bytes.push(length >> 8, length & 0xff, ...payload);
  };
  marker(0xd8);
  const counts = new Array(16).fill(0);
  counts[4] = 17; // seventeen codes of length 5
  marker(0xc4, [0x00, ...counts, ...Array.from({ length: 17 }, (_, i) => i)]);
  marker(0xc3, [precision, height >> 8, height & 0xff, width >> 8, width & 0xff, 1, 1, 0x11, 0]);
  marker(0xda, [1, 1, 0x00, 1, 0, 0]);

  let buffer = 0;
  let filled = 0;
  const put = (value, size) => {
    for (let i = size - 1; i >= 0; i--) {
      buffer = (buffer << 1) | ((value >> i) & 1);
      if (++filled === 8) {
        bytes.push(buffer);
        if (buffer === 0xff) bytes.push(0x00);
        buffer = 0;
        filled = 0;
      }
    }
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const predicted = x > 0 ? pixels[y * width + x - 1] : y > 0 ? pixels[(y - 1) * width] : 1 << (precision - 1);
      const difference = pixels[y * width + x] - predicted;
      let category = 0;
      while (Math.abs(difference) >= 1 << category) category++;
      put(category, 5);
      if (category) put(difference > 0 ? difference : difference + (1 << category) - 1, category);
    }
  }
  while (filled) put(1, 1);
  marker(0xd9);
  return Uint8Array.from(bytes);
}

/** DICOM RLE of one frame: one segment per byte of each sample, high byte first. */
export function encodeRle(pixels) {
  const bytesPerSample = pixels.BYTES_PER_ELEMENT;
  const segments = [];
  for (let b = bytesPerSample - 1; b >= 0; b--) {
    const plane = Uint8Array.from(pixels, (v) => (v >> (8 * b)) & 0xff);
    const out = [];
    let i = 0;
    while (i < plane.length) {
      let run = 1;
      while (i + run < plane.length && plane[i + run] === plane[i] && run < 128) run++;
      if (run > 1) {
        out.push(257 - run, plane[i]);
        i += run;
      } else {
        const start = i;
        while (i < plane.length && i - start < 128 && !(i + 1 < plane.length && plane[i] === plane[i + 1])) i++;
        out.push(i - start - 1, ...plane.subarray(start, i));
      }
    }
    if (out.length % 2) out.push(0);
    segments.push(out);
  }
  const header = new Uint8Array(64);
  const view = new DataView(header.buffer);
  view.setUint32(0, segments.length, true);
  let offset = 64;
  segments.forEach((segment, i) => {
    view.setUint32(4 + i * 4, offset, true);
    offset += segment.length;
  });
  return Uint8Array.from([...header, ...segments.flat()]);
}

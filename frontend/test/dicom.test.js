import test from 'node:test';
import assert from 'node:assert/strict';
import jpeg from 'jpeg-js';
import './helpers/codecs.js';
import { encodeJ2k, encodeJpegLossless, encodeJpegLs, encodeRle } from './helpers/codecs.js';
import { TS, ctSlice, dicomFile, imageElements, pixelBytes } from './helpers/dicom.js';
import { listTags, readDicomInfo } from '../src/core/dicom/parse.js';
import { decodeFrames, encapsulatedPdf } from '../src/core/dicom/decode.js';

const W = 32;
const H = 24;
// A ramp with a few sharp steps, using most of 12 bits.
const sample = () => Uint16Array.from({ length: W * H }, (_, i) => ((i % W) * 97 + Math.floor(i / W) * 41 + (i % 7 === 0 ? 900 : 0)) & 0x0fff);

const gray = (pixels, transferSyntax, extra = {}) => dicomFile(imageElements({ rows: H, columns: W, pixels, stored: 12, ...extra }), { transferSyntax });

test('reads the header', () => {
  const info = readDicomInfo(ctSlice({ index: 3, slope: 2, intercept: -1000 }));
  assert.equal(info.modality, 'CT');
  assert.equal(info.rows, 8);
  assert.equal(info.columns, 10);
  assert.deepEqual(info.pixelSpacing, [0.5, 0.5]);
  assert.deepEqual(info.imagePosition, [0, 0, 6]);
  assert.equal(info.slope, 2);
  assert.equal(info.intercept, -1000);
  // "Family^Given" is shown the way people say it.
  assert.equal(info.patientName, 'HASTA ORNEK');
  assert.ok(info.hasPixelData);
});

test('reads Turkish names in ISO_IR 148', () => {
  // Ş = 0xDE, ğ = 0xF0, ı = 0xFD in Latin-5
  const name = new Uint8Array([0xde, 0x61, 0x68, 0x69, 0x6e, 0x5e, 0x41, 0xf0, 0x63, 0xfd, 0x6b]);
  const file = dicomFile([
    ['00080005', 'CS', 'ISO_IR 148'],
    ['00100010', 'PN', name],
  ]);
  assert.equal(readDicomInfo(file).patientName, 'Ağcık Şahin');
});

test('reads implicit, big endian, deflated and preamble-less files', async () => {
  const pixels = sample();
  for (const transferSyntax of [TS.implicit, TS.explicit, TS.bigEndian, TS.deflated]) {
    const file = gray(pixels, transferSyntax, { little: transferSyntax !== TS.bigEndian });
    const { frames, info } = await decodeFrames(file);
    assert.equal(info.columns, W, transferSyntax);
    assert.deepEqual([...frames[0]], [...pixels], transferSyntax);
  }
  const bare = dicomFile(imageElements({ rows: H, columns: W, pixels }), { transferSyntax: TS.implicit, preamble: false });
  assert.deepEqual([...(await decodeFrames(bare)).frames[0]], [...pixels]);
});

test('sign-extends signed values stored in fewer than 16 bits', async () => {
  const stored = Uint16Array.from([0x0fff, 0x0800, 0x07ff, 0x0001]);
  const file = dicomFile(imageElements({ rows: 2, columns: 2, pixels: stored, stored: 12, signed: true }));
  assert.deepEqual([...(await decodeFrames(file)).frames[0]], [-1, -2048, 2047, 1]);
});

test('decodes RLE', async () => {
  const pixels = sample();
  const file = gray({ encapsulated: [encodeRle(pixels)] }, TS.rle);
  assert.deepEqual([...(await decodeFrames(file)).frames[0]], [...pixels]);
});

test('decodes lossless JPEG', async () => {
  const pixels = sample();
  const file = gray({ encapsulated: [encodeJpegLossless(pixels, W, H, 12)] }, TS.jpegLossless);
  assert.deepEqual([...(await decodeFrames(file)).frames[0]], [...pixels]);
});

test('decodes JPEG-LS', async () => {
  const pixels = sample();
  const encoded = await encodeJpegLs(pixels, { width: W, height: H, bitsPerSample: 12 });
  const file = gray({ encapsulated: [encoded] }, TS.jpegLs);
  assert.deepEqual([...(await decodeFrames(file)).frames[0]], [...pixels]);
});

test('decodes JPEG 2000', async () => {
  const pixels = sample();
  const encoded = await encodeJ2k(pixels, { width: W, height: H, bitsPerSample: 12 });
  const file = gray({ encapsulated: [encoded] }, TS.j2k);
  assert.deepEqual([...(await decodeFrames(file)).frames[0]], [...pixels]);
});

test('decodes baseline JPEG colour frames, several of them', async () => {
  const frame = (r, g, b) => {
    const data = new Uint8Array(W * H * 4);
    for (let i = 0; i < W * H; i++) data.set([r, g, b, 255], i * 4);
    return new Uint8Array(jpeg.encode({ data, width: W, height: H }, 95).data);
  };
  const file = dicomFile(imageElements({ rows: H, columns: W, bits: 8, samples: 3, photometric: 'YBR_FULL_422', frames: 2, pixels: { encapsulated: [frame(200, 40, 40), frame(20, 180, 60)] } }), {
    transferSyntax: TS.jpegBaseline,
  });
  const { frames, color } = await decodeFrames(file);
  assert.ok(color);
  assert.equal(frames.length, 2);
  for (const [n, expected] of [[0, [200, 40, 40]], [1, [20, 180, 60]]]) {
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(frames[n][c] - expected[c]) <= 4, `frame ${n} channel ${c}: ${frames[n][c]}`);
  }
  assert.equal((await decodeFrames(file, { frames: [1] })).frames.length, 1);
});

test('converts uncompressed RGB, planar and YBR to RGB', async () => {
  const rgb = Uint8Array.from([255, 0, 0, 0, 255, 0, 0, 0, 255, 10, 20, 30]);
  const plain = dicomFile(imageElements({ rows: 2, columns: 2, bits: 8, samples: 3, pixels: rgb }));
  assert.deepEqual([...(await decodeFrames(plain)).frames[0]], [...rgb]);

  const planar = Uint8Array.from([255, 0, 0, 10, 0, 255, 0, 20, 0, 0, 255, 30]);
  const elements = imageElements({ rows: 2, columns: 2, bits: 8, samples: 3, pixels: planar }).map((e) => (e[0] === '00280006' ? ['00280006', 'US', 1] : e));
  assert.deepEqual([...(await decodeFrames(dicomFile(elements))).frames[0]], [...rgb]);

  // Y=76, Cb=85, Cr=255 is pure red.
  const ybr = Uint8Array.from([76, 85, 255]);
  const file = dicomFile(imageElements({ rows: 1, columns: 1, bits: 8, samples: 3, photometric: 'YBR_FULL', pixels: ybr }));
  const out = (await decodeFrames(file)).frames[0];
  assert.ok(out[0] >= 253 && out[1] <= 2 && out[2] <= 2, [...out].join());
});

test('looks palette colour up', async () => {
  const table = (values) => pixelBytes(Uint16Array.from(values, (v) => v << 8));
  const file = dicomFile(
    imageElements({
      rows: 1,
      columns: 2,
      bits: 8,
      photometric: 'PALETTE COLOR',
      pixels: Uint8Array.from([0, 1]),
      extra: [
        ['00281101', 'US', [2, 0, 16]],
        ['00281102', 'US', [2, 0, 16]],
        ['00281103', 'US', [2, 0, 16]],
        ['00281201', 'OW', table([10, 200])],
        ['00281202', 'OW', table([20, 150])],
        ['00281203', 'OW', table([30, 100])],
      ],
    })
  );
  assert.deepEqual([...(await decodeFrames(file)).frames[0]], [10, 20, 30, 200, 150, 100]);
});

test('says which compression it cannot read', async () => {
  const file = gray({ encapsulated: [new Uint8Array(4)] }, '1.2.840.10008.1.2.4.100');
  await assert.rejects(decodeFrames(file), (err) => err.code === 'syntax' && err.detail === '1.2.840.10008.1.2.4.100');
});

test('unwraps a PDF and lists tags', () => {
  const pdf = new TextEncoder().encode('%PDF-1.4 test\n');
  const file = dicomFile([['00420011', 'OB', pdf]], { sopClass: '1.2.840.10008.5.1.4.1.1.104.1' });
  assert.equal(new TextDecoder().decode(encapsulatedPdf(file)).slice(0, 8), '%PDF-1.4');

  const tags = listTags(ctSlice({ index: 0 }));
  assert.equal(tags.find((t) => t.tag === '(0028,0010)').value, '8');
  assert.equal(tags.find((t) => t.tag === '(0008,0060)').value, 'CT');
});

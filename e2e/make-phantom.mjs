// An invented patient for end-to-end tests: a head with a skull and a jaw with
// teeth (CT), a surface scan of those teeth saved in its own coordinates, an
// X-ray, an ultrasound clip, a PDF report and a photo.
//   node make-phantom.mjs <output folder>
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { dicomFile, imageElements, TS } from '../frontend/test/helpers/dicom.js';
import { encodeRle } from '../frontend/test/helpers/codecs.js';
import { isosurface } from '../frontend/src/core/mesh.js';
import { writeStl } from '../frontend/src/core/stl.js';
import { Volume } from '../frontend/src/core/volume.js';

export const NAME = 'DENEME^FANTOM';

// A rigid transform: the scan's coordinates -> patient coordinates.
export function scanToPatient() {
  const [a, b] = [0.5, -0.3];
  const rz = [[Math.cos(a), -Math.sin(a), 0], [Math.sin(a), Math.cos(a), 0], [0, 0, 1]];
  const rx = [[1, 0, 0], [0, Math.cos(b), -Math.sin(b)], [0, Math.sin(b), Math.cos(b)]];
  const r = rz.map((row) => [0, 1, 2].map((c) => row[0] * rx[0][c] + row[1] * rx[1][c] + row[2] * rx[2][c]));
  const t = [14, -9, 22];
  return [r[0][0], r[1][0], r[2][0], 0, r[0][1], r[1][1], r[2][1], 0, r[0][2], r[1][2], r[2][2], 0, ...t, 1];
}

const SPACING = 0.5;
const DIMS = [200, 200, 140];
const ORIGIN = [-49.75, -49.75, -34.75];

const smooth = (signed) => Math.min(1, Math.max(0, 0.5 + signed / SPACING)); // 1 inside, 0 outside
const ellipsoid = (x, y, z, c, r) => (1 - Math.hypot((x - c[0]) / r[0], (y - c[1]) / r[1], (z - c[2]) / r[2])) * Math.min(...r);

// Fourteen teeth along a parabola; the front of the face is towards -y.
export const TEETH = Array.from({ length: 14 }, (_, n) => {
  const x = -23 + n * (46 / 13);
  return { x, y: -34 + 0.045 * x * x, radius: 1.5 + (n % 3) * 0.18, height: 9 + ((n * 5) % 4) * 0.7 };
});
const TOOTH_Z = -12;

function toothSigned(x, y, z) {
  let best = -100;
  for (const t of TEETH) {
    const radial = t.radius - Math.hypot(x - t.x, y - t.y);
    // A rounded crown with a cusp off to one side, so every tooth is different.
    const top = TOOTH_Z + t.height / 2 - 0.35 * Math.hypot(x - t.x - 0.5, y - t.y);
    const vertical = Math.min(top - z, z - (TOOTH_Z - t.height / 2));
    best = Math.max(best, Math.min(radial, vertical));
  }
  return best;
}

export function headValue(x, y, z) {
  const head = smooth(ellipsoid(x, y, z, [0, 0, 4], [45, 47, 46]));
  let value = -1000 + head * 1040;
  const skullOuter = smooth(ellipsoid(x, y, z, [0, 4, 8], [40, 41, 36]));
  const skullInner = smooth(ellipsoid(x, y, z, [0, 4, 8], [36, 37, 32]));
  value += (skullOuter - skullInner) * (z > -8 ? 900 : 0);
  // Jaw bone under the teeth.
  const jawY = -34 + 0.045 * x * x;
  const jaw = Math.min(5 - Math.abs(y - jawY), 27 - Math.abs(x), Math.min(z + 26, -14 - z));
  value += smooth(jaw) * (900 - value);
  value += smooth(toothSigned(x, y, z)) * (2200 - value);
  // A sinus filled with air.
  value += smooth(ellipsoid(x, y, z, [13, -18, 6], [7, 8, 7])) * (-1000 - value);
  return Math.round(value);
}

function png(width, height, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body) >>> 0, body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) raw.set(rgb(x, y), y * (width * 3 + 1) + 1 + x * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

function pdf(lines) {
  const content = `BT /F1 22 Tf 60 760 Td ${lines.map((l) => `(${l}) Tj 0 -32 Td`).join(' ')} ET`;
  const objects = [
    '<</Type/Catalog/Pages 2 0 R>>',
    '<</Type/Pages/Kids[3 0 R]/Count 1>>',
    '<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Resources<</Font<</F1 4 0 R>>>>/Contents 5 0 R>>',
    '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>',
    `<</Length ${content.length}>>stream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj${body}endobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

export function makePhantom(target) {
  const root = join(target, 'Fantom Vaka');
  const put = (path, bytes) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), bytes);
  };
  const patient = [
    ['00100010', 'PN', NAME],
    ['00100020', 'LO', 'E2E-0001'],
    ['00100030', 'DA', '19800101'],
    ['00100040', 'CS', 'O'],
    ['00080020', 'DA', '20260102'],
    ['0020000D', 'UI', '1.2.826.0.1.1'],
  ];

  const [nx, ny, nz] = DIMS;
  for (let k = 0; k < nz; k++) {
    const pixels = new Int16Array(nx * ny);
    const z = ORIGIN[2] + k * SPACING;
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) pixels[j * nx + i] = headValue(ORIGIN[0] + i * SPACING, ORIGIN[1] + j * SPACING, z);
    put(
      `CT/CT${String(k + 1).padStart(4, '0')}.dcm`,
      dicomFile(
        imageElements({
          rows: ny,
          columns: nx,
          pixels,
          signed: true,
          extra: [
            ...patient,
            ['0008103E', 'LO', 'Fantom BT'],
            ['0020000E', 'UI', '1.2.826.0.1.2'],
            ['00200011', 'IS', 1],
            ['00200013', 'IS', k + 1],
            ['00200032', 'DS', [ORIGIN[0], ORIGIN[1], z]],
            ['00200037', 'DS', [1, 0, 0, 0, 1, 0]],
            ['00280030', 'DS', [SPACING, SPACING]],
            ['00281050', 'DS', 400],
            ['00281051', 'DS', 2000],
            ['00281052', 'DS', 0],
            ['00281053', 'DS', 1],
          ],
        })
      )
    );
  }

  // The teeth as an intraoral scanner would give them: a surface, in its own coordinates.
  const fine = { dims: [240, 190, 64], spacing: [0.22, 0.22, 0.22], origin: [-26, -39, -18] };
  const data = new Int16Array(fine.dims[0] * fine.dims[1] * fine.dims[2]);
  for (let k = 0, p = 0; k < fine.dims[2]; k++) {
    for (let j = 0; j < fine.dims[1]; j++) {
      for (let i = 0; i < fine.dims[0]; i++, p++) {
        const [x, y, z] = [fine.origin[0] + i * 0.22, fine.origin[1] + j * 0.22, fine.origin[2] + k * 0.22];
        // Only what is above the gum line is seen by the scanner.
        data[p] = Math.round(Math.min(toothSigned(x, y, z), z - (TOOTH_Z - 2)) * 500);
      }
    }
  }
  const surface = isosurface(new Volume({ ...fine, axes: [[1, 0, 0], [0, 1, 0], [0, 0, 1]], data }), 0);
  const m = scanToPatient();
  // Inverse of the rigid transform: R^T (p - t)
  const moved = new Float32Array(surface.length);
  for (let i = 0; i < surface.length; i += 3) {
    const d = [surface[i] - m[12], surface[i + 1] - m[13], surface[i + 2] - m[14]];
    moved[i] = m[0] * d[0] + m[1] * d[1] + m[2] * d[2];
    moved[i + 1] = m[4] * d[0] + m[5] * d[1] + m[6] * d[2];
    moved[i + 2] = m[8] * d[0] + m[9] * d[1] + m[10] * d[2];
  }
  put('STL/ust-cene.stl', writeStl(moved));

  // A two-image X-ray series (RLE compressed) and a short colour ultrasound clip.
  for (let n = 0; n < 2; n++) {
    const pixels = new Uint16Array(256 * 200);
    for (let y = 0; y < 200; y++) {
      for (let x = 0; x < 256; x++) pixels[y * 256 + x] = Math.max(0, Math.round(3000 - 14 * Math.hypot(x - 128 - n * 30, y - 100))) + ((x ^ y) & 31);
    }
    put(
      `Rontgen/XR${n + 1}.dcm`,
      dicomFile(
        imageElements({
          rows: 200,
          columns: 256,
          modality: 'CR',
          stored: 12,
          pixels: { encapsulated: [encodeRle(pixels)] },
          extra: [...patient, ['0008103E', 'LO', 'Fantom grafi'], ['0020000E', 'UI', '1.2.826.0.1.3'], ['00200013', 'IS', n + 1], ['00181164', 'DS', [0.2, 0.2]]],
        }),
        { transferSyntax: TS.rle }
      )
    );
  }
  const frames = 12;
  const clip = new Uint8Array(160 * 120 * 3 * frames);
  for (let f = 0; f < frames; f++) {
    for (let y = 0; y < 120; y++) {
      for (let x = 0; x < 160; x++) {
        const lit = Math.hypot(x - 20 - f * 11, y - 60) < 14;
        clip.set(lit ? [240, 120, 40] : [x, y * 2, 40], (f * 160 * 120 + y * 160 + x) * 3);
      }
    }
  }
  put(
    'US/US1.dcm',
    dicomFile(imageElements({ rows: 120, columns: 160, bits: 8, samples: 3, frames, modality: 'US', pixels: clip, extra: [...patient, ['0008103E', 'LO', 'Fantom ultrason'], ['0020000E', 'UI', '1.2.826.0.1.4'], ['00181063', 'DS', 80]] }))
  );

  put('Rapor/rapor.pdf', pdf(['Voxa e2e test report', 'Invented data only']));
  put('Foto/foto.png', png(240, 160, (x, y) => [x, y, 200]));
  put('bilgi.json', Buffer.from(JSON.stringify({ patientInfo: { Name: NAME }, scanner: 'phantom' })));
  return root;
}

if (process.argv[1]?.endsWith('make-phantom.mjs')) {
  const target = process.argv[2];
  if (!target) throw new Error('give an output folder');
  console.log(makePhantom(target));
}

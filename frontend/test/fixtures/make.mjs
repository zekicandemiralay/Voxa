// Rebuilds the invented example case used by the tests:
//   node test/fixtures/make.mjs <output folder>
// then, with WinRAR, from inside that folder:
//   rar a -r -m5 ../case.rar "Örnek Vaka"
//   rar a -r -m5 -hpvoxa ../locked.rar "Örnek Vaka"
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ctSlice } from '../helpers/dicom.js';
import { writeStl } from '../../src/core/stl.js';

const target = process.argv[2];
if (!target) throw new Error('give an output folder');
const root = join(target, 'Örnek Vaka');
const put = (path, bytes) => {
  mkdirSync(join(root, path, '..'), { recursive: true });
  writeFileSync(join(root, path), bytes);
};

for (let index = 0; index < 6; index++) {
  put(`CT/IMG${String(index + 1).padStart(4, '0')}.dcm`, ctSlice({ index, rows: 16, columns: 16 }));
}
// A tetrahedron stands in for an intraoral scan.
const [a, b, c, d] = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [0, 0, 10]];
put('Model/upper.stl', writeStl(Float32Array.from([a, c, b, a, b, d, a, d, c, b, c, d].flat())));
put('Report/report.pdf', new TextEncoder().encode('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n'));
put('info.json', new TextEncoder().encode(`﻿${JSON.stringify({ patientInfo: { Name: 'ÖRNEK^HASTA' } })}`));
put('Thumbs.db', new Uint8Array([1, 2, 3]));
console.log(root);

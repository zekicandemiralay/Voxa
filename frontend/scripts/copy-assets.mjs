// pdf.js needs its character maps and standard fonts as plain files next to the app.
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = join(root, 'node_modules', 'pdfjs-dist');
const target = join(root, 'public');

mkdirSync(target, { recursive: true });
for (const folder of ['cmaps', 'standard_fonts']) {
  if (!existsSync(join(source, folder))) throw new Error(`pdfjs-dist/${folder} is missing; run npm install`);
  cpSync(join(source, folder), join(target, folder), { recursive: true });
}

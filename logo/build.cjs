// The Voxa mark: a block of voxels with a slice taken through it, on the suite's
// round badge. Writes the SVG masters here and the PNGs the apps use.
//   node logo/build.cjs      (needs mobile/node_modules for sharp)
const fs = require('fs');
const path = require('path');
const sharp = require(path.join(__dirname, '..', 'mobile', 'node_modules', 'sharp'));

const ROOT = path.join(__dirname, '..');

const A = 212; // half width of a block face
const B = 122; // half height of the diamond (isometric)
const H = 108; // height of each half of the cube
const CX = 512;

const pts = (list) => list.map(([x, y]) => `${x},${y}`).join(' ');
const diamond = (cy, a = A, b = B) => [[CX, cy - b], [CX + a, cy], [CX, cy + b], [CX - a, cy]];
const leftFace = (cy) => [[CX - A, cy], [CX, cy + B], [CX, cy + B + H], [CX - A, cy + H]];
const rightFace = (cy) => [[CX, cy + B], [CX + A, cy], [CX + A, cy + H], [CX, cy + B + H]];
const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
const line = (p, q) => `M${p[0].toFixed(1)} ${p[1].toFixed(1)}L${q[0].toFixed(1)} ${q[1].toFixed(1)}`;

// The seams between voxels: thirds across each face.
function seams(cy) {
  const [top, right, front, left] = diamond(cy);
  const parts = [];
  for (const t of [1 / 3, 2 / 3]) {
    parts.push(line(lerp(left, top, t), lerp(front, right, t)), line(lerp(top, right, t), lerp(left, front, t)));
    parts.push(line(lerp(left, front, t), [lerp(left, front, t)[0], lerp(left, front, t)[1] + H]));
    parts.push(line(lerp(front, right, t), [lerp(front, right, t)[0], lerp(front, right, t)[1] + H]));
  }
  return parts.join('');
}

const block = (cy) => `
  <polygon points="${pts(diamond(cy))}" fill="url(#face-top)"/>
  <polygon points="${pts(leftFace(cy))}" fill="url(#face-left)"/>
  <polygon points="${pts(rightFace(cy))}" fill="url(#face-right)"/>
  <path d="${seams(cy)}" stroke="#7d90ad" stroke-width="5" stroke-opacity="0.55" fill="none"/>
  <path d="M${CX - A} ${cy}L${CX} ${cy + B}L${CX + A} ${cy}M${CX} ${cy + B}V${cy + B + H}" stroke="#ffffff" stroke-width="6" stroke-opacity="0.7" fill="none"/>`;

const UPPER = 342;
const LOWER = 574;
const SLICE = 512;

const glyph = `
  <g filter="url(#shadow)">${block(LOWER)}</g>
  <g filter="url(#glowing)">
    <polygon points="${pts(diamond(SLICE, A * 1.27, B * 1.27))}" fill="url(#slice)" stroke="#a5f3fc" stroke-width="9" stroke-linejoin="round"/>
  </g>
  <g filter="url(#shadow)">${block(UPPER)}</g>`;

const flat = (color) => `
  <g fill="${color}">
    <polygon points="${pts([[CX, UPPER - B], [CX + A, UPPER], [CX + A, UPPER + H], [CX, UPPER + B + H], [CX - A, UPPER + H], [CX - A, UPPER]])}"/>
    <polygon points="${pts([[CX - A, LOWER], [CX, LOWER + B], [CX + A, LOWER], [CX + A, LOWER + H], [CX, LOWER + B + H], [CX - A, LOWER + H]])}"/>
  </g>
  <path d="M${CX - A * 1.27} ${SLICE}L${CX} ${SLICE + B * 1.27}L${CX + A * 1.27} ${SLICE}" fill="none" stroke="${color}" stroke-width="30" stroke-linecap="round" stroke-linejoin="round"/>`;

const defs = `
  <defs>
    <linearGradient id="bg" gradientUnits="userSpaceOnUse" x1="154" y1="82" x2="870" y2="973">
      <stop offset="0" stop-color="#5b6b8c"/><stop offset="0.45" stop-color="#2e3c5e"/><stop offset="1" stop-color="#0f172a"/>
    </linearGradient>
    <radialGradient id="glow" gradientUnits="userSpaceOnUse" cx="328" cy="225" r="768">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.28"/><stop offset="0.55" stop-color="#ffffff" stop-opacity="0.04"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="rim" x1="0.1" y1="0" x2="0.9" y2="1">
      <stop offset="0" stop-color="#ffffff" stop-opacity="0.5"/><stop offset="0.5" stop-color="#ffffff" stop-opacity="0.1"/><stop offset="1" stop-color="#ffffff" stop-opacity="0.24"/>
    </linearGradient>
    <linearGradient id="face-top" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#e4ecf6"/></linearGradient>
    <linearGradient id="face-left" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#dbe4f0"/><stop offset="1" stop-color="#c3cfe0"/></linearGradient>
    <linearGradient id="face-right" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#b4c2d7"/><stop offset="1" stop-color="#95a5bf"/></linearGradient>
    <linearGradient id="slice" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#67e8f9" stop-opacity="0.92"/><stop offset="1" stop-color="#0891b2" stop-opacity="0.88"/>
    </linearGradient>
    <filter id="shadow" x="-30%" y="-30%" width="160%" height="170%">
      <feDropShadow dx="0" dy="18" stdDeviation="20" flood-color="#020617" flood-opacity="0.5"/>
    </filter>
    <filter id="glowing" x="-30%" y="-50%" width="160%" height="200%">
      <feDropShadow dx="0" dy="0" stdDeviation="20" flood-color="#22d3ee" flood-opacity="0.75"/>
    </filter>
  </defs>`;

const svg = (viewBox, body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox}" width="1024" height="1024">${defs}${body}\n</svg>\n`;
const place = (scale, body) => `<g transform="translate(512 512) scale(${scale}) translate(-512 -512)">${body}</g>`;
const fullBleed = (x, size) => `<rect x="${x}" y="${x}" width="${size}" height="${size}" fill="url(#bg)"/><rect x="${x}" y="${x}" width="${size}" height="${size}" fill="url(#glow)"/>`;

const masters = {
  'voxa': svg('0 0 1024 1024', `
  <circle cx="512" cy="512" r="478" fill="url(#bg)"/>
  <circle cx="512" cy="512" r="478" fill="url(#glow)"/>
  <circle cx="512" cy="512" r="466" fill="none" stroke="url(#rim)" stroke-width="20"/>
  ${place(1.04, glyph)}`),
  // Android adaptive layers: 1024 px = the whole 108 dp layer.
  'voxa-background': svg('-256 -256 1536 1536', fullBleed(-256, 1536)),
  'voxa-foreground': svg('-256 -256 1536 1536', place(1.08, glyph)),
  'voxa-monochrome': svg('-256 -256 1536 1536', place(1.08, flat('#ffffff'))),
  'voxa-maskable': svg('-57 -57 1138 1138', fullBleed(-57, 1138) + place(1.02, glyph)),
};

async function png(name, size, file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp(Buffer.from(masters[name]), { density: 144 }).resize(size, size).png({ compressionLevel: 9 }).toFile(file);
}

(async () => {
  for (const [name, content] of Object.entries(masters)) fs.writeFileSync(path.join(__dirname, `${name}.svg`), content);
  await png('voxa', 1024, path.join(__dirname, 'voxa.png'));
  await png('voxa', 256, path.join(ROOT, 'frontend', 'public', 'logo.png'));
  await png('voxa', 192, path.join(ROOT, 'frontend', 'public', 'logo-192.png'));
  await png('voxa-maskable', 512, path.join(ROOT, 'frontend', 'public', 'logo-maskable.png'));
  await png('voxa', 1024, path.join(ROOT, 'desktop', 'logo.png'));
  for (const layer of ['background', 'foreground', 'monochrome']) await png(`voxa-${layer}`, 1024, path.join(ROOT, 'mobile', 'resources', 'launcher', `${layer}.png`));
  console.log('logo written');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

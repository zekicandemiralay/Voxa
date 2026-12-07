// An invented CT of two jaws: tooth rows that touch in places, bone around the
// roots, a lower jaw whose rising branches reach up to a joint under the skull
// base, and a neck bone that belongs to neither.
// Patient coordinates: +x = left, +y = back, +z = up. The bite is at z = 0.
import { Volume } from '../../src/core/volume.js';

export const LEVELS = { bone: 1000, teeth: 1800, enamel: 2200 };

const arch = (x) => -28 + 0.052 * x * x;

// Seven teeth a side: [x of the centre, radius]
const TEETH = [2.4, 7, 11.4, 15.2, 18.6, 22, 25.2].flatMap((x, n) => {
  const radius = [2.3, 2.1, 2.2, 2.3, 2.3, 2.9, 2.8][n];
  return [
    [-x, radius],
    [x, radius],
  ];
});

export const AT = {
  upperTooth: [2.4, arch(2.4), 4],
  lowerTooth: [-2.4, arch(2.4), -4],
  upperMolar: [22, arch(22), 4],
  lowerMolar: [22, arch(22), -4],
  upperBone: [11.4, arch(11.4), 14],
  upperBack: [26, arch(26), 14],
  lowerBone: [11.4, arch(11.4), -16],
  palate: [0, -14, 17],
  skullBase: [0, 0, 30],
  branch: [32, 24, 18],
  neck: [0, 34, 0],
};

function value(x, y, z) {
  if (Math.hypot(x / 46, y / 48, z / 42) > 1) return -1000;
  const side = Math.abs(x);
  let best = 40; // soft tissue
  const put = (inside, density) => {
    if (inside && density > best) best = density;
  };

  const fromArch = Math.abs(y - arch(x));
  const along = side <= 29;
  // Teeth: crowns either side of the bite, roots into the bone. Two pairs press together.
  for (const [cx, radius] of TEETH) {
    const r = Math.hypot(x - cx, y - arch(cx));
    if (r > radius) continue;
    const touching = Math.abs(cx) === 18.6 || Math.abs(cx) === 7;
    const gap = touching ? -0.2 : 0.5;
    put(z >= gap && z <= 12, z <= 5 ? 2600 : 2000);
    put(z <= -0.5 && z >= -12, z >= -5 ? 2600 : 2000);
  }
  // upper bone: it stops short of the lower jaw's rising branch, as in a head
  put(side <= 27 && fromArch <= 4.5 && z >= 7.5 && z <= 18, 1400);
  put(along && fromArch <= 4.5 && z <= -7.5 && z >= -21, 1400); // lower bone
  put(side <= 22 && y >= arch(x) && y <= 4 && z >= 15 && z <= 19, 1300); // palate
  // The back of the lower jaw runs from the body up to a head that ends below the skull base.
  const branch = side >= 28 && side <= 35;
  put(branch && y >= 8 && y <= 28 && z >= -21 && z <= -8, 1500);
  put(branch && y >= 20 && y <= 28 && z >= -21 && z <= 23, 1500);
  // Skull base, joined to the upper jaw by two struts.
  put(side <= 36 && y >= -6 && y <= 28 && z >= 26 && z <= 33, 1500);
  put(side >= 16 && side <= 20 && y >= -8 && y <= -2 && z >= 15 && z <= 27, 1300);
  put(Math.hypot(x, y - 34) <= 5 && z >= -30 && z <= 20, 1500); // neck bone, on its own
  return best;
}

export function makeHead({ spacing = 0.5 } = {}) {
  const origin = [-48, -50, -36];
  const dims = [96, 94, 74].map((mm) => Math.round(mm / spacing));
  const data = new Int16Array(dims[0] * dims[1] * dims[2]);
  let p = 0;
  for (let k = 0; k < dims[2]; k++) {
    for (let j = 0; j < dims[1]; j++) {
      for (let i = 0; i < dims[0]; i++) data[p++] = value(origin[0] + i * spacing, origin[1] + j * spacing, origin[2] + k * spacing);
    }
  }
  return new Volume({
    dims,
    spacing: [spacing, spacing, spacing],
    origin,
    axes: [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ],
    data,
    meta: { modality: 'CT' },
  });
}

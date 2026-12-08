// An invented CT of the invented jaw scan of jaw.js: enamel-dense where the scan shows a
// tooth, soft tissue where it shows gum, air above both.
import { Volume } from '../../src/core/volume.js';
import { findToothRegions } from '../../src/core/teeth.js';

const [X0, Y0, STEP] = [-40, -30, 0.25]; // the grid jaw.js draws its surface on
const [NX, NY] = [321, 289];

export function ctOfJaw(positions, jaw) {
  const up = jaw === 'upper' ? -1 : 1;
  const { region } = findToothRegions(positions, { jaw });
  const height = new Float32Array(NX * NY).fill(NaN);
  const tooth = new Uint8Array(NX * NY);
  for (let c = 0; c < positions.length / 3; c++) {
    const i = Math.round((positions[c * 3] - X0) / STEP);
    const j = Math.round((positions[c * 3 + 1] - Y0) / STEP);
    if (i < 0 || j < 0 || i >= NX || j >= NY) continue;
    height[j * NX + i] = up * positions[c * 3 + 2];
    if (region[c]) tooth[j * NX + i] = 1;
  }

  const spacing = 0.35;
  const dims = [Math.round(80 / spacing), Math.round(72 / spacing), Math.round(24 / spacing)];
  const origin = [X0, Y0, -12];
  const [nx, ny, nz] = dims;
  const sharp = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++) {
        const column = Math.min(NY - 1, Math.round((j * spacing) / STEP)) * NX + Math.min(NX - 1, Math.round((i * spacing) / STEP));
        const h = height[column];
        const z = up * (origin[2] + k * spacing);
        let value = -1000;
        if (!Number.isNaN(h)) {
          const tissue = tooth[column] && z > -2 ? 2600 : 60;
          value += (tissue + 1000) * Math.min(1, Math.max(0, 0.5 + (h - z) / spacing));
        }
        sharp[i + nx * (j + ny * k)] = value;
      }
    }
  }
  // A scanner's blur.
  const data = Int16Array.from(sharp);
  for (let k = 1; k < nz - 1; k++) {
    for (let j = 1; j < ny - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        const p = i + nx * (j + ny * k);
        data[p] = (sharp[p] * 2 + sharp[p - 1] + sharp[p + 1] + sharp[p - nx] + sharp[p + nx] + sharp[p - nx * ny] + sharp[p + nx * ny]) / 8;
      }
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

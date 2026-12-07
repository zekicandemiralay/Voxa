// Preparing a volume for the graphics card.
import * as THREE from 'three';

export const BLOCK = 8; // voxels per side of an empty-space block

/** Integer factor by which the volume must shrink to fit the voxel and texture limits. */
export function shrinkFactor(dims, { budget, maxSize }) {
  let factor = 1;
  const small = () => dims.map((n) => Math.max(1, Math.floor(n / factor)));
  while (small().reduce((a, b) => a * b, 1) > budget || Math.max(...small()) > maxSize) factor++;
  return factor;
}

export function voxelBudget(quality, touch) {
  if (quality === 'low') return 17_000_000;
  if (quality === 'high') return touch ? 70_000_000 : 520_000_000;
  return touch ? 24_000_000 : 150_000_000;
}

function texture(data, [x, y, z], type, filter) {
  const t = new THREE.Data3DTexture(data, x, y, z);
  t.format = THREE.RedFormat;
  t.type = type;
  t.minFilter = filter;
  t.magFilter = filter;
  t.wrapS = t.wrapT = t.wrapR = THREE.ClampToEdgeWrapping;
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return t;
}

/**
 * Voxels as half floats scaled to 0..1 between `low` and `high`, plus a coarse
 * texture holding the largest value near each block so rays can skip empty space.
 */
export function buildTextures(volume, low, high) {
  const [nx, ny, nz] = volume.dims;
  const data = volume.data;
  const scale = 1 / Math.max(1e-6, high - low);
  const voxels = new Uint16Array(nx * ny * nz);
  const grid = [Math.ceil(nx / BLOCK), Math.ceil(ny / BLOCK), Math.ceil(nz / BLOCK)];
  const [gx, gy, gz] = grid;
  const largest = new Float32Array(gx * gy * gz).fill(-Infinity);

  // Whole-number data goes through a lookup table, which is much faster.
  const integers = data instanceof Int16Array || data instanceof Uint16Array;
  let table = null;
  let offset = 0;
  if (integers) {
    offset = data instanceof Int16Array ? 32768 : 0;
    table = new Uint16Array(65536);
    for (let i = 0; i < 65536; i++) table[i] = THREE.DataUtils.toHalfFloat(Math.min(1, Math.max(0, (i - offset - low) * scale)));
  }

  let p = 0;
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      const row = gx * (((j / BLOCK) | 0) + gy * ((k / BLOCK) | 0));
      for (let i = 0; i < nx; i++, p++) {
        const v = data[p];
        voxels[p] = table ? table[v + offset] : THREE.DataUtils.toHalfFloat(Math.min(1, Math.max(0, (v - low) * scale)));
        const block = row + ((i / BLOCK) | 0);
        if (v > largest[block]) largest[block] = v;
      }
    }
  }

  // Interpolation reaches into the neighbouring block, so each block also takes
  // its neighbours' values (slightly generous, never wrong).
  const occupancy = new Uint8Array(gx * gy * gz);
  for (let k = 0; k < gz; k++) {
    for (let j = 0; j < gy; j++) {
      for (let i = 0; i < gx; i++) {
        let max = -Infinity;
        for (let c = Math.max(0, k - 1); c <= Math.min(gz - 1, k + 1); c++) {
          for (let b = Math.max(0, j - 1); b <= Math.min(gy - 1, j + 1); b++) {
            for (let a = Math.max(0, i - 1); a <= Math.min(gx - 1, i + 1); a++) max = Math.max(max, largest[a + gx * (b + gy * c)]);
          }
        }
        occupancy[i + gx * (j + gy * k)] = Math.min(255, Math.max(0, Math.ceil((max - low) * scale * 255)));
      }
    }
  }

  return {
    voxels: texture(voxels, volume.dims, THREE.HalfFloatType, THREE.LinearFilter),
    occupancy: texture(occupancy, grid, THREE.UnsignedByteType, THREE.NearestFilter),
    grid,
    // size of one block in texture coordinates
    block: [BLOCK / nx, BLOCK / ny, BLOCK / nz],
  };
}

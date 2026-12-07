// A 3D image in patient space (DICOM LPS, millimetres: +x = patient left,
// +y = posterior, +z = superior).
//
// Voxels are stored canonically: index i runs towards (mostly) +x, j towards +y,
// k towards +z, so the three display planes mean the same thing for every scan.
import { add, dot, invert3, scale, sub } from './vec.js';

export const PLANES = ['axial', 'coronal', 'sagittal'];

export class Volume {
  constructor({ dims, spacing, origin, axes, data, meta = {} }) {
    this.dims = dims; // [nx, ny, nz]
    this.spacing = spacing; // mm per voxel along i, j, k
    this.origin = origin; // world position of voxel (0,0,0)
    this.axes = axes; // unit direction of i, j, k
    this.data = data;
    this.meta = meta;
    this._columns = axes.map((a, n) => scale(a, spacing[n]));
    this._inverse = invert3(...this._columns);
  }

  voxelToWorld([i, j, k]) {
    const [a, b, c] = this._columns;
    return [
      this.origin[0] + i * a[0] + j * b[0] + k * c[0],
      this.origin[1] + i * a[1] + j * b[1] + k * c[1],
      this.origin[2] + i * a[2] + j * b[2] + k * c[2],
    ];
  }

  worldToVoxel(point) {
    const d = sub(point, this.origin);
    return [dot(this._inverse[0], d), dot(this._inverse[1], d), dot(this._inverse[2], d)];
  }

  center() {
    return this.voxelToWorld(this.dims.map((n) => (n - 1) / 2));
  }

  /** Size in millimetres along i, j, k. */
  size() {
    return this.dims.map((n, a) => n * this.spacing[a]);
  }

  inside(i, j, k) {
    const [nx, ny, nz] = this.dims;
    return i >= 0 && j >= 0 && k >= 0 && i < nx && j < ny && k < nz;
  }

  valueAt(i, j, k) {
    const [nx, ny] = this.dims;
    const x = Math.round(i);
    const y = Math.round(j);
    const z = Math.round(k);
    if (!this.inside(x, y, z)) return null;
    return this.data[x + nx * (y + ny * z)];
  }

  /** Trilinear interpolation at fractional voxel coordinates; null outside. */
  sample(i, j, k) {
    const [nx, ny, nz] = this.dims;
    if (i < -0.5 || j < -0.5 || k < -0.5 || i > nx - 0.5 || j > ny - 0.5 || k > nz - 0.5) return null;
    const x = Math.min(Math.max(i, 0), nx - 1);
    const y = Math.min(Math.max(j, 0), ny - 1);
    const z = Math.min(Math.max(k, 0), nz - 1);
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const z0 = Math.floor(z);
    const x1 = Math.min(x0 + 1, nx - 1);
    const y1 = Math.min(y0 + 1, ny - 1);
    const z1 = Math.min(z0 + 1, nz - 1);
    const fx = x - x0;
    const fy = y - y0;
    const fz = z - z0;
    const d = this.data;
    const at = (a, b, c) => d[a + nx * (b + ny * c)];
    const c00 = at(x0, y0, z0) * (1 - fx) + at(x1, y0, z0) * fx;
    const c10 = at(x0, y1, z0) * (1 - fx) + at(x1, y1, z0) * fx;
    const c01 = at(x0, y0, z1) * (1 - fx) + at(x1, y0, z1) * fx;
    const c11 = at(x0, y1, z1) * (1 - fx) + at(x1, y1, z1) * fx;
    return (c00 * (1 - fy) + c10 * fy) * (1 - fz) + (c01 * (1 - fy) + c11 * fy) * fz;
  }

  /** Pixel size of a display plane: width, height, number of slices and mm per pixel. */
  planeInfo(plane) {
    const [nx, ny, nz] = this.dims;
    const [sx, sy, sz] = this.spacing;
    if (plane === 'axial') return { width: nx, height: ny, depth: nz, sx, sy, step: sz };
    if (plane === 'coronal') return { width: nx, height: nz, depth: ny, sx, sy: sz, step: sy };
    return { width: ny, height: nz, depth: nx, sx: sy, sy: sz, step: sx };
  }

  // Radiological display: axial and coronal have the patient's left on the right of the screen,
  // sagittal has the face on the left; superior is up.
  sliceToVoxel(plane, u, v, index) {
    const nz = this.dims[2];
    if (plane === 'axial') return [u, v, index];
    if (plane === 'coronal') return [u, index, nz - 1 - v];
    return [index, u, nz - 1 - v];
  }

  voxelToSlice(plane, [i, j, k]) {
    const nz = this.dims[2];
    if (plane === 'axial') return [i, j, k];
    if (plane === 'coronal') return [i, nz - 1 - k, j];
    return [j, nz - 1 - k, i];
  }

  /**
   * One slice, or a slab of `slab` slices combined by mean / max / min.
   * Writes into `out` when it is big enough (avoids garbage while scrolling).
   */
  extractSlice(plane, index, { slab = 1, mode = 'mean', out } = {}) {
    const { width, height, depth } = this.planeInfo(plane);
    const [nx, ny, nz] = this.dims;
    const data = this.data;
    const at = Math.min(depth - 1, Math.max(0, Math.round(index)));
    const count = Math.max(1, Math.min(depth, Math.round(slab)));
    const first = Math.max(0, Math.min(depth - count, at - Math.floor(count / 2)));
    const pixels = width * height;
    const result = out && out.length >= pixels ? out.subarray(0, pixels) : new Float32Array(pixels);

    // offset of pixel (u, v) in slice s = base(s) + u * du + v * dv
    let du;
    let dv;
    let ds;
    let origin;
    if (plane === 'axial') {
      du = 1;
      dv = nx;
      ds = nx * ny;
      origin = 0;
    } else if (plane === 'coronal') {
      du = 1;
      dv = -nx * ny;
      ds = nx;
      origin = nx * ny * (nz - 1);
    } else {
      du = nx;
      dv = -nx * ny;
      ds = 1;
      origin = nx * ny * (nz - 1);
    }

    for (let s = 0; s < count; s++) {
      const base = origin + (first + s) * ds;
      for (let v = 0; v < height; v++) {
        let offset = base + v * dv;
        let p = v * width;
        if (s === 0) {
          for (let u = 0; u < width; u++, offset += du, p++) result[p] = data[offset];
        } else if (mode === 'max') {
          for (let u = 0; u < width; u++, offset += du, p++) if (data[offset] > result[p]) result[p] = data[offset];
        } else if (mode === 'min') {
          for (let u = 0; u < width; u++, offset += du, p++) if (data[offset] < result[p]) result[p] = data[offset];
        } else {
          for (let u = 0; u < width; u++, offset += du, p++) result[p] += data[offset];
        }
      }
    }
    if (count > 1 && mode === 'mean') for (let p = 0; p < pixels; p++) result[p] /= count;
    return { data: result, width, height };
  }

  /** A smaller copy (block average) for the 3D view on weaker devices. */
  downsample(factor) {
    if (factor <= 1) return this;
    const f = Math.round(factor);
    const [nx, ny, nz] = this.dims;
    const dims = [nx, ny, nz].map((n) => Math.max(1, Math.floor(n / f)));
    const [mx, my, mz] = dims;
    const out = new this.data.constructor(mx * my * mz);
    const sums = new Float64Array(mx);
    for (let k = 0; k < mz; k++) {
      for (let j = 0; j < my; j++) {
        sums.fill(0);
        for (let c = 0; c < f; c++) {
          for (let b = 0; b < f; b++) {
            let at = nx * (j * f + b + ny * (k * f + c));
            for (let i = 0; i < mx; i++) for (let a = 0; a < f; a++) sums[i] += this.data[at++];
          }
        }
        for (let i = 0; i < mx; i++) out[i + mx * (j + my * k)] = sums[i] / (f * f * f);
      }
    }
    // Block centres sit half a block further in than the first voxel centre.
    const shift = (f - 1) / 2;
    const origin = this.voxelToWorld([shift, shift, shift]);
    return new Volume({ dims, spacing: this.spacing.map((s) => s * f), origin, axes: this.axes, data: out, meta: this.meta });
  }
}

/**
 * Rearranges a volume read in file order (any orientation) so that its axes run
 * towards +x, +y, +z.
 */
export function toCanonical({ dims, spacing, origin, axes, data, meta }) {
  // Greedily give each patient axis the volume axis that points most along it.
  const pairs = [];
  for (let n = 0; n < 3; n++) for (let t = 0; t < 3; t++) pairs.push({ n, t, weight: Math.abs(axes[n][t]) });
  pairs.sort((a, b) => b.weight - a.weight);
  const perm = [null, null, null]; // patient axis -> volume axis
  const used = new Set();
  for (const { n, t } of pairs) {
    if (perm[t] === null && !used.has(n)) {
      perm[t] = n;
      used.add(n);
    }
  }
  const flip = perm.map((n, t) => axes[n][t] < 0);
  if (perm.every((n, t) => n === t) && !flip.some(Boolean)) {
    return new Volume({ dims, spacing, origin, axes, data, meta });
  }

  const stride = [1, dims[0], dims[0] * dims[1]];
  const newDims = perm.map((n) => dims[n]);
  const newSpacing = perm.map((n) => spacing[n]);
  const newAxes = perm.map((n, t) => (flip[t] ? scale(axes[n], -1) : axes[n].slice()));
  const step = perm.map((n, t) => (flip[t] ? -stride[n] : stride[n]));
  let base = 0;
  let newOrigin = origin.slice();
  for (let t = 0; t < 3; t++) {
    if (!flip[t]) continue;
    const n = perm[t];
    base += stride[n] * (dims[n] - 1);
    newOrigin = add(newOrigin, scale(axes[n], spacing[n] * (dims[n] - 1)));
  }

  const out = new data.constructor(data.length);
  const [mx, my, mz] = newDims;
  let p = 0;
  for (let k = 0; k < mz; k++) {
    for (let j = 0; j < my; j++) {
      let at = base + j * step[1] + k * step[2];
      for (let i = 0; i < mx; i++, at += step[0]) out[p++] = data[at];
    }
  }
  return new Volume({ dims: newDims, spacing: newSpacing, origin: newOrigin, axes: newAxes, data: out, meta });
}

/** The letter shown at the screen edge a world direction points to (R/L, A/P, S/I). */
export function directionLabel(direction) {
  const abs = direction.map(Math.abs);
  const axis = abs.indexOf(Math.max(...abs));
  const positive = direction[axis] > 0;
  return [positive ? 'L' : 'R', positive ? 'P' : 'A', positive ? 'S' : 'I'][axis];
}

export function planeLabels(volume, plane) {
  const [i, j, k] = volume.axes;
  const right = plane === 'sagittal' ? j : i;
  const down = plane === 'axial' ? j : scale(k, -1);
  return {
    right: directionLabel(right),
    left: directionLabel(scale(right, -1)),
    bottom: directionLabel(down),
    top: directionLabel(scale(down, -1)),
  };
}

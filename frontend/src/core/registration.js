// Placing a surface scan (STL) onto a CT scan.
//
// 1. fitRigid: from matching point pairs (Horn's closed-form quaternion method).
// 2. refine:   iterative closest point against the CT's own surface, which
//    removes most of the error of picking points by hand.
// Both give rotation + translation only: a scan must never be stretched.
import { applyMatrix, distance, multiply, IDENTITY } from './vec.js';

// Eigen decomposition of a symmetric matrix by Jacobi rotations.
function jacobiEigen(matrix) {
  const n = matrix.length;
  const a = matrix.map((row) => row.slice());
  const v = a.map((_, i) => a.map((__, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += a[p][q] ** 2;
    if (off < 1e-20) break;
    for (let p = 0; p < n; p++) {
      for (let q = p + 1; q < n; q++) {
        if (Math.abs(a[p][q]) < 1e-15) continue;
        const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < n; k++) {
          const akp = a[k][p];
          const akq = a[k][q];
          a[k][p] = c * akp - s * akq;
          a[k][q] = s * akp + c * akq;
        }
        for (let k = 0; k < n; k++) {
          const apk = a[p][k];
          const aqk = a[q][k];
          a[p][k] = c * apk - s * aqk;
          a[q][k] = s * apk + c * aqk;
          const vkp = v[k][p];
          const vkq = v[k][q];
          v[k][p] = c * vkp - s * vkq;
          v[k][q] = s * vkp + c * vkq;
        }
      }
    }
  }
  return { values: a.map((row, i) => row[i]), vectors: v };
}

const centroid = (points) => points.reduce((s, p) => [s[0] + p[0] / points.length, s[1] + p[1] / points.length, s[2] + p[2] / points.length], [0, 0, 0]);

/** The rigid transform (column-major 4x4) that best moves `from` points onto `to` points. */
export function fitRigid(from, to) {
  if (from.length !== to.length || from.length < 3) throw new Error('need-three-pairs');
  const cf = centroid(from);
  const ct = centroid(to);
  const s = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let spread = 0;
  for (let n = 0; n < from.length; n++) {
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) s[i][j] += (from[n][i] - cf[i]) * (to[n][j] - ct[j]);
    }
    spread += distance(from[n], cf) ** 2;
  }
  if (spread < 1e-9) throw new Error('points-too-close');
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = s;
  const nMatrix = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, -xx + yy - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, -xx - yy + zz],
  ];
  const { values, vectors } = jacobiEigen(nMatrix);
  const best = values.indexOf(Math.max(...values));
  let [w, x, y, z] = vectors.map((row) => row[best]);
  const len = Math.hypot(w, x, y, z) || 1;
  w /= len;
  x /= len;
  y /= len;
  z /= len;
  const r = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
    [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
    [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
  ];
  const t = ct.map((c, i) => c - (r[i][0] * cf[0] + r[i][1] * cf[1] + r[i][2] * cf[2]));
  return [r[0][0], r[1][0], r[2][0], 0, r[0][1], r[1][1], r[2][1], 0, r[0][2], r[1][2], r[2][2], 0, t[0], t[1], t[2], 1];
}

export function rmsError(matrix, from, to) {
  let sum = 0;
  for (let n = 0; n < from.length; n++) sum += distance(applyMatrix(matrix, from[n]), to[n]) ** 2;
  return Math.sqrt(sum / from.length);
}

// ---- surface refinement ---------------------------------------------------------

/**
 * Points on the CT surface (where the value crosses `iso`) near a set of seed points,
 * found along the volume's three directions with sub-voxel precision.
 */
export function surfacePoints(volume, iso, { near, radius = 6, step = 1 } = {}) {
  const [nx, ny, nz] = volume.dims;
  const data = volume.data;
  const centers = near.map((p) => volume.worldToVoxel(p));
  const reach = volume.spacing.map((s) => Math.ceil(radius / s));
  const seen = new Set();
  const out = [];
  const stride = [1, nx, nx * ny];
  for (const center of centers) {
    const low = center.map((c, a) => Math.max(0, Math.round(c) - reach[a]));
    const high = center.map((c, a) => Math.min(volume.dims[a] - 2, Math.round(c) + reach[a]));
    for (let k = low[2]; k <= high[2]; k += step) {
      for (let j = low[1]; j <= high[1]; j += step) {
        for (let i = low[0]; i <= high[0]; i += step) {
          const at = i + nx * (j + ny * k);
          const v = data[at];
          for (let axis = 0; axis < 3; axis++) {
            const w = data[at + stride[axis]];
            if (v < iso === w < iso) continue;
            const key = at * 3 + axis;
            if (seen.has(key)) continue;
            seen.add(key);
            const p = [i, j, k];
            p[axis] += (iso - v) / (w - v);
            out.push(volume.voxelToWorld(p));
          }
        }
      }
    }
  }
  return out;
}

class PointGrid {
  constructor(points, cell) {
    this.cell = cell;
    this.map = new Map();
    for (const p of points) {
      const key = this.key(Math.floor(p[0] / cell), Math.floor(p[1] / cell), Math.floor(p[2] / cell));
      let bucket = this.map.get(key);
      if (!bucket) this.map.set(key, (bucket = []));
      bucket.push(p);
    }
  }

  key(x, y, z) {
    return `${x},${y},${z}`;
  }

  /** Closest point within one cell size, or null. */
  nearest(p) {
    const c = this.cell;
    const x = Math.floor(p[0] / c);
    const y = Math.floor(p[1] / c);
    const z = Math.floor(p[2] / c);
    let best = null;
    let bestD = c * c;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = this.map.get(this.key(x + dx, y + dy, z + dz));
          if (!bucket) continue;
          for (const q of bucket) {
            const d = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2;
            if (d < bestD) {
              bestD = d;
              best = q;
            }
          }
        }
      }
    }
    return best && { point: best, squared: bestD };
  }
}

/** Vertices of the mesh close to the picked points (the part both scans share). */
export function verticesNear(positions, points, radius = 6, limit = 4000) {
  const out = [];
  const r2 = radius * radius;
  for (let i = 0; i < positions.length; i += 9) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (points.some((p) => (p[0] - x) ** 2 + (p[1] - y) ** 2 + (p[2] - z) ** 2 <= r2)) out.push([x, y, z]);
  }
  if (out.length <= limit) return out;
  const stride = out.length / limit;
  return Array.from({ length: limit }, (_, n) => out[Math.floor(n * stride)]);
}

/**
 * Iterative closest point, keeping only the best-matching share of pairs so that
 * parts one scan has and the other does not (gums, restorations) do not pull.
 */
export function refine(source, target, initial = IDENTITY, { iterations = 40, keep = 0.7, reach = 2 } = {}) {
  if (source.length < 10 || target.length < 10) throw new Error('not-enough-surface');
  const grid = new PointGrid(target, reach);
  let matrix = [...initial];
  let error = Infinity;
  let matched = 0;
  for (let i = 0; i < iterations; i++) {
    const pairs = [];
    for (const s of source) {
      const moved = applyMatrix(matrix, s);
      const hit = grid.nearest(moved);
      if (hit) pairs.push({ moved, to: hit.point, d: hit.squared });
    }
    if (pairs.length < 10) break;
    pairs.sort((a, b) => a.d - b.d);
    const used = pairs.slice(0, Math.max(10, Math.floor(pairs.length * keep)));
    const nextError = Math.sqrt(used.reduce((sum, p) => sum + p.d, 0) / used.length);
    matched = pairs.length / source.length;
    matrix = multiply(fitRigid(used.map((p) => p.moved), used.map((p) => p.to)), matrix);
    if (Math.abs(error - nextError) < 1e-4) {
      error = nextError;
      break;
    }
    error = nextError;
  }
  return { matrix, error, matched };
}

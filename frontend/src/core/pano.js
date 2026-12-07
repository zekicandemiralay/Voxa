// Dental panoramic reconstruction: unroll the volume along a curve drawn through
// the teeth on an axial slice, and cut cross-sections at right angles to it.
//
// Curve points are in axial voxel coordinates [i, j]. Distances are millimetres.

/** Centripetal Catmull-Rom through the control points, densely sampled. */
function spline(points, perSegment = 40) {
  const out = [];
  const at = (n) => {
    if (n < 0) return [2 * points[0][0] - points[1][0], 2 * points[0][1] - points[1][1]];
    if (n >= points.length) {
      const a = points[points.length - 1];
      const b = points[points.length - 2];
      return [2 * a[0] - b[0], 2 * a[1] - b[1]];
    }
    return points[n];
  };
  const lerp = (a, b, ta, tb, t) => {
    const w = tb - ta > 1e-9 ? (t - ta) / (tb - ta) : 0;
    return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w];
  };
  for (let s = 0; s + 1 < points.length; s++) {
    const p = [at(s - 1), at(s), at(s + 1), at(s + 2)];
    const knots = [0];
    for (let i = 1; i < 4; i++) knots.push(knots[i - 1] + Math.max(1e-4, Math.hypot(p[i][0] - p[i - 1][0], p[i][1] - p[i - 1][1]) ** 0.5));
    const [t0, t1, t2, t3] = knots;
    for (let n = s === 0 ? 0 : 1; n <= perSegment; n++) {
      const t = t1 + ((t2 - t1) * n) / perSegment;
      const a1 = lerp(p[0], p[1], t0, t1, t);
      const a2 = lerp(p[1], p[2], t1, t2, t);
      const a3 = lerp(p[2], p[3], t2, t3, t);
      const b1 = lerp(a1, a2, t0, t2, t);
      const b2 = lerp(a2, a3, t1, t3, t);
      out.push(lerp(b1, b2, t1, t2, t));
    }
  }
  return out;
}

/**
 * Points spaced evenly (in mm) along the curve, each with the unit normal in mm.
 * @returns {{points: {i,j,ni,nj,s}[], length: number, step: number}}
 */
export function sampleCurve(controls, [sx, sy], step = Math.min(sx, sy)) {
  if (controls.length < 2) return { points: [], length: 0, step };
  const dense = spline(controls).map(([i, j]) => [i * sx, j * sy]);
  const cumulative = [0];
  for (let n = 1; n < dense.length; n++) cumulative.push(cumulative[n - 1] + Math.hypot(dense[n][0] - dense[n - 1][0], dense[n][1] - dense[n - 1][1]));
  const total = cumulative[cumulative.length - 1];
  const count = Math.max(2, Math.floor(total / step) + 1);
  const positions = [];
  let seg = 1;
  for (let n = 0; n < count; n++) {
    const s = Math.min(total, n * step);
    while (seg < dense.length - 1 && cumulative[seg] < s) seg++;
    const span = cumulative[seg] - cumulative[seg - 1];
    const t = span > 0 ? (s - cumulative[seg - 1]) / span : 0;
    positions.push([dense[seg - 1][0] + (dense[seg][0] - dense[seg - 1][0]) * t, dense[seg - 1][1] + (dense[seg][1] - dense[seg - 1][1]) * t, s]);
  }
  const points = positions.map(([x, y, s], n) => {
    const a = positions[Math.max(0, n - 3)];
    const b = positions[Math.min(positions.length - 1, n + 3)];
    const tx = b[0] - a[0];
    const ty = b[1] - a[1];
    const len = Math.hypot(tx, ty) || 1;
    return { i: x / sx, j: y / sy, ni: -ty / len, nj: tx / len, s };
  });
  return { points, length: total, step };
}

function bilinear(data, nx, ny, base, i, j) {
  if (i < 0 || j < 0 || i > nx - 1 || j > ny - 1) return null;
  const i0 = Math.floor(i);
  const j0 = Math.floor(j);
  const i1 = Math.min(nx - 1, i0 + 1);
  const j1 = Math.min(ny - 1, j0 + 1);
  const fi = i - i0;
  const fj = j - j0;
  const r0 = base + nx * j0;
  const r1 = base + nx * j1;
  return (data[r0 + i0] * (1 - fi) + data[r0 + i1] * fi) * (1 - fj) + (data[r1 + i0] * (1 - fi) + data[r1 + i1] * fi) * fj;
}

/**
 * The panoramic image: columns follow the curve, rows go from superior (top) to inferior.
 * `thickness` mm are combined across the curve ('mean' like a radiograph, or 'max').
 */
export function panoramic(volume, controls, { thickness = 10, mode = 'mean', fill = 0 } = {}) {
  const [nx, ny, nz] = volume.dims;
  const [sx, sy, sz] = volume.spacing;
  const curve = sampleCurve(controls, [sx, sy]);
  const width = curve.points.length;
  const out = new Float32Array(width * nz);
  if (!width) return { data: out, width: 0, height: nz, sx: curve.step, sy: sz, curve };
  const across = Math.max(1, Math.round(thickness / curve.step) + 1);
  const offsets = new Float32Array(width * across * 2);
  curve.points.forEach((p, u) => {
    for (let a = 0; a < across; a++) {
      const t = across === 1 ? 0 : -thickness / 2 + (thickness * a) / (across - 1);
      offsets[(u * across + a) * 2] = p.i + (p.ni * t) / sx;
      offsets[(u * across + a) * 2 + 1] = p.j + (p.nj * t) / sy;
    }
  });
  for (let v = 0; v < nz; v++) {
    const base = nx * ny * (nz - 1 - v);
    for (let u = 0; u < width; u++) {
      let sum = 0;
      let count = 0;
      let max = -Infinity;
      for (let a = 0; a < across; a++) {
        const value = bilinear(volume.data, nx, ny, base, offsets[(u * across + a) * 2], offsets[(u * across + a) * 2 + 1]);
        if (value === null) continue;
        sum += value;
        count++;
        if (value > max) max = value;
      }
      out[v * width + u] = count ? (mode === 'max' ? max : sum / count) : fill;
    }
  }
  return { data: out, width, height: nz, sx: curve.step, sy: sz, curve };
}

/** The slice at right angles to the curve at one of its sample points. */
export function crossSection(volume, point, { halfWidth = 15, fill = 0 } = {}) {
  const [nx, ny, nz] = volume.dims;
  const [sx, sy, sz] = volume.spacing;
  const step = Math.min(sx, sy);
  const width = Math.round((halfWidth * 2) / step) + 1;
  const out = new Float32Array(width * nz);
  for (let v = 0; v < nz; v++) {
    const base = nx * ny * (nz - 1 - v);
    for (let u = 0; u < width; u++) {
      const t = -halfWidth + u * step;
      const value = bilinear(volume.data, nx, ny, base, point.i + (point.ni * t) / sx, point.j + (point.nj * t) / sy);
      out[v * width + u] = value === null ? fill : value;
    }
  }
  return { data: out, width, height: nz, sx: step, sy: sz };
}

// A U-shaped starting curve in the middle of the image, used when the teeth cannot be found.
function templateArch([nx, ny], [sx, sy]) {
  const cx = (nx - 1) / 2;
  const cy = (ny - 1) / 2;
  const w = Math.min(30, (nx * sx) / 2.6) / sx;
  const h = Math.min(40, (ny * sy) / 2.2) / sy;
  return [-1, -0.8, -0.5, 0, 0.5, 0.8, 1].map((t) => [cx + t * w, cy - h / 2 + t * t * h]);
}

/** The axial slice with the most voxels above `threshold`: where the teeth are. */
export function teethLevel(volume, threshold) {
  const [nx, ny, nz] = volume.dims;
  // Teeth sit in the front half of the head; looking only there ignores the skull base and spine.
  const rows = Math.round(ny * 0.65);
  const stride = Math.max(1, Math.round(nx / 180));
  const counts = new Float64Array(nz);
  for (let k = 0; k < nz; k++) {
    const base = nx * ny * k;
    for (let j = 0; j < rows; j += stride) {
      for (let i = 0; i < nx; i += stride) if (volume.data[base + nx * j + i] > threshold) counts[k]++;
    }
  }
  let best = Math.floor(nz / 2);
  let bestScore = 0;
  const reach = Math.max(1, Math.round(2 / volume.spacing[2]));
  for (let k = 0; k < nz; k++) {
    let score = 0;
    for (let d = -reach; d <= reach; d++) score += counts[Math.min(nz - 1, Math.max(0, k + d))];
    if (score > bestScore) {
      bestScore = score;
      best = k;
    }
  }
  return best;
}

/**
 * A first guess at the dental arch from the bright voxels (teeth) around a slice:
 * fits y = a + b·x + c·x² to them. The person then drags the points where needed.
 */
export function suggestArch(volume, sliceIndex, threshold, { halfRange = 4, controls = 7 } = {}) {
  const [nx, ny, nz] = volume.dims;
  const [sx, sy, sz] = volume.spacing;
  const reach = Math.max(1, Math.round(halfRange / sz));
  const from = Math.max(0, sliceIndex - reach);
  const to = Math.min(nz - 1, sliceIndex + reach);
  const bright = new Uint8Array(nx * ny);
  for (let k = from; k <= to; k++) {
    const base = nx * ny * k;
    for (let p = 0; p < nx * ny; p++) if (volume.data[base + p] > threshold) bright[p] = 1;
  }
  const xs = [];
  const ys = [];
  const columnStep = Math.max(1, Math.round(1 / sx));
  // Teeth are the front-most dense structure in each column; the spine and skull lie behind.
  const depth = Math.round(9 / sy);
  for (let i = 0; i < nx; i += columnStep) {
    let first = -1;
    const found = [];
    for (let j = 0; j < ny; j++) {
      if (!bright[i + nx * j]) continue;
      if (first < 0) first = j;
      if (j - first > depth) break;
      found.push(j);
    }
    if (found.length < 3) continue;
    xs.push(i * sx);
    ys.push(found[Math.floor(found.length / 2)] * sy);
  }
  if (xs.length < 12) return templateArch(volume.dims, volume.spacing);

  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  let weights = xs.map(() => 1);
  let coefficients = null;
  for (let pass = 0; pass < 4; pass++) {
    const m = [
      [0, 0, 0, 0],
      [0, 0, 0, 0],
      [0, 0, 0, 0],
    ];
    xs.forEach((x, n) => {
      const basis = [1, x - mean, (x - mean) ** 2];
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) m[r][c] += weights[n] * basis[r] * basis[c];
        m[r][3] += weights[n] * basis[r] * ys[n];
      }
    });
    coefficients = solve3(m);
    if (!coefficients) return templateArch(volume.dims, volume.spacing);
    // Down-weight outliers (spine, ear bones) and fit again.
    weights = xs.map((x, n) => {
      const predicted = coefficients[0] + coefficients[1] * (x - mean) + coefficients[2] * (x - mean) ** 2;
      return 1 / (1 + ((ys[n] - predicted) / 4) ** 2);
    });
  }
  const [a, b, c] = coefficients;
  if (!(c > 0.004)) return templateArch(volume.dims, volume.spacing);
  const sorted = xs.filter((_, n) => weights[n] > 0.4).sort((p, q) => p - q);
  if (sorted.length < 12) return templateArch(volume.dims, volume.spacing);
  const low = sorted[Math.floor(sorted.length * 0.02)];
  const high = sorted[Math.floor(sorted.length * 0.98)];
  return Array.from({ length: controls }, (_, n) => {
    // Denser near the ends, where the arch bends back.
    const t = n / (controls - 1);
    const x = low + (high - low) * t;
    const y = a + b * (x - mean) + c * (x - mean) ** 2;
    return [Math.min(nx - 1, Math.max(0, x / sx)), Math.min(ny - 1, Math.max(0, y / sy))];
  });
}

function solve3(m) {
  const a = m.map((row) => row.slice());
  for (let col = 0; col < 3; col++) {
    let pivot = col;
    for (let r = col + 1; r < 3; r++) if (Math.abs(a[r][col]) > Math.abs(a[pivot][col])) pivot = r;
    if (Math.abs(a[pivot][col]) < 1e-9) return null;
    [a[col], a[pivot]] = [a[pivot], a[col]];
    for (let r = 0; r < 3; r++) {
      if (r === col) continue;
      const f = a[r][col] / a[col][col];
      for (let c = col; c < 4; c++) a[r][c] -= f * a[col][c];
    }
  }
  return [a[0][3] / a[0][0], a[1][3] / a[1][1], a[2][3] / a[2][2]];
}

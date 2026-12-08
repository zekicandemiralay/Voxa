// Placing a jaw scan on a CT without marking any points.
//
// 1. The crowns are found on the scan (core/teeth.js), which also tells which way
//    up it is and where the front of the arch lies.
// 2. A rough position: from the tooth numbers when the CT's teeth are known (the
//    optional tooth finder), otherwise from anatomy, trying many nearby ones.
// 3. The scan is slid onto the edges the CT itself shows around the crowns. This
//    last step decides the result and uses neither a density threshold nor the
//    tooth finder, so comparing the scan with either afterwards stays fair.
//
// Lengths are millimetres. Matrices are column-major 4x4, rotation and shift only.
import { applyMatrix, cross, dot, multiply, normalize, sub } from './vec.js';
import { fitRigid, refine } from './registration.js';
import { weld } from './teeth.js';
import { LABEL, PART } from './jaws.js';
import { Volume } from './volume.js';

const SOURCE = 2500; // points of the scan that are fitted
const TARGET = 24000; // points of the CT they are first held against
const STEP = 0.1; // along a normal, when looking for the edge
const HALF = 0.2; // either side, when measuring how steeply the density falls
const GOOD = 0.4; // an edge this close to the scan agrees with it
export const POOR = 0.5; // share of agreeing points under which a fit is not offered
export const WEAK = 0.6; // and under which the person is told to look twice
const ARCH = {
  upper: [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28],
  lower: [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38],
};

const fail = (code) => Object.assign(new Error(code), { code });
const mean = (points) => points.reduce((s, p) => [s[0] + p[0] / points.length, s[1] + p[1] / points.length, s[2] + p[2] / points.length], [0, 0, 0]);
const every = (list, limit) => (list.length <= limit ? list : Array.from({ length: limit }, (_, n) => list[Math.floor((n * list.length) / limit)]));

/** The voxels [from, to) of a volume as a volume of their own, so less has to be passed on. */
export function cropVolume(volume, { from, to }) {
  const dims = to.map((v, a) => v - from[a]);
  const [nx, ny] = volume.dims;
  const data = new volume.data.constructor(dims[0] * dims[1] * dims[2]);
  for (let k = 0; k < dims[2]; k++) {
    for (let j = 0; j < dims[1]; j++) {
      const start = from[0] + nx * (from[1] + j + ny * (from[2] + k));
      data.set(volume.data.subarray(start, start + dims[0]), dims[0] * (j + dims[1] * k));
    }
  }
  return new Volume({ dims, spacing: volume.spacing, origin: volume.voxelToWorld(from), axes: volume.axes, data, meta: volume.meta });
}

/**
 * Points on the crowns of a scan, away from the gum line, each with the direction
 * the surface faces there. found = findToothRegions(positions).
 */
export function crownPoints(positions, found, limit = SOURCE) {
  const mesh = weld(positions);
  const { count, vertices, index, start, neighbors } = mesh;
  const owner = new Uint8Array(count);
  for (let c = 0; c < index.length; c++) owner[index[c]] = found.region[c];
  let inner = owner;
  for (let ring = 0; ring < 5; ring++) {
    const next = inner.slice();
    for (let v = 0; v < count; v++) for (let e = start[v]; e < start[v + 1]; e++) if (inner[neighbors[e]] !== inner[v]) next[v] = 0;
    inner = next;
  }
  const at = (v) => [vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]];
  const normals = new Float64Array(count * 3);
  for (let t = 0; t < index.length; t += 3) {
    const a = at(index[t]);
    const n = cross(sub(at(index[t + 1]), a), sub(at(index[t + 2]), a));
    for (let k = 0; k < 3; k++) for (let c = 0; c < 3; c++) normals[index[t + k] * 3 + c] += n[c];
  }
  const chosen = [];
  for (let v = 0; v < count; v++) if (inner[v]) chosen.push(v);
  return every(chosen, limit).map((v) => ({ p: at(v), n: normalize([normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]]) }));
}

// ---- the CT ---------------------------------------------------------------------

/** The CT's value at a point in millimetres, or -Infinity outside it. */
function reader(volume) {
  const [nx, ny] = volume.dims;
  return (p) => {
    const [i, j, k] = volume.worldToVoxel(p);
    const value = volume.sample(i, j, k);
    return value === null ? -Infinity : value;
  };
}

/** Where, along n through p, the density falls most steeply; null if nowhere clearly. */
function edge(value, p, n, reach, least) {
  const along = (s) => value([p[0] + n[0] * s, p[1] + n[1] * s, p[2] + n[2] * s]);
  let best = least;
  let at = null;
  for (let s = -reach; s <= reach + 1e-9; s += STEP) {
    const fall = along(s - HALF) - along(s + HALF);
    if (fall > best && fall < Infinity) {
      best = fall;
      at = s;
    }
  }
  // At the very end of the reach the real edge is further out.
  return at === null || reach - Math.abs(at) < STEP / 2 ? null : at;
}

/** Surface points of the CT's dense material that `keep` accepts. */
function densePoints(volume, level, keep) {
  const small = volume.downsample(Math.max(1, Math.round(0.5 / Math.min(...volume.spacing))));
  const [nx, ny, nz] = small.dims;
  const data = small.data;
  const strides = [1, nx, nx * ny];
  const out = [];
  for (let k = 0; k < nz - 1; k++) {
    for (let j = 0; j < ny - 1; j++) {
      for (let i = 0; i < nx - 1; i++) {
        const p = i + nx * (j + ny * k);
        const v = data[p];
        for (let a = 0; a < 3; a++) {
          const w = data[p + strides[a]];
          if (v < level === w < level) continue;
          const voxel = [i, j, k];
          voxel[a] += (level - v) / (w - v);
          const point = small.voxelToWorld(voxel);
          if (keep(point)) out.push(point);
        }
      }
    }
  }
  return out;
}

/** Whether a point lies on a tooth of that jaw, going by the jaw separation. */
function onJawTeeth(separation, jaw) {
  const { labels, dims, spacing, origin, axes } = separation;
  const wanted = jaw === 'upper' ? LABEL.upperTooth : LABEL.lowerTooth;
  const [nx, ny, nz] = dims;
  return (point) => {
    const d = sub(point, origin);
    const [i, j, k] = [0, 1, 2].map((a) => Math.round(dot(d, axes[a]) / spacing[a]));
    for (let c = k - 1; c <= k + 1; c++) {
      for (let b = j - 1; b <= j + 1; b++) {
        for (let a = i - 1; a <= i + 1; a++) {
          if (a >= 0 && b >= 0 && c >= 0 && a < nx && b < ny && c < nz && (labels[a + nx * (b + ny * c)] & PART) === wanted) return true;
        }
      }
    }
    return false;
  };
}

// ---- rough positions ------------------------------------------------------------

class Near {
  constructor(points, cell) {
    this.cell = cell;
    this.map = new Map();
    for (const p of points) {
      const key = this.key(p[0], p[1], p[2]);
      let bucket = this.map.get(key);
      if (!bucket) this.map.set(key, (bucket = []));
      bucket.push(p);
    }
  }

  key(x, y, z) {
    const c = this.cell;
    return (Math.floor(x / c) + 4096) * 67108864 + (Math.floor(y / c) + 4096) * 8192 + Math.floor(z / c) + 4096;
  }

  /** Is there a point within `reach` (no more than the cell size)? */
  has(p, reach = this.cell) {
    const c = this.cell;
    for (let dx = -c; dx <= c; dx += c) {
      for (let dy = -c; dy <= c; dy += c) {
        for (let dz = -c; dz <= c; dz += c) {
          const bucket = this.map.get(this.key(p[0] + dx, p[1] + dy, p[2] + dz));
          if (bucket?.some((q) => (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2 + (q[2] - p[2]) ** 2 <= reach * reach)) return true;
        }
      }
    }
    return false;
  }
}

const share = (grid, source, matrix, reach) => source.reduce((n, p) => n + (grid.has(applyMatrix(matrix, p), reach) ? 1 : 0), 0) / source.length;

/** Closest-point fitting from several rough positions; the one that covers most wins. */
function settle(candidates, source, target) {
  const grid = new Near(target, 1);
  const some = every(source, 700);
  const through = (start, stages) => {
    let matrix = start;
    for (const [reach, keep, iterations] of stages) matrix = refine(some, target, matrix, { reach, keep, iterations }).matrix;
    return { matrix, score: share(grid, some, matrix, 0.8) };
  };
  // A short try of each, then the long way for the few that look best.
  const tried = [];
  for (const start of candidates) {
    try {
      tried.push(through(start, [[4, 0.8, 12]]));
    } catch {
      /* nothing near: not this one */
    }
  }
  let best = null;
  for (const { matrix } of tried.sort((a, b) => b.score - a.score).slice(0, 3)) {
    try {
      const done = through(matrix, [[4, 0.8, 60], [2, 0.8, 60], [1, 0.7, 40]]);
      if (!best || done.score > best.score) best = done;
    } catch {
      /* it slid away from everything */
    }
  }
  return best;
}

/** Rough positions from matching the numbered crowns of the scan and of the CT's teeth. */
function fromNumbers(found, jaw, teeth) {
  const order = ARCH[jaw];
  const upper = jaw === 'upper';
  const crowns = new Map();
  for (const { fdi, positions } of teeth) {
    if (!order.includes(fdi)) continue;
    const points = [];
    for (let i = 0; i < positions.length; i += 3) points.push([positions[i], positions[i + 1], positions[i + 2]]);
    const tip = points.reduce((t, p) => (upper ? Math.min(t, p[2]) : Math.max(t, p[2])), upper ? Infinity : -Infinity);
    crowns.set(fdi, mean(points.filter((p) => Math.abs(p[2] - tip) < 5)));
  }
  // The scan's numbering can be one off (a missing tooth), so try that too.
  return [0, 1, -1].flatMap((shift) => {
    const from = [];
    const to = [];
    for (const { center, fdi } of found.regions) {
      if (!order.includes(fdi)) continue; // a crown that got no number
      const other = crowns.get(order[order.indexOf(fdi) + shift]);
      if (!other) continue;
      from.push(center);
      to.push(other);
    }
    return from.length >= 3 ? [fitRigid(from, to)] : [];
  });
}

// A turn (degrees) about a patient axis through `centre`, then a shift.
function nudge([x, y, z], yaw, pitch, centre) {
  const turn = (axis, degrees) => {
    const a = (degrees * Math.PI) / 180;
    const c = Math.cos(a);
    const s = Math.sin(a);
    return axis === 2 ? [c, s, 0, 0, -s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] : [1, 0, 0, 0, 0, c, s, 0, 0, -s, c, 0, 0, 0, 0, 1];
  };
  const shift = (v) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, v[0], v[1], v[2], 1];
  const back = shift([centre[0] + x, centre[1] + y, centre[2] + z]);
  return multiply(back, multiply(turn(2, yaw), multiply(turn(0, pitch), shift(centre.map((v) => -v)))));
}

/** Rough positions from anatomy: the scan's up and front onto the patient's. */
function fromAnatomy(found, jaw, source, target, bothJaws) {
  if (!found.front) return [];
  const upper = jaw === 'upper';
  const superior = normalize(upper ? found.up.map((c) => -c) : found.up);
  const front = normalize(sub(found.front, superior.map((c) => c * dot(found.front, superior))));
  const posterior = front.map((c) => -c);
  const left = cross(posterior, superior);
  const turned = [left[0], posterior[0], superior[0], 0, left[1], posterior[1], superior[1], 0, left[2], posterior[2], superior[2], 0, 0, 0, 0, 1];
  // The crowns of the CT: the 9 mm nearest the bite. With both jaws in the points the
  // bite is somewhere in their middle, so look further up and down from there instead.
  const heights = target.map((p) => p[2]).sort((a, b) => a - b);
  const bite = heights[Math.floor((heights.length - 1) * (bothJaws ? 0.5 : upper ? 0.03 : 0.97))];
  const crowns = target.filter((p) => Math.abs(p[2] - bite) < (bothJaws ? 14 : 9));
  if (!crowns.length) return [];
  const centre = mean(crowns);
  const own = applyMatrix(turned, mean(source));
  const placed = multiply([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, centre[0] - own[0], centre[1] - own[1], centre[2] - own[2], 1], turned);

  const grid = new Near(target, 2.5);
  const few = every(source, 160);
  const tried = [];
  for (const yaw of [0, -12, 12, 180]) {
    for (const pitch of [0, -12, 12]) {
      for (const x of [0, -4, 4]) {
        for (const y of [0, -4, 4, -8, 8]) {
          for (const z of bothJaws ? [0, -3, 3, -6, 6, -9, 9] : [0, -3, 3]) {
            const matrix = multiply(nudge([x, y, z], yaw, pitch, centre), placed);
            tried.push({ matrix, score: share(grid, few, matrix) });
          }
        }
      }
    }
  }
  return tried.sort((a, b) => b.score - a.score).slice(0, 12).map((t) => t.matrix);
}

// ---- onto the CT's edges --------------------------------------------------------

function solve(m, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(m[r][c]) > Math.abs(m[p][c])) p = r;
    [m[c], m[p]] = [m[p], m[c]];
    [b[c], b[p]] = [b[p], b[c]];
    for (let r = c + 1; r < n; r++) {
      const f = m[r][c] / m[c][c];
      for (let k = c; k < n; k++) m[r][k] -= f * m[c][k];
      b[r] -= f * b[c];
    }
  }
  const x = new Array(n).fill(0);
  for (let r = n - 1; r >= 0; r--) {
    let v = b[r];
    for (let k = r + 1; k < n; k++) v -= m[r][k] * x[k];
    x[r] = v / m[r][r];
  }
  return x;
}

/** The small movement (turn w about `centre`, shift t) as a matrix. */
function movement([wx, wy, wz, tx, ty, tz], centre) {
  const angle = Math.hypot(wx, wy, wz);
  const [x, y, z] = angle ? [wx / angle, wy / angle, wz / angle] : [0, 0, 1];
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = 1 - c;
  const r = [c + x * x * k, y * x * k + z * s, z * x * k - y * s, x * y * k - z * s, c + y * y * k, z * y * k + x * s, x * z * k + y * s, y * z * k - x * s, c + z * z * k];
  const moved = [0, 1, 2].map((a) => centre[a] + [tx, ty, tz][a] - (r[a] * centre[0] + r[3 + a] * centre[1] + r[6 + a] * centre[2]));
  return [r[0], r[1], r[2], 0, r[3], r[4], r[5], 0, r[6], r[7], r[8], 0, moved[0], moved[1], moved[2], 1];
}

const placed = (matrix, { p, n }) => {
  const at = applyMatrix(matrix, p);
  const to = applyMatrix(matrix, [p[0] + n[0], p[1] + n[1], p[2] + n[2]]);
  return { at, facing: sub(to, at) };
};

/** Slides the scan along its own normals until the CT's edges lie on it (point to plane). */
function ontoEdges(value, source, start, least, side) {
  let matrix = start;
  for (const [reach, rounds] of [
    [1.5, 15],
    [1.0, 15],
    [0.6, 25],
  ]) {
    for (let round = 0; round < rounds; round++) {
      const pairs = [];
      for (const point of source) {
        const { at, facing } = placed(matrix, point);
        const n = facing.map((c) => c * side);
        const s = edge(value, at, n, reach, least);
        if (s !== null) pairs.push({ at, n, s });
      }
      if (pairs.length < 60) break;
      pairs.sort((a, b) => Math.abs(a.s) - Math.abs(b.s));
      const centre = mean(pairs.map((pair) => pair.at));
      const m = Array.from({ length: 6 }, (_, i) => Array.from({ length: 6 }, (_, j) => (i === j ? 1e-3 : 0)));
      const b = new Array(6).fill(0);
      for (const { at, n, s } of pairs.slice(0, Math.floor(pairs.length * 0.75))) {
        const row = [...cross(sub(at, centre), n), ...n];
        for (let i = 0; i < 6; i++) {
          for (let j = 0; j < 6; j++) m[i][j] += row[i] * row[j];
          b[i] += row[i] * s;
        }
      }
      const x = solve(m, b);
      matrix = multiply(movement(x, centre), matrix);
      if (Math.hypot(...x) < 2e-4) break;
    }
  }
  return matrix;
}

/** +1 if the scan's normals point out of the tooth where it now lies, else -1. */
function facingSide(value, source, matrix) {
  let agree = 0;
  for (const point of every(source, 600)) {
    const { at, facing } = placed(matrix, point);
    const inside = value(at.map((c, a) => c - 0.6 * facing[a]));
    const outside = value(at.map((c, a) => c + 0.6 * facing[a]));
    agree += Math.sign(inside - outside) || 0;
  }
  return agree < 0 ? -1 : 1;
}

/** How well the CT's edges lie on the scan: the share that agree, and the usual distance. */
export function fitQuality(volume, source, matrix, levels) {
  const value = reader(volume);
  const least = 0.2 * (levels.teeth - levels.soft);
  const side = facingSide(value, source, matrix);
  const found = [];
  for (const point of source) {
    const { at, facing } = placed(matrix, point);
    const s = edge(value, at, facing.map((c) => c * side), 1.5, least);
    if (s !== null) found.push(Math.abs(s));
  }
  found.sort((a, b) => a - b);
  return {
    within: found.filter((d) => d <= GOOD + 1e-9).length / Math.max(1, source.length),
    typical: found.length ? found[found.length >> 1] : null,
  };
}

/**
 * @param volume  the CT, or at least the part of it with the teeth
 * @param scans   [{ jaw, found }] the scan read as an upper and/or a lower jaw
 * @param positions the scan's triangles
 * @param levels  { teeth, soft, enamel } densities in the CT's own units
 * @param teeth   [{ fdi, positions }] of the optional tooth finder, when it has run
 * @param separation the upper/lower jaw separation of the CT, when there is one
 * @returns {{ matrix, jaw, within, typical, weak, center }} center = the middle of the
 *   placed crowns. Throws with code 'not-teeth' (no crowns on the scan) or 'no-fit'.
 */
export function autoFit({ volume, positions, scans, levels, teeth = null, separation = null, onProgress }) {
  const value = reader(volume);
  const least = 0.2 * (levels.teeth - levels.soft);
  let best = null;
  let dense = null;
  let enamel = null;
  let done = 0;
  let crowned = false;
  for (const { jaw, found } of scans) {
    if (found.regions.length < 3) continue;
    const source = crownPoints(positions, found);
    if (source.length < 200) continue;
    crowned = true;
    const points = source.map((s) => s.p);

    let rough = null;
    const mine = teeth?.filter((t) => ARCH[jaw].includes(t.fdi));
    if (mine?.length >= 3) {
      const target = every(
        mine.flatMap((t) => Array.from({ length: t.positions.length / 3 }, (_, i) => [t.positions[i * 3], t.positions[i * 3 + 1], t.positions[i * 3 + 2]])),
        TARGET
      );
      rough = settle(fromNumbers(found, jaw, mine), points, target);
    }
    if (!rough || rough.score < 0.5) {
      let target = null;
      if (separation) {
        dense ||= densePoints(volume, levels.teeth, () => true);
        const own = dense.filter(onJawTeeth(separation, jaw));
        if (own.length > 500) target = own;
      }
      // With the jaws not told apart, enamel alone says where the crowns are.
      target ||= enamel ||= densePoints(volume, levels.enamel ?? levels.teeth, () => true);
      if (target.length > 500) {
        const thinned = every(target, TARGET);
        const other = settle(fromAnatomy(found, jaw, points, thinned, !separation), points, thinned);
        if (other && (!rough || other.score > rough.score)) rough = other;
      }
    }
    onProgress?.(++done * 2 - 1, scans.length * 2);
    if (!rough) continue;

    const side = facingSide(value, source, rough.matrix);
    const matrix = ontoEdges(value, source, rough.matrix, least, side);
    const quality = fitQuality(volume, source, matrix, levels);
    onProgress?.(done * 2, scans.length * 2);
    if (!best || quality.within > best.within) best = { matrix, jaw, ...quality, center: mean(points.map((p) => applyMatrix(matrix, p))) };
  }
  if (!crowned) throw fail('not-teeth');
  if (!best || best.within < POOR) throw fail('no-fit');
  return { ...best, weak: best.within < WEAK };
}

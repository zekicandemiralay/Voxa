// Finding the teeth on a surface scan of one jaw, from its shape alone.
//
// Where a tooth meets the gum, or another tooth, the surface is hollow. Cutting
// the surface along hollow places leaves a piece per tooth. This is geometry,
// not recognition: it can be wrong, and everything it proposes can be corrected.
//
// All lengths are millimetres. Teeth are named with FDI numbers.
import { cross, dot, normalize } from './vec.js';

export const JAWS = ['upper', 'lower'];

// Typical crown widths, central incisor to third molar. Only used to keep the
// numbering right across gaps and to flag odd results, never reported as a measurement.
const TYPICAL = {
  upper: [8.6, 6.6, 7.6, 7.1, 6.8, 10.0, 9.0, 8.6],
  lower: [5.3, 5.9, 6.9, 7.0, 7.1, 11.0, 10.4, 10.0],
};

const THRESHOLDS = [0.05, 0.12, 0.18, 0.25, 0.32, 0.42, 0.55, 0.7]; // hollowness, 1/mm
const TRIMS = [0, 0.22, 0.45, 0.7, 0.95]; // mm taken off beside the grooves
const MIN_AREA = 28;
const MAX_AREA = 420;
const SOLID = 0.75; // how much of its own outline a crown's surface covers, at least
const SAME = 0.6; // two pieces sharing this much are one piece seen twice
const SHARED = 0.3; // two teeth may share no more than this
const MIN_SEEN = 3; // cuts a piece must turn up in
const CLEAR = 1.5; // mm between anything tooth-sized and where the gum starts
const MAX_TEETH = 16;
const MAX_PIECES = 48; // more bumps than this is not a scan of teeth
const SUNKEN = 6; // mm below the other crowns' tips: a bulge of the gum, not a tooth
const UNDER = 3; // mm lower than a crown right over or beside it ...
const BURIED = 0.5; // ... for this share of a piece: it is gum under a crown
const SCRAP = 40; // mm²: a loose piece smaller than this (and than 2 % of the scan) is noise
const CELL = 0.1; // mm, the grid a crown's outline is drawn on
const TRIM = 0.45; // mm: what is thinner than twice this is not part of a crown
const SWING = 35; // degrees a tooth's own direction may differ from the arch's
const LEAN = 0.25; // what staying with the arch is worth against a tighter box
const EDGE = 1.2; // mm below the tip: an incisor's biting edge
const NARROW = 0.8; // a back tooth less than this deep, for its width, was found only in part
const DEPTH = 4; // mm below its tip that still counts as crown: contact points are no deeper

/** Guesses the jaw from a file name; null when the name does not say. */
export function guessJaw(name) {
  const text = String(name).split(/[\\/]/).pop().toLocaleLowerCase('en').replace(/ü/g, 'u');
  const words = text.split(/[^a-z]+/);
  const has = (...starts) => words.some((word) => starts.some((s) => (s.length > 3 ? word.startsWith(s) : word === s)));
  const upper = has('upper', 'maxil', 'ust', 'max', 'ustcene');
  const lower = has('lower', 'mandib', 'alt', 'mand', 'altcene');
  return upper === lower ? null : upper ? 'upper' : 'lower';
}

// Scans of the bite itself, which are neither jaw.
const BITE = /(bite|occlu|oklu|kapan|isir|ısır)/i;

/**
 * Which file is the upper jaw and which the lower: what the person chose, else what
 * the names say, else the files in order. settings: { [path]: { jaw: 'upper'|'lower'|'none' } }
 */
export function jawFiles(paths, settings = {}) {
  const jaws = { upper: null, lower: null };
  const open = [];
  for (const path of paths) {
    const chosen = settings[path]?.jaw;
    if (!chosen) open.push(path);
    else if (JAWS.includes(chosen)) jaws[chosen] ||= path;
  }
  for (const path of open) {
    const guess = guessJaw(path);
    if (guess) jaws[guess] ||= path;
  }
  for (const path of open) {
    if (guessJaw(path) || BITE.test(path.split('/').pop())) continue;
    const free = JAWS.find((jaw) => !jaws[jaw]);
    if (free) jaws[free] = path;
  }
  return jaws;
}

/** Far from what that tooth usually measures: worth a second look, often a wrong cut. */
export function unusualWidth(fdi, width) {
  const typical = TYPICAL[fdi < 30 ? 'upper' : 'lower'][(fdi % 10) - 1];
  return width < typical * 0.72 || width > typical * 1.3;
}

// ---- the surface ----------------------------------------------------------------

/** Joins the corners of an unindexed triangle list that share a position. */
export function weld(positions) {
  const corners = positions.length / 3;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  let size = 16;
  while (size < corners * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const index = new Int32Array(corners);
  const first = [];
  for (let c = 0; c < corners; c++) {
    const a = bits[c * 3];
    const b = bits[c * 3 + 1];
    const d = bits[c * 3 + 2];
    let slot = ((Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(d, 83492791)) >>> 0) % size;
    for (;;) {
      const vertex = table[slot];
      if (vertex < 0) {
        table[slot] = first.length;
        index[c] = first.length;
        first.push(c);
        break;
      }
      const o = first[vertex] * 3;
      if (bits[o] === a && bits[o + 1] === b && bits[o + 2] === d) {
        index[c] = vertex;
        break;
      }
      slot = (slot + 1) % size;
    }
  }

  const count = first.length;
  const vertices = new Float32Array(count * 3);
  for (let v = 0; v < count; v++) vertices.set(positions.subarray(first[v] * 3, first[v] * 3 + 3), v * 3);

  const normals = new Float32Array(count * 3);
  const areas = new Float32Array(count);
  const degree = new Int32Array(count);
  const total = [0, 0, 0];
  let area = 0;
  for (let t = 0; t < corners; t += 3) {
    const i = index[t] * 3;
    const j = index[t + 1] * 3;
    const k = index[t + 2] * 3;
    const ux = vertices[j] - vertices[i];
    const uy = vertices[j + 1] - vertices[i + 1];
    const uz = vertices[j + 2] - vertices[i + 2];
    const vx = vertices[k] - vertices[i];
    const vy = vertices[k + 1] - vertices[i + 1];
    const vz = vertices[k + 2] - vertices[i + 2];
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    const double = Math.hypot(nx, ny, nz);
    total[0] += nx / 2;
    total[1] += ny / 2;
    total[2] += nz / 2;
    area += double / 2;
    for (let n = 0; n < 3; n++) {
      const v = index[t + n];
      normals[v * 3] += nx;
      normals[v * 3 + 1] += ny;
      normals[v * 3 + 2] += nz;
      areas[v] += double / 6;
      degree[v] += 2;
    }
  }
  for (let v = 0; v < count; v++) {
    const l = Math.hypot(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]) || 1;
    normals[v * 3] /= l;
    normals[v * 3 + 1] /= l;
    normals[v * 3 + 2] /= l;
  }

  const start = new Int32Array(count + 1);
  for (let v = 0; v < count; v++) start[v + 1] = start[v] + degree[v];
  const neighbors = new Int32Array(start[count]);
  const filled = start.slice(0, count);
  for (let t = 0; t < corners; t += 3) {
    for (let e = 0; e < 3; e++) {
      const p = index[t + e];
      neighbors[filled[p]++] = index[t + ((e + 1) % 3)];
      neighbors[filled[p]++] = index[t + ((e + 2) % 3)];
    }
  }
  // `facing` is how one-sided the surface is: near 1 for an open sheet, 0 for a closed solid.
  const facing = area ? Math.hypot(...total) / area : 0;
  return { count, vertices, normals, areas, index, start, neighbors, area, normalSum: total, facing };
}

/** The typical distance between neighbouring points. */
function meanEdge({ count, vertices: p, start, neighbors }) {
  let sum = 0;
  let used = 0;
  for (let v = 0; v < count; v += 64) {
    for (let e = start[v]; e < start[v + 1]; e++) {
      const u = neighbors[e];
      const length = Math.hypot(p[u * 3] - p[v * 3], p[u * 3 + 1] - p[v * 3 + 1], p[u * 3 + 2] - p[v * 3 + 2]);
      if (length < 1e-5) continue;
      sum += length;
      used++;
    }
  }
  return used ? sum / used : 0.2;
}

/** How hollow the surface is at each vertex (curvature, 1/mm; positive = a groove). */
export function hollowness(mesh) {
  const { count, vertices: p, normals: n, start, neighbors } = mesh;
  let value = new Float32Array(count);
  for (let v = 0; v < count; v++) {
    let sum = 0;
    let used = 0;
    for (let e = start[v]; e < start[v + 1]; e++) {
      const u = neighbors[e];
      const dx = p[u * 3] - p[v * 3];
      const dy = p[u * 3 + 1] - p[v * 3 + 1];
      const dz = p[u * 3 + 2] - p[v * 3 + 2];
      const square = dx * dx + dy * dy + dz * dz;
      if (square < 1e-10) continue;
      sum += (2 * (dx * n[v * 3] + dy * n[v * 3 + 1] + dz * n[v * 3 + 2])) / square;
      used++;
    }
    value[v] = used ? sum / used : 0;
  }
  // Smoothed over about a third of a millimetre, however finely the scan is cut.
  const passes = Math.min(10, Math.max(1, Math.round((0.34 / meanEdge(mesh)) ** 2)));
  for (let pass = 0; pass < passes; pass++) {
    const next = new Float32Array(count);
    for (let v = 0; v < count; v++) {
      let sum = value[v];
      for (let e = start[v]; e < start[v + 1]; e++) sum += value[neighbors[e]];
      next[v] = sum / (start[v + 1] - start[v] + 1);
    }
    value = next;
  }
  return value;
}

// Eigenvector of the smallest eigenvalue of a symmetric 3x3 matrix (Jacobi).
function flattestAxis(m) {
  const a = m.map((row) => row.slice());
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 40; sweep++) {
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ]) {
      if (Math.abs(a[p][q]) < 1e-12) continue;
      const theta = (a[q][q] - a[p][p]) / (2 * a[p][q]);
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
      const c = 1 / Math.sqrt(t * t + 1);
      const s = t * c;
      for (let k = 0; k < 3; k++) {
        const x = a[k][p];
        const y = a[k][q];
        a[k][p] = c * x - s * y;
        a[k][q] = s * x + c * y;
      }
      for (let k = 0; k < 3; k++) {
        const x = a[p][k];
        const y = a[q][k];
        a[p][k] = c * x - s * y;
        a[q][k] = s * x + c * y;
        const vp = v[k][p];
        const vq = v[k][q];
        v[k][p] = c * vp - s * vq;
        v[k][q] = s * vp + c * vq;
      }
    }
  }
  let best = 0;
  for (let i = 1; i < 3; i++) if (a[i][i] < a[best][best]) best = i;
  return normalize([v[0][best], v[1][best], v[2][best]]);
}

/** The direction the biting surfaces face. A jaw is flat: it is its thinnest axis. */
export function biteDirection(mesh, hollow) {
  const { count, vertices: p, areas, area } = mesh;
  const center = [0, 0, 0];
  for (let v = 0; v < count; v++) for (let k = 0; k < 3; k++) center[k] += (p[v * 3 + k] * areas[v]) / area;
  const spread = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let v = 0; v < count; v++) {
    const d = [p[v * 3] - center[0], p[v * 3 + 1] - center[1], p[v * 3 + 2] - center[2]];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) spread[i][j] += (d[i] * d[j] * areas[v]) / area;
  }
  const axis = flattestAxis(spread);
  let sign;
  if (mesh.facing > 0.15) {
    // An open scan was seen from the biting side, so most of it faces that way.
    sign = dot(axis, mesh.normalSum);
  } else {
    // A closed model: the toothed side has far more grooves than the flat base.
    sign = 0;
    for (let v = 0; v < count; v++) {
      if (hollow[v] < 0.4) continue;
      sign += (p[v * 3] - center[0]) * axis[0] + (p[v * 3 + 1] - center[1]) * axis[1] + (p[v * 3 + 2] - center[2]) * axis[2] > 0 ? areas[v] : -areas[v];
    }
  }
  return sign < 0 ? axis.map((c) => -c) : axis;
}

// ---- pieces ---------------------------------------------------------------------

/** One ring further: every vertex beside one marked `value` is marked `value` too. */
function spread({ count, start, neighbors }, marks, value) {
  const next = marks.slice();
  for (let v = 0; v < count; v++) {
    if (marks[v] === value) continue;
    for (let e = start[v]; e < start[v + 1]; e++) {
      if (marks[neighbors[e]] === value) {
        next[v] = value;
        break;
      }
    }
  }
  return next;
}

/** Connected patches among the vertices marked in `open`. */
function patches(mesh, local, open) {
  const { count, areas, start, neighbors } = mesh;
  const seen = new Uint8Array(count);
  const stack = new Int32Array(count);
  const list = [];
  for (let seed = 0; seed < count; seed++) {
    if (seen[seed] || !open[seed]) continue;
    const patch = { area: 0, center: [0, 0, 0], min: [Infinity, Infinity], max: [-Infinity, -Infinity], top: -Infinity, vertices: [] };
    let top = 0;
    stack[top++] = seed;
    seen[seed] = 1;
    while (top) {
      const v = stack[--top];
      patch.vertices.push(v);
      const a = areas[v];
      const x = local[v * 3];
      const y = local[v * 3 + 1];
      const h = local[v * 3 + 2];
      patch.area += a;
      patch.center[0] += x * a;
      patch.center[1] += y * a;
      patch.center[2] += h * a;
      if (x < patch.min[0]) patch.min[0] = x;
      if (x > patch.max[0]) patch.max[0] = x;
      if (y < patch.min[1]) patch.min[1] = y;
      if (y > patch.max[1]) patch.max[1] = y;
      if (h > patch.top) patch.top = h;
      for (let e = start[v]; e < start[v + 1]; e++) {
        const u = neighbors[e];
        if (!seen[u] && open[u]) {
          seen[u] = 1;
          stack[top++] = u;
        }
      }
    }
    if (patch.area > 0) patch.center = patch.center.map((c) => c / patch.area);
    list.push(patch);
  }
  return list;
}

/** The area of a box around a patch, turned to lie along the patch itself. */
function outline(local, patch) {
  const [cx, cy] = patch.center;
  let xx = 0;
  let yy = 0;
  let xy = 0;
  for (const v of patch.vertices) {
    const x = local[v * 3] - cx;
    const y = local[v * 3 + 1] - cy;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const low = [Infinity, Infinity];
  const high = [-Infinity, -Infinity];
  for (const v of patch.vertices) {
    const x = local[v * 3] - cx;
    const y = local[v * 3 + 1] - cy;
    const turned = [x * cos + y * sin, y * cos - x * sin];
    for (let k = 0; k < 2; k++) {
      if (turned[k] < low[k]) low[k] = turned[k];
      if (turned[k] > high[k]) high[k] = turned[k];
    }
  }
  return (high[0] - low[0]) * (high[1] - low[1]);
}

function toothLike(patch, local, level) {
  const extent = Math.max(patch.max[0] - patch.min[0], patch.max[1] - patch.min[1]);
  if (patch.area < MIN_AREA || patch.area > MAX_AREA || extent < 3.5 || extent > 16 || patch.top <= level - 8) return false;
  // A crown fills its outline; ridges of the gum or palate are lacy.
  return patch.area >= SOLID * outline(local, patch);
}

/**
 * Groove depths to try: fixed ones, and ones taken from this surface's own range,
 * because grooves read shallower on a coarsely or smoothly exported scan.
 */
function depths(hollow) {
  const sample = [];
  for (let v = 0; v < hollow.length; v += 5) sample.push(hollow[v]);
  sample.sort((a, b) => a - b);
  const own = [0.68, 0.74, 0.8, 0.86, 0.9].map((q) => sample[Math.floor(q * (sample.length - 1))]);
  return [...new Set([...THRESHOLDS, ...own.filter((v) => v > 0.03)].map((v) => Math.round(v * 100) / 100))];
}

/** Counts a piece with the one it (nearly) is, or adds it as new. `mark` is scratch space. */
function remember(found, piece, mark) {
  for (const v of piece.vertices) mark[v] = 1;
  const same = found.find(({ piece: other }) => {
    if (other.min[0] > piece.max[0] || other.max[0] < piece.min[0] || other.min[1] > piece.max[1] || other.max[1] < piece.min[1]) return false;
    let common = 0;
    for (const v of other.vertices) common += mark[v];
    return common > SAME * (other.vertices.length + piece.vertices.length - common);
  });
  for (const v of piece.vertices) mark[v] = 0;
  if (!same) found.push({ piece, seen: 1 });
  else {
    same.seen++;
    if (piece.area > same.piece.area) same.piece = piece;
  }
}

// Steps from a cell of the grid below to those within a millimetre of it.
const AROUND = [-2, -1, 0, 1, 2].flatMap((x) => [-2, -1, 0, 1, 2].map((y) => x * 4096 + y));

/**
 * Which pieces lie mostly beneath another one, seen from the biting side. A band of gum
 * under the side of a crown can come out tooth-sized; teeth in a row stand side by side.
 */
function buried(pieces, local) {
  const maps = pieces.map((piece) => {
    const heights = new Map(); // the highest point in each half-millimetre cell
    for (const v of piece.vertices) {
      const cell = (Math.round(local[v * 3] * 2) + 2048) * 4096 + Math.round(local[v * 3 + 1] * 2) + 2048;
      if (!(heights.get(cell) >= local[v * 3 + 2])) heights.set(cell, local[v * 3 + 2]);
    }
    return heights;
  });
  return maps.map((heights, i) => {
    let under = 0;
    for (const [cell, height] of heights) {
      if (maps.some((other, j) => j !== i && AROUND.some((step) => other.get(cell + step) > height + UNDER))) under++;
    }
    return under > BURIED * heights.size;
  });
}

/**
 * The pieces that look like teeth. No one groove depth separates every tooth of a real
 * scan: a bridge a few points wide joins a tooth to its neighbour or to the gum. So the
 * surface is cut at several depths, each time also trimming a strip beside the grooves,
 * and a real crown is what keeps turning up the same.
 */
function findTeeth(mesh, hollow, local, level) {
  const { count } = mesh;
  const edge = meanEdge(mesh);
  const trims = [...new Set(TRIMS.map((mm) => Math.round(mm / edge)))];
  const mark = new Uint8Array(count);
  const found = []; // different pieces: { piece, seen }
  let gum = [];
  let gumArea = -1;
  for (const threshold of depths(hollow)) {
    let open = new Uint8Array(count);
    for (let v = 0; v < count; v++) open[v] = hollow[v] <= threshold ? 1 : 0;
    let trimmed = 0;
    for (const rings of trims) {
      for (; trimmed < rings; trimmed++) open = spread(mesh, open, 0);
      const all = patches(mesh, local, open);
      const big = all.filter((p) => p.area > MAX_AREA);
      const area = big.reduce((sum, p) => sum + p.area, 0);
      if (area > gumArea) {
        gum = big;
        gumArea = area;
      }
      for (const piece of all) if (toothLike(piece, local, level)) remember(found, piece, mark);
    }
  }

  // The most often seen and largest first; then whatever does not overlap those.
  const recurring = found.filter((c) => c.seen >= MIN_SEEN).sort((a, b) => b.seen * b.piece.area - a.seen * a.piece.area);
  const owner = new Int16Array(count); // 1 + the tooth's place in `teeth`
  const teeth = [];
  for (const { piece } of recurring) {
    const shared = new Map();
    let total = 0;
    for (const v of piece.vertices) {
      if (!owner[v]) continue;
      shared.set(owner[v], (shared.get(owner[v]) || 0) + 1);
      total++;
    }
    if (total > SHARED * piece.vertices.length) continue;
    if ([...shared].some(([i, n]) => n > SHARED * teeth[i - 1].vertices.length)) continue;
    teeth.push(piece);
    for (const v of piece.vertices) owner[v] ||= teeth.length;
    if (teeth.length > MAX_PIECES) break;
  }

  // The gum starts well away from anything tooth-sized, so that fissures and half-found
  // crowns are filled from the tooth and not from the gum.
  let near = new Uint8Array(count);
  for (const { piece } of recurring) for (const v of piece.vertices) near[v] = 1;
  for (let ring = Math.round(CLEAR / edge); ring > 0; ring--) near = spread(mesh, near, 1);
  const clear = gum.map((patch) => ({ vertices: patch.vertices.filter((v) => !near[v]) }));

  const tips = teeth.map((piece) => piece.top).sort((a, b) => a - b);
  const under = teeth.length > MAX_PIECES ? [] : buried(teeth, local);
  const standing = teeth.filter((piece, i) => piece.top >= tips[tips.length >> 1] - SUNKEN && !under[i]);

  return {
    teeth: standing.length > MAX_PIECES ? standing : standing.slice(0, MAX_TEETH),
    // What lies under a crown is known to be gum: the crown must not grow into it.
    gum: [...(clear.some((patch) => patch.vertices.length) ? clear : gum), ...teeth.filter((_, i) => under[i])],
  };
}

/**
 * Gives every vertex to a tooth (1..n) or the gum (0): the pieces grow into what
 * is left, flat places first, so borders end up at the bottom of the grooves.
 */
function grow(mesh, hollow, teeth, gum) {
  const { count, start, neighbors } = mesh;
  const owner = new Int16Array(count).fill(-1);
  for (const patch of gum) for (const v of patch.vertices) owner[v] = 0;
  teeth.forEach((patch, i) => {
    for (const v of patch.vertices) owner[v] = i + 1;
  });
  const BUCKETS = 256;
  const bucket = (v) => Math.min(BUCKETS - 1, Math.max(0, Math.floor((hollow[v] + 1) * 60)));
  const queues = Array.from({ length: BUCKETS }, () => []);
  const queued = new Uint8Array(count);
  const offer = (v) => {
    for (let e = start[v]; e < start[v + 1]; e++) {
      const u = neighbors[e];
      if (owner[u] < 0 && !queued[u]) {
        queued[u] = 1;
        queues[bucket(u)].push(u);
      }
    }
  };
  for (let v = 0; v < count; v++) if (owner[v] >= 0) offer(v);
  let level = 0;
  while (level < BUCKETS) {
    const v = queues[level].pop();
    if (v === undefined) {
      level++;
      continue;
    }
    // The flattest neighbour that already has an owner decides.
    let chosen = -1;
    let flattest = Infinity;
    for (let e = start[v]; e < start[v + 1]; e++) {
      const u = neighbors[e];
      if (owner[u] >= 0 && hollow[u] < flattest) {
        flattest = hollow[u];
        chosen = owner[u];
      }
    }
    owner[v] = Math.max(0, chosen);
    const before = level;
    offer(v);
    // A newly reached vertex may be flatter than the current level.
    for (let l = 0; l < before; l++) {
      if (queues[l].length) {
        level = l;
        break;
      }
    }
  }
  for (let v = 0; v < count; v++) if (owner[v] < 0) owner[v] = 0;
  return owner;
}

// ---- the arch -------------------------------------------------------------------

/** The line the arch mirrors about, and which way along it is the front. */
function archAxis(centers) {
  const mean = centers.reduce((s, c) => [s[0] + c[0] / centers.length, s[1] + c[1] / centers.length], [0, 0]);
  let best = null;
  for (let degrees = 0; degrees < 360; degrees += 3) {
    const angle = (degrees * Math.PI) / 180;
    const front = [Math.cos(angle), Math.sin(angle)];
    const side = [-front[1], front[0]];
    const rel = centers.map((c) => [(c[0] - mean[0]) * side[0] + (c[1] - mean[1]) * side[1], (c[0] - mean[0]) * front[0] + (c[1] - mean[1]) * front[1]]);
    for (let offset = -7; offset <= 7; offset += 0.5) {
      // In the front part of the U there are teeth near the middle line; in the back part none.
      let middle = 0;
      let middleCount = 0;
      for (const [x, y] of rel) {
        const near = Math.max(0, 1 - Math.abs(x - offset) / 13);
        middle += near * y;
        middleCount += near;
      }
      if (!middleCount || middle / middleCount < 2) continue;
      let error = 0;
      for (const [x, y] of rel) {
        const mx = 2 * offset - x;
        let nearest = 9;
        for (const [ox, oy] of rel) nearest = Math.min(nearest, Math.hypot(ox - mx, oy - y));
        error += nearest;
      }
      error = error / rel.length - 0.05 * (middle / middleCount);
      if (!best || error < best.error) best = { error, front, side, offset };
    }
  }
  if (!best) best = { front: [0, 1], side: [-1, 0], offset: 0 };
  const { front, side, offset } = best;
  return { front, side, origin: [mean[0] + side[0] * offset, mean[1] + side[1] * offset] };
}

/** FDI numbers for the pieces (0 = does not fit anywhere). */
function numberTeeth(pieces, axis, rightSign, jaw) {
  const typical = TYPICAL[jaw];
  const quadrant = jaw === 'upper' ? { right: 1, left: 2 } : { right: 4, left: 3 };
  const placed = pieces.map((piece, i) => {
    const dx = piece.center[0] - axis.origin[0];
    const dy = piece.center[1] - axis.origin[1];
    const x = dx * axis.side[0] + dy * axis.side[1];
    const y = dx * axis.front[0] + dy * axis.front[1];
    return { i, x, y, angle: Math.atan2(x, y), center: piece.center };
  });
  const numbers = new Array(pieces.length).fill(0);
  for (const half of ['right', 'left']) {
    const sign = half === 'right' ? rightSign : -rightSign;
    const row = placed.filter((p) => p.x * sign >= 0).sort((a, b) => Math.abs(a.angle) - Math.abs(b.angle));
    let number = 1;
    let previous = null;
    for (const tooth of row) {
      if (previous) {
        number++;
        const apart = Math.hypot(tooth.center[0] - previous.center[0], tooth.center[1] - previous.center[1]);
        // Room for a whole further tooth means one is missing or was not found.
        let expected = (typical[Math.min(7, number - 2)] + typical[Math.min(7, number - 1)]) / 2;
        while (number < 8 && apart > expected + 0.7 * typical[number - 1]) {
          expected += typical[number - 1];
          number++;
        }
      } else {
        let reach = typical[0] / 2;
        while (number < 8 && Math.abs(tooth.x) > reach + 0.8 * typical[number - 1]) {
          reach += typical[number - 1] * 0.75;
          number++;
        }
      }
      if (number > 8) break;
      numbers[tooth.i] = quadrant[half] * 10 + number;
      previous = tooth;
    }
  }
  return numbers;
}

// ---- widths ---------------------------------------------------------------------

/** The distance between two points measured parallel to the biting plane. */
export function toothWidth([a, b], up) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const vertical = dot(d, up);
  return Math.sqrt(Math.max(0, dot(d, d) - vertical * vertical));
}

/** Where a tooth touches another: the middle of their common border, towards the crown. */
function contact(mesh, local, owner, tooth, other) {
  const { start, neighbors } = mesh;
  const sum = [0, 0];
  let weight = 0;
  for (const v of tooth.vertices) {
    for (let e = start[v]; e < start[v + 1]; e++) {
      if (owner[neighbors[e]] !== other) continue;
      const w = Math.max(0, local[v * 3 + 2] - (tooth.top - 5)) + 0.05;
      sum[0] += local[v * 3] * w;
      sum[1] += local[v * 3 + 1] * w;
      weight += w;
      break;
    }
  }
  return weight ? [sum[0] / weight, sum[1] / weight] : null;
}

/**
 * A tooth seen from the biting side, drawn on a fine grid, with everything thinner than
 * twice TRIM removed: ragged material between teeth, which a scanner invents where it
 * cannot see, is not part of the crown. Gives the points that remain, and the rim.
 */
function solidCrown(local, index, faces, vertices, floor) {
  const reach = Math.round(TRIM / CELL);
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const v of vertices) {
    x0 = Math.min(x0, local[v * 3]);
    x1 = Math.max(x1, local[v * 3]);
    y0 = Math.min(y0, local[v * 3 + 1]);
    y1 = Math.max(y1, local[v * 3 + 1]);
  }
  x0 -= (reach + 2) * CELL;
  y0 -= (reach + 2) * CELL;
  const nx = Math.ceil((x1 - x0) / CELL) + reach + 3;
  const ny = Math.ceil((y1 - y0) / CELL) + reach + 3;
  const mask = new Uint8Array(nx * ny);
  const cell = (v) => Math.round((local[v * 3 + 1] - y0) / CELL) * nx + Math.round((local[v * 3] - x0) / CELL);
  for (const v of vertices) mask[cell(v)] = 1;
  for (const t of faces) {
    if ([0, 1, 2].some((k) => local[index[t + k] * 3 + 2] < floor)) continue;
    const [a, b, c] = [0, 1, 2].map((k) => {
      const v = index[t + k];
      return [(local[v * 3] - x0) / CELL, (local[v * 3 + 1] - y0) / CELL];
    });
    const double = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
    if (Math.abs(double) < 1e-9) continue;
    const lowX = Math.max(0, Math.floor(Math.min(a[0], b[0], c[0])));
    const lowY = Math.max(0, Math.floor(Math.min(a[1], b[1], c[1])));
    const highX = Math.min(nx - 1, Math.ceil(Math.max(a[0], b[0], c[0])));
    const highY = Math.min(ny - 1, Math.ceil(Math.max(a[1], b[1], c[1])));
    for (let y = lowY; y <= highY; y++) {
      for (let x = lowX; x <= highX; x++) {
        const u = ((b[0] - x) * (c[1] - y) - (c[0] - x) * (b[1] - y)) / double;
        const w = ((c[0] - x) * (a[1] - y) - (a[0] - x) * (c[1] - y)) / double;
        if (u >= -0.05 && w >= -0.05 && u + w <= 1.05) mask[y * nx + x] = 1;
      }
    }
  }
  // Holes enclosed by the tooth belong to it.
  const outside = new Uint8Array(nx * ny);
  const stack = [0];
  outside[0] = 1;
  while (stack.length) {
    const p = stack.pop();
    const x = p % nx;
    for (const q of [x > 0 ? p - 1 : -1, x < nx - 1 ? p + 1 : -1, p - nx, p + nx]) {
      if (q >= 0 && q < mask.length && !mask[q] && !outside[q]) {
        outside[q] = 1;
        stack.push(q);
      }
    }
  }
  for (let p = 0; p < mask.length; p++) if (!outside[p]) mask[p] = 1;

  const disk = [];
  for (let y = -reach; y <= reach; y++) for (let x = -reach; x <= reach; x++) if (x * x + y * y <= reach * reach + 1) disk.push(y * nx + x);
  // Shrunk by TRIM and grown back: thin things do not return.
  const core = new Uint8Array(nx * ny);
  for (let p = 0; p < mask.length; p++) if (mask[p] && disk.every((d) => mask[p + d])) core[p] = 1;
  const solid = new Uint8Array(nx * ny);
  for (let p = 0; p < core.length; p++) if (core[p]) for (const d of disk) solid[p + d] = mask[p + d];

  const kept = vertices.filter((v) => solid[cell(v)]);
  const rim = [];
  for (let p = nx; p < solid.length - nx; p++) {
    if (solid[p] && !(solid[p - 1] && solid[p + 1] && solid[p - nx] && solid[p + nx])) rim.push([x0 + (p % nx) * CELL, y0 + Math.floor(p / nx) * CELL]);
  }
  return kept.length >= 8 ? { vertices: kept, rim } : { vertices, rim: vertices.map((v) => [local[v * 3], local[v * 3 + 1]]) };
}

/**
 * The tooth's own mesiodistal direction: the one whose box around the crown is smallest,
 * near the direction of the arch there. A rounded or slanted crown says little, and then
 * the arch decides.
 */
function ownDirection(rim, arch, lean) {
  const base = Math.atan2(arch[1], arch[0]);
  const tried = [];
  let smallest = Infinity;
  for (let degrees = -SWING; degrees <= SWING; degrees++) {
    const angle = base + (degrees * Math.PI) / 180;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    let [a, b, c, d] = [Infinity, -Infinity, Infinity, -Infinity];
    for (const [x, y] of rim) {
      const t = x * cos + y * sin;
      const u = y * cos - x * sin;
      if (t < a) a = t;
      if (t > b) b = t;
      if (u < c) c = u;
      if (u > d) d = u;
    }
    const box = (b - a) * (d - c);
    smallest = Math.min(smallest, box);
    tried.push({ box, degrees, direction: [cos, sin] });
  }
  const score = ({ box, degrees }) => box / smallest + lean * (degrees / SWING) ** 2;
  return tried.reduce((best, next) => (score(next) < score(best) ? next : best)).direction;
}

/**
 * The direction of an incisor's biting edge: the long axis of its highest points. Null when
 * they do not form an edge, or one pointing far from the arch.
 */
function edgeDirection(local, vertices, top, arch) {
  const edge = vertices.filter((v) => local[v * 3 + 2] >= top - EDGE);
  if (edge.length < 12) return null;
  let [mx, my] = [0, 0];
  for (const v of edge) {
    mx += local[v * 3] / edge.length;
    my += local[v * 3 + 1] / edge.length;
  }
  let [xx, yy, xy] = [0, 0, 0];
  for (const v of edge) {
    const x = local[v * 3] - mx;
    const y = local[v * 3 + 1] - my;
    xx += x * x;
    yy += y * y;
    xy += x * y;
  }
  // An edge is at least about twice as long as it is thick.
  const apart = Math.hypot(xx - yy, 2 * xy);
  if (xx + yy + apart < 3.5 * (xx + yy - apart)) return null;
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  let along = [Math.cos(angle), Math.sin(angle)];
  if (along[0] * arch[0] + along[1] * arch[1] < 0) along = [-along[0], -along[1]];
  return along[0] * arch[0] + along[1] * arch[1] >= Math.cos((SWING * Math.PI) / 180) ? along : null;
}

/**
 * The two ends of a crown: towards the middle line first, then away from it, as a caliper
 * held along the tooth and parallel to the biting plane would find them.
 * `before` and `after` are the neighbours' numbers in `owner`, 0 where there is none.
 */
function ends(mesh, local, owner, grown, faces, index, before, after, number) {
  const tooth = grown[index - 1];
  const unit = ([x, y]) => {
    const l = Math.hypot(x, y) || 1;
    return [x / l, y / l];
  };
  const from = before ? grown[before - 1].center : tooth.center;
  const to = after ? grown[after - 1].center : tooth.center;
  let arch = unit([to[0] - from[0], to[1] - from[1]]);
  // Where it touches its neighbours says more about the direction there.
  const near = before ? contact(mesh, local, owner, tooth, before) : null;
  const far = after ? contact(mesh, local, owner, tooth, after) : null;
  if (near && far) {
    const touch = unit([far[0] - near[0], far[1] - near[1]]);
    if (touch[0] * arch[0] + touch[1] * arch[1] > Math.cos((40 * Math.PI) / 180)) arch = unit([arch[0] + 2 * touch[0], arch[1] + 2 * touch[1]]);
  }

  // Deep below the biting side there is gum, not crown.
  let floor = tooth.top - DEPTH;
  let crown = tooth.vertices.filter((v) => local[v * 3 + 2] >= floor);
  if (crown.length < 8) {
    floor = -Infinity;
    crown = tooth.vertices;
  }
  const solid = solidCrown(local, mesh.index, faces, crown, floor);
  // Incisors have a biting edge to go by. A canine's slopes mislead more than its box helps.
  const along = (number <= 2 && edgeDirection(local, solid.vertices, tooth.top, arch)) || ownDirection(solid.rim, arch, number === 3 ? 3 * LEAN : LEAN);

  const t = (v) => local[v * 3] * along[0] + local[v * 3 + 1] * along[1];
  const s = (v) => local[v * 3 + 1] * along[0] - local[v * 3] * along[1];
  let low = Infinity;
  let high = -Infinity;
  const reach = (value) => {
    if (value < low) low = value;
    if (value > high) high = value;
  };
  for (const v of solid.vertices) {
    reach(t(v));
    // Where two teeth meet, the border lies half way to the neighbour's first vertex.
    for (let e = mesh.start[v]; e < mesh.start[v + 1]; e++) {
      const u = mesh.neighbors[e];
      if (owner[u] && (owner[u] === before || owner[u] === after)) reach((t(v) + t(u)) / 2);
    }
  }
  // Both ends on one line along the tooth, so that their distance is the width.
  const touching = (limit, direction) => solid.vertices.filter((v) => (t(v) - limit) * direction >= -0.35);
  const middle = (list) => {
    const sides = list.map(s).sort((a, b) => a - b);
    return sides.length ? sides[sides.length >> 1] : 0;
  };
  const first = touching(low, -1);
  const last = touching(high, 1);
  const side = (middle(first) + middle(last)) / 2;
  const end = (limit, list) => {
    let height = tooth.top;
    let nearest = Infinity;
    for (const v of list) {
      if (Math.abs(s(v) - side) < nearest) {
        nearest = Math.abs(s(v) - side);
        height = local[v * 3 + 2];
      }
    }
    return [along[0] * limit - along[1] * side, along[1] * limit + along[0] * side, height];
  };
  return [end(low, first), end(high, last)];
}

/**
 * A crown with a deep groove along it is often found only half, the rest counting as
 * gum. Gives each tooth the "gum" that lies inside its own outline and near its height.
 * `crowns` is in the order of the arch. A back tooth found much too narrow across is
 * also filled around the place its neighbours say its middle should be.
 */
function fillCrowns(mesh, local, owner, up, grown, crowns) {
  const disks = [];
  crowns.forEach(({ index, points: [a, b], back }, i) => {
    const tooth = grown[index - 1];
    let top = -Infinity;
    for (const v of tooth.vertices) top = Math.max(top, local[v * 3 + 2]);
    const width = Math.hypot(a[0] - b[0], a[1] - b[1]);
    const disk = { index, x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, radius: width * 0.52, floor: top - 4 };
    disks.push(disk);
    if (!back || !width) return;

    const across = [(a[1] - b[1]) / width, (b[0] - a[0]) / width];
    const side = (x, y) => x * across[0] + y * across[1];
    let [low, high] = [Infinity, -Infinity];
    for (const v of tooth.vertices) {
      if (local[v * 3 + 2] < disk.floor) continue;
      const s = side(local[v * 3], local[v * 3 + 1]);
      low = Math.min(low, s);
      high = Math.max(high, s);
    }
    if (high - low >= width * NARROW) return;
    // The line through the two neighbours, or through the two before an end tooth.
    const [p, q] = (crowns[i - 1] && crowns[i + 1] ? [i - 1, i + 1] : crowns[i - 1] ? [i - 2, i - 1] : [i + 1, i + 2]).map((j) => crowns[j] && grown[crowns[j].index - 1].center);
    if (!p || !q) return;
    const run = [q[0] - p[0], q[1] - p[1]];
    const to = [tooth.center[0] - p[0], tooth.center[1] - p[1]];
    const share = (to[0] * run[0] + to[1] * run[1]) / (run[0] * run[0] + run[1] * run[1] || 1);
    const shift = side(p[0] + run[0] * share - disk.x, p[1] + run[1] * share - disk.y);
    // No further than half a crown: beyond that the neighbours are the odd ones.
    if (Math.abs(shift) < width * 0.6) disks.push({ ...disk, x: disk.x + across[0] * shift, y: disk.y + across[1] * shift });
  });
  for (let v = 0; v < mesh.count; v++) {
    if (owner[v] || dot(mesh.normals.subarray(v * 3, v * 3 + 3), up) < -0.3) continue;
    let nearest = 1;
    let chosen = 0;
    for (const disk of disks) {
      if (local[v * 3 + 2] < disk.floor) continue;
      const share = Math.hypot(local[v * 3] - disk.x, local[v * 3 + 1] - disk.y) / disk.radius;
      if (share < nearest) {
        nearest = share;
        chosen = disk.index;
      }
    }
    if (chosen) {
      owner[v] = chosen;
      grown[chosen - 1].vertices.push(v);
    }
  }
  // The middle of a crown that gained a half is not where it was.
  for (const tooth of grown) {
    const sum = [0, 0, 0];
    let area = 0;
    for (const v of tooth.vertices) {
      area += mesh.areas[v];
      for (let k = 0; k < 3; k++) sum[k] += local[v * 3 + k] * mesh.areas[v];
    }
    if (area) tooth.center = sum.map((c) => c / area);
  }
}

// ---- all of it ------------------------------------------------------------------

/**
 * Local coordinates: x and y in the plane across `up`, h along it. x runs the way the jaw
 * itself is longest, so that nothing here depends on how the file happens to lie.
 */
function frame(mesh, up) {
  const { count, vertices, areas, area } = mesh;
  const a = normalize(cross(Math.abs(up[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], up));
  const b = cross(up, a);
  const flat = new Float32Array(count * 2);
  const center = [0, 0];
  for (let v = 0; v < count; v++) {
    const p = vertices.subarray(v * 3, v * 3 + 3);
    flat[v * 2] = dot(p, a);
    flat[v * 2 + 1] = dot(p, b);
    center[0] += (flat[v * 2] * areas[v]) / area;
    center[1] += (flat[v * 2 + 1] * areas[v]) / area;
  }
  let [xx, yy, xy] = [0, 0, 0];
  for (let v = 0; v < count; v++) {
    const x = flat[v * 2] - center[0];
    const y = flat[v * 2 + 1] - center[1];
    xx += x * x * areas[v];
    yy += y * y * areas[v];
    xy += x * y * areas[v];
  }
  const angle = Math.atan2(2 * xy, xx - yy) / 2;
  // Of the two ways along that line, the one the surface reaches further out to.
  let lean = 0;
  for (let v = 0; v < count; v++) lean += ((flat[v * 2] - center[0]) * Math.cos(angle) + (flat[v * 2 + 1] - center[1]) * Math.sin(angle)) ** 3 * areas[v];
  const turn = lean < 0 ? angle + Math.PI : angle;
  const e1 = a.map((c, k) => c * Math.cos(turn) + b[k] * Math.sin(turn));
  const e2 = cross(up, e1);
  const local = new Float32Array(mesh.count * 3);
  for (let v = 0; v < mesh.count; v++) {
    const p = mesh.vertices.subarray(v * 3, v * 3 + 3);
    local[v * 3] = dot(p, e1);
    local[v * 3 + 1] = dot(p, e2);
    local[v * 3 + 2] = dot(p, up);
  }
  return { e1, e2, local };
}

/** The scan without the small loose scraps floating about it, or null if it has none. */
function withoutScraps(mesh) {
  const { count, areas, start, neighbors, index, vertices } = mesh;
  const piece = new Int32Array(count).fill(-1);
  const sizes = [];
  const stack = [];
  for (let seed = 0; seed < count; seed++) {
    if (piece[seed] >= 0) continue;
    let area = 0;
    piece[seed] = sizes.length;
    stack.push(seed);
    while (stack.length) {
      const v = stack.pop();
      area += areas[v];
      for (let e = start[v]; e < start[v + 1]; e++) {
        const u = neighbors[e];
        if (piece[u] < 0) {
          piece[u] = sizes.length;
          stack.push(u);
        }
      }
    }
    sizes.push(area);
  }
  const scrap = sizes.map((area) => area < SCRAP && area < mesh.area * 0.02);
  if (!scrap.some(Boolean) || scrap.every(Boolean)) return null;
  const corners = [];
  for (let c = 0; c < index.length; c++) if (!scrap[piece[index[c]]]) corners.push(c);
  const positions = new Float32Array(corners.length * 3);
  corners.forEach((c, i) => positions.set(vertices.subarray(index[c] * 3, index[c] * 3 + 3), i * 3));
  return { positions, corners };
}

/**
 * The plane the biting tips lie on, which widths are measured parallel to: its normal,
 * or `up` unchanged when there are too few teeth to say.
 */
function occlusalNormal(mesh, grown, up) {
  if (grown.length < 6) return up;
  const tips = grown.map(({ vertices }) => {
    let tip = vertices[0];
    let best = -Infinity;
    for (const v of vertices) {
      const h = dot(mesh.vertices.subarray(v * 3, v * 3 + 3), up);
      if (h > best) {
        best = h;
        tip = v;
      }
    }
    return mesh.vertices.subarray(tip * 3, tip * 3 + 3);
  });
  const mean = [0, 1, 2].map((k) => tips.reduce((sum, p) => sum + p[k], 0) / tips.length);
  const spread = [0, 1, 2].map((i) => [0, 1, 2].map((j) => tips.reduce((sum, p) => sum + (p[i] - mean[i]) * (p[j] - mean[j]), 0)));
  let normal = flattestAxis(spread);
  if (dot(normal, up) < 0) normal = normal.map((c) => -c);
  // Far from where the scan says the biting side is, the tips were not all teeth.
  return dot(normal, up) > Math.cos((15 * Math.PI) / 180) ? normal : up;
}

/**
 * @param positions unindexed triangles of one jaw's scan
 * @returns {{
 *   jaw, up, region: Uint8Array,            // per corner: 0 = gum, n = regions[n-1]
 *   front,                                  // towards the front of the arch, if one was seen
 *   regions: { center, fdi }[],
 *   teeth: { [fdi]: [mesialPoint, distalPoint] }
 * }}
 */
export function findToothRegions(positions, options = {}) {
  const whole = weld(positions);
  const clean = withoutScraps(whole);
  if (!clean) return analyse(whole, options);
  const found = analyse(weld(clean.positions), options);
  const region = new Uint8Array(positions.length / 3);
  clean.corners.forEach((c, i) => {
    region[c] = found.region[i];
  });
  return { ...found, region };
}

function analyse(mesh, { jaw = 'upper', flip = false }) {
  const hollow = hollowness(mesh);
  let up = biteDirection(mesh, hollow);
  if (flip) up = up.map((c) => -c);

  let { e1, e2, local } = frame(mesh, up);
  // The height most crown tips reach.
  const heights = [];
  for (let v = 0; v < mesh.count; v += 7) heights.push(local[v * 3 + 2]);
  heights.sort((a, b) => a - b);
  const level = heights[Math.floor(heights.length * 0.98)] ?? 0;

  const found = findTeeth(mesh, hollow, local, level);
  const dental = found.teeth.length >= 3 && found.teeth.length <= MAX_PIECES;
  const pieces = dental ? found.teeth : [];
  const owner = grow(mesh, hollow, pieces, found.gum);
  // The grown crowns, not just their middles, are what gets measured.
  const grown = pieces.map((piece) => ({ ...piece, vertices: [] }));
  for (let v = 0; v < mesh.count; v++) if (owner[v] > 0) grown[owner[v] - 1].vertices.push(v);

  const teeth = {};
  let numbers = new Array(pieces.length).fill(0);
  let forward = null;
  if (dental) {
    const axis = archAxis(pieces.map((p) => [p.center[0], p.center[1]]));
    // Patient coordinates are left (x), posterior (y), superior (z): left = posterior x superior.
    const front = e1.map((c, k) => c * axis.front[0] + e2[k] * axis.front[1]);
    const side = e1.map((c, k) => c * axis.side[0] + e2[k] * axis.side[1]);
    forward = front;
    const superior = jaw === 'upper' ? up.map((c) => -c) : up;
    const left = cross(
      front.map((c) => -c),
      superior
    );
    const rightSign = dot(side, left) > 0 ? -1 : 1;
    numbers = numberTeeth(pieces, axis, rightSign, jaw);

    const byNumber = new Map(numbers.map((n, i) => [n, i]).filter(([n]) => n));
    const quadrants = jaw === 'upper' ? [1, 2] : [4, 3];
    // One row from one end of the arch to the other, to know each tooth's neighbours.
    const row = [];
    for (let n = 8; n >= 1; n--) if (byNumber.has(quadrants[0] * 10 + n)) row.push(quadrants[0] * 10 + n);
    for (let n = 1; n <= 8; n++) if (byNumber.has(quadrants[1] * 10 + n)) row.push(quadrants[1] * 10 + n);
    const piece = (number) => (number ? byNumber.get(number) + 1 : 0);
    const measure = () => {
      // The triangles of each piece: those with at least two corners in it.
      const faces = grown.map(() => []);
      for (let t = 0; t < mesh.index.length; t += 3) {
        const [a, b, c] = [owner[mesh.index[t]], owner[mesh.index[t + 1]], owner[mesh.index[t + 2]]];
        const o = a === b || a === c ? a : b === c ? b : 0;
        if (o) faces[o - 1].push(t);
      }
      return row.map((fdi, position) => {
        // The neighbour towards the middle line comes first.
        const step = Math.floor(fdi / 10) === quadrants[0] ? 1 : -1;
        return ends(mesh, local, owner, grown, faces[piece(fdi) - 1], piece(fdi), piece(row[position + step]), piece(row[position - step]), fdi % 10);
      });
    };
    // Measured once to know each crown's outline, and again once that is filled.
    fillCrowns(mesh, local, owner, up, grown, measure().map((points, i) => ({ index: piece(row[i]), points, back: row[i] % 10 >= 4 })));

    // Widths are taken parallel to the plane the biting tips themselves lie on.
    const level = occlusalNormal(mesh, row.map((fdi) => grown[piece(fdi) - 1]), up);
    if (level !== up) {
      up = level;
      ({ e1, e2, local } = frame(mesh, up));
      for (const tooth of grown) {
        const sum = [0, 0, 0];
        let area = 0;
        tooth.top = -Infinity;
        for (const v of tooth.vertices) {
          area += mesh.areas[v];
          for (let k = 0; k < 3; k++) sum[k] += local[v * 3 + k] * mesh.areas[v];
          tooth.top = Math.max(tooth.top, local[v * 3 + 2]);
        }
        if (area) tooth.center = sum.map((c) => c / area);
      }
    }
    const point = ([x, y, h]) => [0, 1, 2].map((k) => e1[k] * x + e2[k] * y + up[k] * h);
    measure().forEach(([a, b], i) => {
      teeth[row[i]] = [point(a), point(b)];
    });
  }

  const region = new Uint8Array(mesh.index.length);
  for (let c = 0; c < mesh.index.length; c++) region[c] = owner[mesh.index[c]];
  const regions = grown.map((tooth, i) => ({
    center: [0, 1, 2].map((k) => e1[k] * tooth.center[0] + e2[k] * tooth.center[1] + up[k] * tooth.center[2]),
    fdi: numbers[i],
  }));
  return { jaw, up, front: forward, region, regions, teeth };
}

/**
 * Which tooth (FDI, 0 = gum) each corner is coloured as, following the points as
 * they are now: correcting a tooth's points moves its colour with them.
 */
export function colorByTooth(positions, found, teeth) {
  const out = new Uint8Array(positions.length / 3);
  const numberOfRegion = new Uint8Array(found.regions.length + 1);
  const leftover = [];
  const taken = new Set();
  const entries = Object.entries(teeth).map(([fdi, [a, b]]) => ({
    fdi: Number(fdi),
    middle: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2],
    half: Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) / 2,
  }));
  const apart = (p, q) => {
    const d = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
    const vertical = dot(d, found.up);
    return Math.sqrt(Math.max(0, dot(d, d) - vertical * vertical));
  };
  const pairs = [];
  for (const entry of entries) {
    found.regions.forEach((region, i) => {
      const d = apart(entry.middle, region.center);
      if (d < Math.max(3.5, entry.half)) pairs.push({ d, i, entry });
    });
  }
  pairs.sort((a, b) => a.d - b.d);
  const done = new Set();
  for (const { i, entry } of pairs) {
    if (taken.has(i) || done.has(entry.fdi)) continue;
    taken.add(i);
    done.add(entry.fdi);
    numberOfRegion[i + 1] = entry.fdi;
  }
  for (const entry of entries) if (!done.has(entry.fdi)) leftover.push(entry);
  for (let c = 0; c < out.length; c++) out[c] = numberOfRegion[found.region[c]];
  // A tooth that was placed by hand where nothing was found: colour what lies between its points.
  for (const { fdi, middle, half } of leftover) {
    for (let c = 0; c < out.length; c++) {
      if (out[c]) continue;
      const p = [positions[c * 3], positions[c * 3 + 1], positions[c * 3 + 2]];
      if (apart(p, middle) <= half && Math.abs(dot([p[0] - middle[0], p[1] - middle[1], p[2] - middle[2]], found.up)) < 5) out[c] = fdi;
    }
  }
  return out;
}

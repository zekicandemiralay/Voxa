// How far a surface scan, placed on the CT, is from the teeth the optional tooth finder
// drew. Only the scan's crowns are judged: its gum has no tooth to be compared with.
//
// A distance is positive where the scan lies outside the drawn tooth (the drawn tooth is
// smaller there) and negative where it lies inside it. It includes whatever error there
// is in the placing of the scan.
import { applyMatrix, cross, dot, normalize, sub } from './vec.js';
import { weld } from './teeth.js';
import { csvNumber, csvText } from './csv.js';

export const BAND = 0.25; // mm: closer than this is shown as agreeing
export const FULL = 0.75; // mm at which the colour is at its strongest
export const REACH = 2; // further than this from every drawn tooth is not judged
const CELL = 1;
const GREY = [128, 128, 132];

// Inside the drawn tooth to outside it, as the legend shows them.
export const SCALE = [
  [-FULL, [37, 99, 235]],
  [-BAND, [56, 189, 248]],
  [-BAND / 2, [74, 222, 128]],
  [BAND / 2, [74, 222, 128]],
  [BAND, [250, 204, 21]],
  [FULL, [220, 38, 38]],
];

export function distanceColor(d) {
  if (d <= SCALE[0][0]) return SCALE[0][1];
  for (let i = 1; i < SCALE.length; i++) {
    const [to, color] = SCALE[i];
    if (d > to) continue;
    const [from, before] = SCALE[i - 1];
    const t = (d - from) / (to - from);
    return before.map((c, k) => Math.round(c + (color[k] - c) * t));
  }
  return SCALE[SCALE.length - 1][1];
}

const cellKey = (x, y, z) => (x + 4096) * 67108864 + (y + 4096) * 8192 + z + 4096;

/** The drawn teeth, ready to be asked "how far is this point from you?". */
function surfaces(teeth) {
  const triangles = [];
  const cells = new Map();
  for (const { fdi, positions } of teeth) {
    const mesh = weld(positions);
    const { vertices, index, count } = mesh;
    const at = (v) => [vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]];
    const sums = new Float64Array(count * 3);
    let volume = 0;
    for (let t = 0; t < index.length; t += 3) {
      const [a, b, c] = [at(index[t]), at(index[t + 1]), at(index[t + 2])];
      volume += dot(a, cross(b, c));
      const n = cross(sub(b, a), sub(c, a));
      for (let k = 0; k < 3; k++) for (let axis = 0; axis < 3; axis++) sums[index[t + k] * 3 + axis] += n[axis];
    }
    const out = volume < 0 ? -1 : 1; // normals must point out of the tooth
    const normal = (v) => normalize([sums[v * 3] * out, sums[v * 3 + 1] * out, sums[v * 3 + 2] * out]);
    for (let t = 0; t < index.length; t += 3) {
      const corners = [at(index[t]), at(index[t + 1]), at(index[t + 2])];
      const id = triangles.push({ fdi, corners, normals: [normal(index[t]), normal(index[t + 1]), normal(index[t + 2])] }) - 1;
      const low = [0, 1, 2].map((a) => Math.floor(Math.min(corners[0][a], corners[1][a], corners[2][a]) / CELL));
      const high = [0, 1, 2].map((a) => Math.floor(Math.max(corners[0][a], corners[1][a], corners[2][a]) / CELL));
      for (let x = low[0]; x <= high[0]; x++) {
        for (let y = low[1]; y <= high[1]; y++) {
          for (let z = low[2]; z <= high[2]; z++) {
            const key = cellKey(x, y, z);
            let bucket = cells.get(key);
            if (!bucket) cells.set(key, (bucket = []));
            bucket.push(id);
          }
        }
      }
    }
  }
  return { triangles, cells };
}

// The closest point of a triangle as weights of its corners (Ericson, Real-Time Collision Detection).
function weights(p, [a, b, c]) {
  const ab = sub(b, a);
  const ac = sub(c, a);
  const ap = sub(p, a);
  const d1 = dot(ab, ap);
  const d2 = dot(ac, ap);
  if (d1 <= 0 && d2 <= 0) return [1, 0, 0];
  const bp = sub(p, b);
  const d3 = dot(ab, bp);
  const d4 = dot(ac, bp);
  if (d3 >= 0 && d4 <= d3) return [0, 1, 0];
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [1 - v, v, 0];
  }
  const cp = sub(p, c);
  const d5 = dot(ab, cp);
  const d6 = dot(ac, cp);
  if (d6 >= 0 && d5 <= d6) return [0, 0, 1];
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [1 - w, 0, w];
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
    return [0, 1 - w, w];
  }
  const denominator = 1 / (va + vb + vc);
  const v = vb * denominator;
  const w = vc * denominator;
  return [1 - v - w, v, w];
}

/** Signed distance to the nearest drawn tooth, or null if none is within REACH. */
function nearest({ triangles, cells }, p, seen, stamp) {
  const home = p.map((v) => Math.floor(v / CELL));
  let best = REACH * REACH;
  let hit = null;
  for (let ring = 0; ring * CELL <= REACH + CELL; ring++) {
    for (let x = -ring; x <= ring; x++) {
      for (let y = -ring; y <= ring; y++) {
        const side = Math.max(Math.abs(x), Math.abs(y)) === ring;
        // Only the shell of this ring: its inside was searched before.
        for (let z = -ring; z <= ring; z += side || !ring ? 1 : 2 * ring) {
          for (const id of cells.get(cellKey(home[0] + x, home[1] + y, home[2] + z)) || []) {
            if (seen[id] === stamp) continue;
            seen[id] = stamp;
            const triangle = triangles[id];
            const w = weights(p, triangle.corners);
            const q = [0, 1, 2].map((a) => w[0] * triangle.corners[0][a] + w[1] * triangle.corners[1][a] + w[2] * triangle.corners[2][a]);
            const d = sub(p, q);
            const squared = dot(d, d);
            if (squared < best) {
              best = squared;
              hit = { triangle, w, d };
            }
          }
        }
      }
    }
    if (hit && best <= (ring * CELL) ** 2) break;
  }
  if (!hit) return null;
  const { triangle, w, d } = hit;
  const normal = [0, 1, 2].map((a) => w[0] * triangle.normals[0][a] + w[1] * triangle.normals[1][a] + w[2] * triangle.normals[2][a]);
  return { fdi: triangle.fdi, distance: Math.sqrt(best) * (dot(d, normal) < 0 ? -1 : 1) };
}

/** Which jaw a placed scan is: upper teeth bite towards the feet. */
export function placedJaw(up, matrix) {
  const z = matrix[2] * up[0] + matrix[6] * up[1] + matrix[10] * up[2];
  return z < 0 ? 'upper' : 'lower';
}

const figures = (list) => {
  const sorted = [...list].sort((a, b) => a - b);
  const sizes = list.map(Math.abs).sort((a, b) => a - b);
  return {
    points: list.length,
    middle: sorted[sorted.length >> 1], // which way, and by how much, in the middle
    typical: sizes[sizes.length >> 1], // how far, either way
    within: sizes.filter((d) => d <= BAND).length / sizes.length,
  };
};

/**
 * The comparison as a table for a spreadsheet: for each scan a row per tooth, then one for
 * all its crowns. `scans` is [{ name, teeth, all }] with the figures compareScan gives;
 * `text` holds the headings and what the table needs saying; `decimal` as in core/csv.js.
 */
export function compareCsv({ scans, text, decimal = '.' }) {
  const number = csvNumber(decimal);
  // Rounded first, so that nothing reads "-0.00".
  const row = (name, tooth, { middle, typical, within }) => [name, tooth, number(Math.round(middle * 100) / 100 || 0), number(typical), Math.round(within * 100)];
  const rows = [[text.jaw, text.tooth, text.middle, text.typical, text.within]];
  for (const { name, teeth, all } of scans) {
    for (const tooth of teeth) rows.push(row(name, tooth.fdi, tooth));
    rows.push(row(name, text.all, all));
  }
  rows.push([], [text.meaning], [text.note]);
  return csvText(rows, decimal);
}

/**
 * @param positions the scan's triangles, as in its file
 * @param region    which tooth of the scan each corner is on (0 = gum), from findToothRegions
 * @param matrix    where the scan was placed on the CT
 * @param teeth     [{ fdi, positions }] drawn by the tooth finder, in the CT's space
 * @param up        the way the scan's crowns point, from findToothRegions: with the
 *                  bite closed, each jaw must be held against its own teeth only
 * @returns {{ colors: Uint8Array,   // RGB per corner, grey where not judged
 *             jaw: 'upper' | 'lower' | null,
 *             teeth: { fdi, points, middle, typical, within }[], all: {...} | null }}
 */
export function compareScan({ positions, region, matrix, teeth, up = null }) {
  const jaw = up ? placedJaw(up, matrix) : null;
  const own = jaw ? teeth.filter((t) => (t.fdi < 30) === (jaw === 'upper')) : teeth;
  const mesh = weld(positions);
  const { count, vertices, index, start, neighbors } = mesh;
  const owner = new Uint8Array(count);
  for (let c = 0; c < index.length; c++) owner[index[c]] = region[c];
  // Two rings off the gum line, where scan and tooth part ways by nature.
  let judged = owner;
  for (let ring = 0; ring < 2; ring++) {
    const next = judged.slice();
    for (let v = 0; v < count; v++) for (let e = start[v]; e < start[v + 1]; e++) if (!judged[neighbors[e]]) next[v] = 0;
    judged = next;
  }

  const drawn = surfaces(own);
  const seen = new Int32Array(drawn.triangles.length);
  const colorOfVertex = new Uint8Array(count * 3);
  for (let v = 0; v < count; v++) colorOfVertex.set(GREY, v * 3);
  const byTooth = new Map();
  const all = [];
  for (let v = 0; v < count; v++) {
    if (!judged[v]) continue;
    const found = nearest(drawn, applyMatrix(matrix, [vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]]), seen, v + 1);
    if (!found) continue;
    colorOfVertex.set(distanceColor(found.distance), v * 3);
    let list = byTooth.get(found.fdi);
    if (!list) byTooth.set(found.fdi, (list = []));
    list.push(found.distance);
    all.push(found.distance);
  }
  const colors = new Uint8Array(positions.length);
  for (let c = 0; c < index.length; c++) colors.set(colorOfVertex.subarray(index[c] * 3, index[c] * 3 + 3), c * 3);
  return {
    colors,
    jaw,
    // A sliver of a neighbour touching the crown says nothing about that tooth.
    teeth: [...byTooth]
      .filter(([, list]) => list.length >= 40)
      .sort(([a], [b]) => a - b)
      .map(([fdi, list]) => ({ fdi, ...figures(list) })),
    all: all.length ? figures(all) : null,
  };
}

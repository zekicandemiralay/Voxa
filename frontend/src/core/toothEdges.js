// Pulling the tooth finder's surfaces onto the edges the CT itself shows.
//
// The network works at 0.5 mm voxels, most dental CTs are finer. Each tooth's surface
// is cut into smaller triangles, and every corner looks along its normal for the place
// where the density falls most steeply from inside to outside. Corners that see no
// clear edge (a root against bone as dense as itself, two crowns that touch) follow
// their neighbours, and stay where the network put them when those see none either.
// Nothing moves further than REACH from the network's surface, which therefore still
// decides what is tooth; the CT only decides exactly where its border runs.
//
// Lengths are millimetres. Points are in patient space.
import { weld } from './teeth.js';
import { INSIDE, smoothSurface } from './toothAi.js';

export const REACH = 0.6; // furthest a corner may move
const NEAR = 0.35; // of two edges, the one about this close to the network's surface wins
const STIFF = 1.5; // how strongly neighbouring corners move together
const CLEAR = 3; // times the least fall: an edge this strong counts fully, fainter ones less
const PULL = 0.02; // and how strongly an unseen one goes back to the network's surface
const ODD = 0.25; // an edge this far from where the neighbours see theirs is not trusted
const ROUNDS = 60; // of letting the neighbours agree

/** Only a scan finer than the network's own grid has more to say than the network. */
export const worthFitting = (volume) => Math.max(...volume.spacing) < 0.45;

/** Each triangle into four. Shared edges get bit-for-bit the same middle. */
function divide(positions) {
  const out = new Float32Array(positions.length * 4);
  let at = 0;
  const corner = [0, 1, 2, 3, 4, 5].map(() => [0, 0, 0]); // a, b, c, ab, bc, ca
  const FOUR = [0, 3, 5, 3, 1, 4, 5, 4, 2, 3, 4, 5];
  for (let t = 0; t < positions.length; t += 9) {
    for (let c = 0; c < 3; c++) {
      const a = positions[t + c];
      const b = positions[t + 3 + c];
      const d = positions[t + 6 + c];
      corner[0][c] = a;
      corner[1][c] = b;
      corner[2][c] = d;
      corner[3][c] = (a + b) / 2;
      corner[4][c] = (b + d) / 2;
      corner[5][c] = (d + a) / 2;
    }
    for (const which of FOUR) {
      out[at++] = corner[which][0];
      out[at++] = corner[which][1];
      out[at++] = corner[which][2];
    }
  }
  return out;
}

/** Whether the triangles are wound so that their normals point out of the closed surface. */
function outward({ vertices, index }) {
  let six = 0;
  for (let t = 0; t < index.length; t += 3) {
    const a = index[t] * 3;
    const b = index[t + 1] * 3;
    const c = index[t + 2] * 3;
    six +=
      vertices[a] * (vertices[b + 1] * vertices[c + 2] - vertices[b + 2] * vertices[c + 1]) +
      vertices[a + 1] * (vertices[b + 2] * vertices[c] - vertices[b] * vertices[c + 2]) +
      vertices[a + 2] * (vertices[b] * vertices[c + 1] - vertices[b + 1] * vertices[c]);
  }
  return six >= 0 ? 1 : -1;
}

/**
 * Moves one surface onto the CT's edges.
 *
 * @param positions closed surface as triangle corners (core/toothAi.js toothSurface)
 * @param volume    the CT, or at least the part of it around this surface
 * @param least     a fall in density smaller than this is not an edge
 * @param blocked   optional (point) => true where the network sees something else there
 *                  (the next tooth, a crown, an implant): nothing is looked for beyond it
 * @returns {{ positions, seen, moved }} seen = share of corners that saw an edge of their
 *   own; moved = how far the corners went, half of them less than this
 */
export function fitToEdges(positions, volume, { least, blocked = null }) {
  const mesh = weld(smoothSurface(divide(positions), 2));
  const { count, vertices, normals, start, neighbors, index } = mesh;
  const side = outward(mesh);
  const step = Math.min(0.1, Math.min(...volume.spacing) / 2);
  // Falls are measured between the two points this far to either side.
  const half = Math.max(1, Math.round(Math.max(0.2, Math.min(...volume.spacing)) / step));
  const reach = Math.round(REACH / step);
  const values = new Float64Array(2 * (reach + half) + 1);
  const falls = new Float64Array(2 * reach + 1);

  const found = new Float32Array(count);
  const weight = new Float32Array(count); // 0 = saw nothing; faint edges (often noise) count less
  const limit = new Float32Array(count).fill(REACH);

  for (let v = 0; v < count; v++) {
    const p = [vertices[v * 3], vertices[v * 3 + 1], vertices[v * 3 + 2]];
    const n = [normals[v * 3] * side, normals[v * 3 + 1] * side, normals[v * 3 + 2] * side];
    const point = (s) => [p[0] + n[0] * s, p[1] + n[1] * s, p[2] + n[2] * s];
    if (blocked) {
      for (let s = 0.2; s <= REACH + 1e-9; s += 0.2) {
        if (!blocked(point(s))) continue;
        limit[v] = s / 2; // half the way each, so that two teeth do not grow into each other
        break;
      }
    }
    let whole = true;
    for (let k = 0; k < values.length; k++) {
      const [i, j, l] = volume.worldToVoxel(point((k - reach - half) * step));
      const value = volume.sample(i, j, l);
      if (value === null) {
        whole = false;
        break;
      }
      values[k] = value;
    }
    if (!whole) continue; // at the border of the scan
    for (let k = 0; k < falls.length; k++) falls[k] = values[k] - values[k + 2 * half];
    let best = 0;
    let score = 0;
    for (let k = 1; k < falls.length - 1; k++) {
      const s = (k - reach) * step;
      if (falls[k] < least || falls[k] < falls[k - 1] || falls[k] < falls[k + 1] || s > limit[v]) continue;
      const worth = falls[k] * Math.exp(-0.5 * (s / NEAR) ** 2);
      if (worth > score) {
        score = worth;
        best = k;
      }
    }
    if (!best) continue;
    // Between the steps: the top of the parabola through the three falls around the peak.
    const bend = falls[best - 1] - 2 * falls[best] + falls[best + 1];
    const between = bend < 0 ? (falls[best - 1] - falls[best + 1]) / (2 * bend) : 0;
    found[v] = (best - reach + between) * step;
    weight[v] = Math.min(1, Math.max(0.05, (falls[best] - least) / ((CLEAR - 1) * least)));
  }

  // An edge far from where the neighbours see theirs belongs to something else.
  const trusted = weight.slice();
  const near = [];
  for (let v = 0; v < count; v++) {
    if (!weight[v]) continue;
    near.length = 0;
    for (let e = start[v]; e < start[v + 1]; e++) {
      const u = neighbors[e];
      if (weight[u]) near.push(found[u]);
      for (let f = start[u]; f < start[u + 1]; f++) if (neighbors[f] !== v && weight[neighbors[f]]) near.push(found[neighbors[f]]);
    }
    if (near.length < 4) trusted[v] = 0;
    else if (Math.abs(found[v] - near.sort((a, b) => a - b)[near.length >> 1]) > ODD) trusted[v] = 0;
  }

  const move = new Float32Array(count);
  for (let v = 0; v < count; v++) if (trusted[v]) move[v] = found[v];
  for (let round = 0; round < ROUNDS; round++) {
    for (let v = 0; v < count; v++) {
      let sum = 0;
      for (let e = start[v]; e < start[v + 1]; e++) sum += move[neighbors[e]];
      // (each neighbour appears twice in the list, once from either triangle at the edge)
      const next = (trusted[v] * found[v] + (STIFF * sum) / 2) / (trusted[v] + (STIFF * (start[v + 1] - start[v])) / 2 + PULL);
      move[v] = Math.max(-REACH, Math.min(limit[v], next));
    }
  }

  for (let v = 0; v < count; v++) for (let c = 0; c < 3; c++) vertices[v * 3 + c] += normals[v * 3 + c] * side * move[v];
  const out = new Float32Array(index.length * 3);
  for (let c = 0; c < index.length; c++) out.set(vertices.subarray(index[c] * 3, index[c] * 3 + 3), c * 3);
  const far = Array.from(move, Math.abs).sort((a, b) => a - b);
  return {
    positions: out,
    seen: trusted.reduce((n, w) => n + (w > 0 ? 1 : 0), 0) / Math.max(1, count),
    moved: far[far.length >> 1] || 0,
  };
}

/**
 * For each part a test of whether a point lies in some other part, going by the
 * network's own grids. grid = { start, step } of core/toothAi.js regionImage; geometry
 * = the whole CT, for where its voxels are.
 */
export function otherParts(parts, grid, geometry) {
  const key = (r, a, s) => (s + 8) * 1_000_000 + (a + 8) * 1000 + (r + 8);
  const owner = new Map();
  parts.forEach(({ low, size, field }, n) => {
    for (let z = 0, p = 0; z < size[2]; z++) {
      for (let y = 0; y < size[1]; y++) {
        for (let x = 0; x < size[0]; x++, p++) if (field[p] >= INSIDE) owner.set(key(low[0] + x, low[1] + y, low[2] + z), n);
      }
    }
  });
  return (own) => (point) => {
    const voxel = geometry.worldToVoxel(point);
    const [r, a, s] = [0, 1, 2].map((c) => Math.round((voxel[c] - grid.start[c]) / grid.step[c]));
    const there = owner.get(key(r, a, s));
    return there !== undefined && there !== own;
  };
}

/** The voxels [from, to) of the CT that fitting the parts needs. */
export function fitBox(volume, grid, dims, parts) {
  // The network's voxels that matter: all it was given, or the boxes of what it found.
  const boxes = dims ? [{ low: [0, 0, 0], size: [dims[2], dims[1], dims[0]] }] : parts;
  const from = [Infinity, Infinity, Infinity];
  const to = [-Infinity, -Infinity, -Infinity];
  for (const { low, size } of boxes) {
    for (let a = 0; a < 3; a++) {
      const ends = [grid.start[a] + low[a] * grid.step[a], grid.start[a] + (low[a] + size[a] - 1) * grid.step[a]];
      const spare = Math.ceil((REACH + 1) / volume.spacing[a]);
      from[a] = Math.min(from[a], Math.max(0, Math.floor(Math.min(...ends)) - spare));
      to[a] = Math.max(to[a], Math.min(volume.dims[a], Math.ceil(Math.max(...ends)) + spare + 1));
    }
  }
  return { from, to };
}

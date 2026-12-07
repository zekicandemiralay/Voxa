// Cutting a mesh with a slice plane, and pulling a surface out of a volume.
import { edgeTable, triTable } from 'three/examples/jsm/objects/MarchingCubes.js';

/**
 * Where the triangles cross the plane { x : n·x = d }.
 * Returns segment ends as [x0,y0,z0, x1,y1,z1, ...].
 */
export function intersectPlane(positions, normal, d) {
  const out = [];
  const [nx, ny, nz] = normal;
  const cut = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < positions.length; i += 9) {
    const s0 = positions[i] * nx + positions[i + 1] * ny + positions[i + 2] * nz - d;
    const s1 = positions[i + 3] * nx + positions[i + 4] * ny + positions[i + 5] * nz - d;
    const s2 = positions[i + 6] * nx + positions[i + 7] * ny + positions[i + 8] * nz - d;
    const a0 = s0 >= 0;
    const a1 = s1 >= 0;
    const a2 = s2 >= 0;
    if (a0 === a1 && a1 === a2) continue;
    let found = 0;
    const edge = (from, to, sf, st) => {
      const t = sf / (sf - st);
      for (let c = 0; c < 3; c++) cut[found * 3 + c] = positions[i + from * 3 + c] + (positions[i + to * 3 + c] - positions[i + from * 3 + c]) * t;
      found++;
    };
    if (a0 !== a1) edge(0, 1, s0, s1);
    if (a1 !== a2) edge(1, 2, s1, s2);
    if (a2 !== a0 && found < 2) edge(2, 0, s2, s0);
    if (found === 2) out.push(cut[0], cut[1], cut[2], cut[3], cut[4], cut[5]);
  }
  return out;
}

export function transformPositions(positions, m) {
  const out = new Float32Array(positions.length);
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    out[i] = m[0] * x + m[4] * y + m[8] * z + m[12];
    out[i + 1] = m[1] * x + m[5] * y + m[9] * z + m[13];
    out[i + 2] = m[2] * x + m[6] * y + m[10] * z + m[14];
  }
  return out;
}

/**
 * Per-corner normals for an unindexed triangle list. Corners that share a
 * position are smoothed together, except across edges sharper than `crease`
 * degrees, which stay crisp.
 */
export function smoothNormals(positions, crease = 40) {
  const corners = positions.length / 3;
  const bits = new Uint32Array(positions.buffer, positions.byteOffset, positions.length);
  let size = 16;
  while (size < corners * 2) size *= 2;
  const table = new Int32Array(size).fill(-1);
  const owner = new Int32Array(corners); // first corner at the same position
  for (let c = 0; c < corners; c++) {
    const a = bits[c * 3];
    const b = bits[c * 3 + 1];
    const d = bits[c * 3 + 2];
    let slot = ((Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(d, 83492791)) >>> 0) % size;
    for (;;) {
      const other = table[slot];
      if (other < 0) {
        table[slot] = c;
        owner[c] = c;
        break;
      }
      if (bits[other * 3] === a && bits[other * 3 + 1] === b && bits[other * 3 + 2] === d) {
        owner[c] = other;
        break;
      }
      slot = (slot + 1) % size;
    }
  }

  const faces = new Float32Array(corners); // 3 per triangle: unit normal
  const sums = new Float32Array(positions.length);
  for (let t = 0; t < corners / 3; t++) {
    const p = t * 9;
    const ux = positions[p + 3] - positions[p];
    const uy = positions[p + 4] - positions[p + 1];
    const uz = positions[p + 5] - positions[p + 2];
    const vx = positions[p + 6] - positions[p];
    const vy = positions[p + 7] - positions[p + 1];
    const vz = positions[p + 8] - positions[p + 2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const area = Math.hypot(nx, ny, nz) || 1;
    nx /= area;
    ny /= area;
    nz /= area;
    faces[t * 3] = nx;
    faces[t * 3 + 1] = ny;
    faces[t * 3 + 2] = nz;
    // Each face counts by its angle at the corner, so the way a flat side happens
    // to be cut into triangles does not tilt the result.
    for (let k = 0; k < 3; k++) {
      const a = p + k * 3;
      const b = p + ((k + 1) % 3) * 3;
      const c = p + ((k + 2) % 3) * 3;
      const ex = positions[b] - positions[a];
      const ey = positions[b + 1] - positions[a + 1];
      const ez = positions[b + 2] - positions[a + 2];
      const fx = positions[c] - positions[a];
      const fy = positions[c + 1] - positions[a + 1];
      const fz = positions[c + 2] - positions[a + 2];
      const lengths = Math.sqrt((ex * ex + ey * ey + ez * ez) * (fx * fx + fy * fy + fz * fz));
      const angle = lengths > 0 ? Math.acos(Math.max(-1, Math.min(1, (ex * fx + ey * fy + ez * fz) / lengths))) : 0;
      const o = owner[t * 3 + k] * 3;
      sums[o] += nx * angle;
      sums[o + 1] += ny * angle;
      sums[o + 2] += nz * angle;
    }
  }

  const limit = Math.cos((crease * Math.PI) / 180);
  const normals = new Float32Array(positions.length);
  for (let c = 0; c < corners; c++) {
    const t = ((c / 3) | 0) * 3;
    const o = owner[c] * 3;
    const sumLength = Math.hypot(sums[o], sums[o + 1], sums[o + 2]) || 1;
    const cos = (faces[t] * sums[o] + faces[t + 1] * sums[o + 1] + faces[t + 2] * sums[o + 2]) / sumLength;
    const smooth = cos >= limit;
    const source = smooth ? sums : faces;
    const at = smooth ? o : t;
    const length = smooth ? sumLength : 1;
    normals[c * 3] = source[at] / length;
    normals[c * 3 + 1] = source[at + 1] / length;
    normals[c * 3 + 2] = source[at + 2] / length;
  }
  return normals;
}

// Corner order used by the marching cubes tables.
const CORNERS = [
  [0, 0, 0],
  [1, 0, 0],
  [1, 1, 0],
  [0, 1, 0],
  [0, 0, 1],
  [1, 0, 1],
  [1, 1, 1],
  [0, 1, 1],
];
const EDGES = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 0],
  [4, 5],
  [5, 6],
  [6, 7],
  [7, 4],
  [0, 4],
  [1, 5],
  [2, 6],
  [3, 7],
];

/**
 * Marching cubes: the surface where the volume crosses `iso`, in world mm.
 * The surface is closed at the volume's border so it can be printed.
 */
export function isosurface(volume, iso, { maxTriangles = 4_000_000, onProgress } = {}) {
  const [nx, ny, nz] = volume.dims;
  const data = volume.data;
  const outside = Math.min(iso - 1, 0) - 1e6;
  const value = (i, j, k) => (i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? outside : data[i + nx * (j + ny * k)]);

  let buffer = new Float32Array(9 * 65536);
  let used = 0;
  const push = (p) => {
    if (used + 3 > buffer.length) {
      const bigger = new Float32Array(buffer.length * 2);
      bigger.set(buffer);
      buffer = bigger;
    }
    const w = volume.voxelToWorld(p);
    buffer[used++] = w[0];
    buffer[used++] = w[1];
    buffer[used++] = w[2];
  };

  // Mirrored axes would turn the triangles inside out.
  const [a, b, c] = volume.axes;
  const handed = a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0]);

  const v = new Float64Array(8);
  const points = Array.from({ length: 12 }, () => [0, 0, 0]);
  for (let k = -1; k < nz; k++) {
    const inner = k >= 0 && k < nz - 1;
    for (let j = -1; j < ny; j++) {
      const innerRow = inner && j >= 0 && j < ny - 1;
      for (let i = -1; i < nx; i++) {
        let index = 0;
        if (innerRow && i >= 0 && i < nx - 1) {
          const at = i + nx * (j + ny * k);
          v[0] = data[at];
          v[1] = data[at + 1];
          v[2] = data[at + nx + 1];
          v[3] = data[at + nx];
          const up = at + nx * ny;
          v[4] = data[up];
          v[5] = data[up + 1];
          v[6] = data[up + nx + 1];
          v[7] = data[up + nx];
        } else {
          for (let n = 0; n < 8; n++) v[n] = value(i + CORNERS[n][0], j + CORNERS[n][1], k + CORNERS[n][2]);
        }
        for (let n = 0; n < 8; n++) if (v[n] < iso) index |= 1 << n;
        const mask = edgeTable[index];
        if (!mask) continue;
        for (let e = 0; e < 12; e++) {
          if (!(mask & (1 << e))) continue;
          const [p, q] = EDGES[e];
          // Against the artificial outside value, put the surface half a voxel out.
          let t = (iso - v[p]) / (v[q] - v[p]);
          if (v[p] === outside || v[q] === outside) t = 0.5;
          points[e][0] = i + CORNERS[p][0] + (CORNERS[q][0] - CORNERS[p][0]) * t;
          points[e][1] = j + CORNERS[p][1] + (CORNERS[q][1] - CORNERS[p][1]) * t;
          points[e][2] = k + CORNERS[p][2] + (CORNERS[q][2] - CORNERS[p][2]) * t;
        }
        for (let t = index * 16; triTable[t] !== -1; t += 3) {
          const order = handed > 0 ? [0, 1, 2] : [0, 2, 1];
          for (const o of order) push(points[triTable[t + o]]);
        }
        if (used / 9 > maxTriangles) throw new Error('too-many-triangles');
      }
    }
    onProgress?.(k + 2, nz + 1);
  }
  return buffer.slice(0, used);
}

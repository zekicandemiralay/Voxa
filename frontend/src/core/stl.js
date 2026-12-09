// STL: binary and ASCII. A mesh is { positions: Float32Array (9 per triangle) }.

const BINARY_HEADER = 84;

function isBinary(bytes) {
  if (bytes.length >= BINARY_HEADER) {
    const count = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
    if (BINARY_HEADER + count * 50 === bytes.length) return true;
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).trimStart();
  return !(head.startsWith('solid') && /facet|endsolid/.test(head));
}

function parseBinary(bytes) {
  if (bytes.length < BINARY_HEADER) throw new Error('STL file is too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = Math.min(view.getUint32(80, true), Math.floor((bytes.length - BINARY_HEADER) / 50));
  if (!count) throw new Error('STL file has no triangles');
  const positions = new Float32Array(count * 9);
  for (let t = 0; t < count; t++) {
    let at = BINARY_HEADER + t * 50 + 12; // the stored normal is recomputed from the corners
    for (let c = 0; c < 9; c++, at += 4) positions[t * 9 + c] = view.getFloat32(at, true);
  }
  return positions;
}

function parseAscii(bytes) {
  const source = new TextDecoder('latin1').decode(bytes);
  const vertex = /vertex\s+(\S+)\s+(\S+)\s+(\S+)/g;
  const values = [];
  let m;
  while ((m = vertex.exec(source))) values.push(+m[1], +m[2], +m[3]);
  const triangles = Math.floor(values.length / 9);
  if (!triangles || values.some((v) => !Number.isFinite(v))) throw new Error('STL file could not be read');
  return Float32Array.from(values.slice(0, triangles * 9));
}

export function parseStl(bytes) {
  return { positions: isBinary(bytes) ? parseBinary(bytes) : parseAscii(bytes) };
}

export function triangleCount(bytes) {
  if (isBinary(bytes)) return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(80, true);
  return parseAscii(bytes).length / 9;
}

export function bounds(positions) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let a = 0; a < 3; a++) {
      const v = positions[i + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  return { min, max, size: max.map((v, a) => v - min[a]), center: max.map((v, a) => (v + min[a]) / 2) };
}

/** Surface area (mm²) and, for a closed mesh, volume (mm³). */
export function measureMesh(positions) {
  let area = 0;
  let volume = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.subarray(i, i + 9);
    const ux = bx - ax;
    const uy = by - ay;
    const uz = bz - az;
    const vx = cx - ax;
    const vy = cy - ay;
    const vz = cz - az;
    area += Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx) / 2;
    volume += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return { area, volume: Math.abs(volume) };
}

/**
 * Binary STL, optionally with a 4x4 column-major transform applied to every corner.
 * `marks` (one number per triangle) goes into the two spare bytes each triangle has,
 * which other programs pass over; `title` (plain ASCII, at most 80) into the header.
 */
export function writeStl(positions, matrix, { marks, title = 'Voxa STL export' } = {}) {
  const triangles = Math.floor(positions.length / 9);
  const bytes = new Uint8Array(BINARY_HEADER + triangles * 50);
  bytes.set(new TextEncoder().encode(title.slice(0, 80)));
  const view = new DataView(bytes.buffer);
  view.setUint32(80, triangles, true);
  const corner = new Float64Array(9);
  for (let t = 0; t < triangles; t++) {
    for (let v = 0; v < 3; v++) {
      const x = positions[t * 9 + v * 3];
      const y = positions[t * 9 + v * 3 + 1];
      const z = positions[t * 9 + v * 3 + 2];
      if (matrix) {
        corner[v * 3] = matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12];
        corner[v * 3 + 1] = matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13];
        corner[v * 3 + 2] = matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14];
      } else {
        corner[v * 3] = x;
        corner[v * 3 + 1] = y;
        corner[v * 3 + 2] = z;
      }
    }
    const ux = corner[3] - corner[0];
    const uy = corner[4] - corner[1];
    const uz = corner[5] - corner[2];
    const vx = corner[6] - corner[0];
    const vy = corner[7] - corner[1];
    const vz = corner[8] - corner[2];
    let nx = uy * vz - uz * vy;
    let ny = uz * vx - ux * vz;
    let nz = ux * vy - uy * vx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    let at = BINARY_HEADER + t * 50;
    for (const n of [nx, ny, nz, ...corner]) {
      view.setFloat32(at, n, true);
      at += 4;
    }
    if (marks) view.setUint16(at, marks[t], true);
  }
  return bytes;
}

// The optional tooth finder for CT: what is handed to the trained network and what
// becomes of its answer. The network itself runs in the desktop app
// (desktop/src-tauri/teeth-ai); everything here is ordinary arithmetic.
//
// Lengths are millimetres. Volume axes run towards +x (patient left), +y (back) and
// +z (head); the network was trained with its axes running right, front and head.
import { PART, LABEL } from './jaws.js';
import { isosurface } from './mesh.js';
import { weld } from './teeth.js';

export const VOXEL = 0.5; // the network's voxel size
export const MOST = 24_000_000; // voxels of that size the app takes at once
// The network numbers teeth 1..32 in this order, and restorations after them.
export const FDI = [1, 2, 3, 4].flatMap((q) => Array.from({ length: 8 }, (_, n) => q * 10 + n + 1));
export const RESTORATIONS = ['bridge', 'crown', 'implant'];
const THINGS = FDI.length + RESTORATIONS.length;
const MARGIN = [12, 12, 25]; // around the marked crowns: roots and neighbours
const SMALLEST = 25; // mm³: less than this is not a tooth
export const INSIDE = 128; // a voxel whose share reaches this is that tooth

const fail = (code) => Object.assign(new Error(code), { code });

/** Voxel numbers [from, to) around a box given in millimetres from the scan's first corner. */
function boxAround(volume, low, high) {
  const from = [];
  const to = [];
  for (let a = 0; a < 3; a++) {
    from[a] = Math.max(0, Math.floor((low[a] - MARGIN[a]) / volume.spacing[a]));
    to[a] = Math.min(volume.dims[a], Math.ceil((high[a] + MARGIN[a]) / volume.spacing[a]));
  }
  return { from, to };
}

function extent(dims, spacing, member) {
  const [nx, ny, nz] = dims;
  const low = [Infinity, Infinity, Infinity];
  const high = [-Infinity, -Infinity, -Infinity];
  for (let k = 0, p = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, p++) {
        if (!member(p)) continue;
        if (i < low[0]) low[0] = i;
        if (i > high[0]) high[0] = i;
        if (j < low[1]) low[1] = j;
        if (j > high[1]) high[1] = j;
        if (k < low[2]) low[2] = k;
        if (k > high[2]) high[2] = k;
      }
    }
  }
  if (low[0] === Infinity) return null;
  return [low.map((v, a) => v * spacing[a]), high.map((v, a) => (v + 1) * spacing[a])];
}

/**
 * The part of the scan with the teeth. From the jaw separation when it worked;
 * otherwise (one jaw only, or an unusual mouth) from where the densest material is.
 */
export function toothRegion(volume, { separation, enamel }) {
  if (separation) {
    const { labels, dims, spacing } = separation;
    const found = extent(dims, spacing, (p) => {
      const part = labels[p] & PART;
      return part === LABEL.upperTooth || part === LABEL.lowerTooth;
    });
    if (found) return boxAround(volume, ...found);
  }
  const factor = Math.max(1, Math.round(1 / Math.min(...volume.spacing)));
  const small = volume.downsample(factor);
  const dense = new Uint8Array(small.data.length);
  for (let p = 0; p < dense.length; p++) dense[p] = small.data[p] >= enamel ? 1 : 0;
  // Single bright voxels (noise, streaks) do not count.
  const [nx, ny] = small.dims;
  const around = [-1, 1, -nx, nx, -nx * ny, nx * ny];
  const found = extent(small.dims, small.spacing, (p) => dense[p] === 1 && around.reduce((n, d) => n + (dense[p + d] || 0), 0) >= 3);
  if (!found) throw fail('no-teeth');
  return boxAround(volume, ...found);
}

// Rounds halves to the even neighbour, as the network's own tools do.
const roundEven = (v) => {
  const r = Math.round(v);
  return Math.abs(v % 1) === 0.5 && r % 2 !== 0 ? r - 1 : r;
};

/**
 * The region at the network's voxel size, by straight-line interpolation, values cut
 * to whole numbers: the same steps as the authors' tool.
 * @returns {{ image: Float32Array, dims: [depth, height, width], start, step }}
 *   image[(s * height + a) * width + r]; the voxel of the scan under network voxel
 *   (r, a, s) is start + [r, a, s] * step.
 */
export function regionImage(volume, { from, to }) {
  const size = to.map((v, a) => v - from[a]);
  const out = size.map((n, a) => Math.max(2, roundEven((n * volume.spacing[a]) / VOXEL)));
  if (out[0] * out[1] * out[2] > MOST) throw fail('too-large');
  const flipped = [true, true, false]; // right = against +x, front = against +y
  const step = size.map((n, a) => ((n - 1) / (out[a] - 1)) * (flipped[a] ? -1 : 1));
  const start = size.map((n, a) => from[a] + (flipped[a] ? n - 1 : 0));
  // For every output index along every axis: the two voxels either side and the weight.
  const tables = size.map((n, a) => {
    const low = new Int32Array(out[a]);
    const high = new Int32Array(out[a]);
    const part = new Float64Array(out[a]);
    for (let o = 0; o < out[a]; o++) {
      const x = Math.min(n - 1, Math.max(0, start[a] - from[a] + o * step[a]));
      low[o] = Math.floor(x);
      high[o] = Math.min(n - 1, low[o] + 1);
      part[o] = x - low[o];
      low[o] += from[a];
      high[o] += from[a];
    }
    return { low, high, part };
  });
  const [tx, ty, tz] = tables;
  const [nx, ny] = volume.dims;
  const [W, H, D] = out;
  const data = volume.data;
  const image = new Float32Array(W * H * D);
  for (let s = 0, p = 0; s < D; s++) {
    const kz = tz.part[s];
    const z0 = tz.low[s] * nx * ny;
    const z1 = tz.high[s] * nx * ny;
    for (let a = 0; a < H; a++) {
      const ky = ty.part[a];
      const y0 = ty.low[a] * nx;
      const y1 = ty.high[a] * nx;
      for (let r = 0; r < W; r++, p++) {
        const kx = tx.part[r];
        const i0 = tx.low[r];
        const i1 = tx.high[r];
        const near = (data[z0 + y0 + i0] * (1 - kx) + data[z0 + y0 + i1] * kx) * (1 - ky) + (data[z0 + y1 + i0] * (1 - kx) + data[z0 + y1 + i1] * kx) * ky;
        const far = (data[z1 + y0 + i0] * (1 - kx) + data[z1 + y0 + i1] * kx) * (1 - ky) + (data[z1 + y1 + i0] * (1 - kx) + data[z1 + y1 + i1] * kx) * ky;
        const value = near * (1 - kz) + far * kz;
        // (the small nudge keeps 99.99999999 from being cut to 99)
        image[p] = Math.trunc(value + Math.sign(value) * 1e-9);
      }
    }
  }
  return { image, dims: [D, H, W], start, step };
}

/** Voxels joined by their faces, as lists, largest first. */
function pieces(field, [nx, ny, nz]) {
  const slab = nx * ny;
  const seen = new Uint8Array(field.length);
  const out = [];
  for (let first = 0; first < field.length; first++) {
    if (seen[first] || field[first] < INSIDE) continue;
    const piece = [first];
    seen[first] = 1;
    const take = (q) => {
      if (!seen[q] && field[q] >= INSIDE) {
        seen[q] = 1;
        piece.push(q);
      }
    };
    for (let n = 0; n < piece.length; n++) {
      const p = piece[n];
      const i = p % nx;
      const j = ((p / nx) | 0) % ny;
      const k = (p / slab) | 0;
      if (i > 0) take(p - 1);
      if (i + 1 < nx) take(p + 1);
      if (j > 0) take(p - nx);
      if (j + 1 < ny) take(p + nx);
      if (k > 0) take(p - slab);
      if (k + 1 < nz) take(p + slab);
    }
    out.push(piece);
  }
  return out.sort((a, b) => b.length - a.length);
}

/** Fills what is enclosed by the tooth (a pulp canal the network left unnamed). */
function fillHoles(field, [nx, ny, nz]) {
  const slab = nx * ny;
  const outside = new Uint8Array(field.length);
  const queue = [];
  const take = (q) => {
    if (!outside[q] && field[q] < INSIDE) {
      outside[q] = 1;
      queue.push(q);
    }
  };
  for (let k = 0, p = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, p++) if (!i || !j || !k || i === nx - 1 || j === ny - 1 || k === nz - 1) take(p);
    }
  }
  for (let n = 0; n < queue.length; n++) {
    const p = queue[n];
    const i = p % nx;
    const j = ((p / nx) | 0) % ny;
    const k = (p / slab) | 0;
    if (i > 0) take(p - 1);
    if (i + 1 < nx) take(p + 1);
    if (j > 0) take(p - nx);
    if (j + 1 < ny) take(p + nx);
    if (k > 0) take(p - slab);
    if (k + 1 < nz) take(p + slab);
  }
  for (let p = 0; p < field.length; p++) if (field[p] < INSIDE && !outside[p]) field[p] = 255;
}

/**
 * The network's four bytes per voxel (the two likeliest things there and their shares)
 * into one small grid per tooth, plus one per kind of restoration. A tooth is one piece:
 * strays are dropped. Enclosed holes are filled.
 * @returns [{ kind: 'tooth'|'bridge'|'crown'|'implant', fdi (teeth only, else 0),
 *   low: [r, a, s], size, field: Uint8Array, mm3 }], teeth first in FDI order
 */
export function decodeTeeth(answer, dims) {
  const [D, H, W] = dims;
  if (answer.length !== D * H * W * 4) throw fail('failed');
  const boxes = new Array(THINGS).fill(null);
  for (let s = 0, p = 0; s < D; s++) {
    for (let a = 0; a < H; a++) {
      for (let r = 0; r < W; r++, p += 4) {
        for (let slot = 0; slot < 4; slot += 2) {
          const thing = answer[p + slot];
          if (!thing || thing > THINGS || answer[p + slot + 1] < INSIDE) continue;
          const box = (boxes[thing - 1] ||= { low: [r, a, s], high: [r, a, s] });
          if (r < box.low[0]) box.low[0] = r;
          if (r > box.high[0]) box.high[0] = r;
          if (a < box.low[1]) box.low[1] = a;
          if (a > box.high[1]) box.high[1] = a;
          if (s > box.high[2]) box.high[2] = s;
        }
      }
    }
  }
  const teeth = [];
  boxes.forEach((box, n) => {
    if (!box) return;
    const low = box.low.map((v) => v - 2);
    const size = box.high.map((v, a) => v - low[a] + 3);
    const [mx, my, mz] = size;
    const field = new Uint8Array(mx * my * mz);
    for (let z = 0; z < mz; z++) {
      const s = low[2] + z;
      if (s < 0 || s >= D) continue;
      for (let y = 0; y < my; y++) {
        const a = low[1] + y;
        if (a < 0 || a >= H) continue;
        for (let x = 0; x < mx; x++) {
          const r = low[0] + x;
          if (r < 0 || r >= W) continue;
          const p = ((s * H + a) * W + r) * 4;
          if (answer[p] === n + 1) field[x + mx * (y + my * z)] = answer[p + 1];
          else if (answer[p + 2] === n + 1) field[x + mx * (y + my * z)] = answer[p + 3];
        }
      }
    }
    const kind = n < FDI.length ? 'tooth' : RESTORATIONS[n - FDI.length];
    const found = pieces(field, size).filter((piece) => piece.length * VOXEL ** 3 >= SMALLEST);
    // There is one of each tooth, but there can be several implants.
    const kept = kind === 'tooth' ? found.slice(0, 1) : found;
    if (!kept.length) return;
    const inside = new Uint8Array(field.length);
    for (const piece of kept) for (const p of piece) inside[p] = 1;
    for (let p = 0; p < field.length; p++) if (!inside[p] && field[p] >= INSIDE) field[p] = 0;
    const part = shrink({ kind, fdi: FDI[n] || 0, low, size, field }, kept.flat());
    fillHoles(part.field, part.size);
    let count = 0;
    for (let p = 0; p < part.field.length; p++) if (part.field[p] >= INSIDE) count++;
    teeth.push({ ...part, mm3: count * VOXEL ** 3 });
  });
  return teeth;
}

/** Cuts a tooth's grid down to the piece that is kept, with two voxels to spare. */
function shrink(tooth, piece) {
  const [mx, my] = tooth.size;
  const from = [Infinity, Infinity, Infinity];
  const to = [-Infinity, -Infinity, -Infinity];
  for (const p of piece) {
    [p % mx, ((p / mx) | 0) % my, (p / (mx * my)) | 0].forEach((v, a) => {
      if (v < from[a]) from[a] = v;
      if (v > to[a]) to[a] = v;
    });
  }
  const low = from.map((v, a) => tooth.low[a] + v - 2);
  const size = from.map((v, a) => to[a] - v + 5);
  // The old grid already has two voxels around everything in it, so this stays inside it.
  const [x0, y0, z0] = from.map((v) => v - 2);
  const field = new Uint8Array(size[0] * size[1] * size[2]);
  for (let z = 0; z < size[2]; z++) {
    for (let y = 0; y < size[1]; y++) {
      const old = x0 + mx * (y0 + y + my * (z0 + z));
      field.set(tooth.field.subarray(old, old + size[0]), size[0] * (y + size[1] * z));
    }
  }
  return { kind: tooth.kind, fdi: tooth.fdi, low, size, field };
}

/** The surface of one tooth, as triangle corners in patient space. */
export function toothSurface(tooth, region, volume) {
  const { start, step } = region;
  const axes = volume.axes.map((axis, a) => axis.map((c) => c * Math.sign(step[a])));
  // Neighbouring cells work out a shared corner with a difference in the last digit,
  // which would leave the two unjoined: round it away before placing it.
  const snap = (v) => Math.round(v * 4096) / 4096;
  const voxelToWorld = (p) => volume.voxelToWorld([0, 1, 2].map((a) => start[a] + (tooth.low[a] + snap(p[a])) * step[a]));
  return isosurface({ dims: tooth.size, data: tooth.field, axes, voxelToWorld }, INSIDE - 0.5);
}

/**
 * Takes the steps of the voxel grid out of a surface without shrinking it (Taubin's
 * two-way smoothing). On a wall that is nearly upright the steps lie millimetres apart,
 * like contour lines, and it takes this many passes to level them.
 */
export function smoothSurface(positions, passes = 30) {
  const mesh = weld(positions);
  const { count, vertices, start, neighbors, index } = mesh;
  const next = new Float32Array(vertices.length);
  for (let pass = 0; pass < passes * 2; pass++) {
    const amount = pass % 2 ? -0.52 : 0.5;
    for (let v = 0; v < count; v++) {
      const n = start[v + 1] - start[v];
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        for (let e = start[v]; e < start[v + 1]; e++) sum += vertices[neighbors[e] * 3 + c];
        next[v * 3 + c] = n ? vertices[v * 3 + c] + amount * (sum / n - vertices[v * 3 + c]) : vertices[v * 3 + c];
      }
    }
    vertices.set(next);
  }
  const out = new Float32Array(positions.length);
  for (let c = 0; c < index.length; c++) out.set(vertices.subarray(index[c] * 3, index[c] * 3 + 3), c * 3);
  return out;
}

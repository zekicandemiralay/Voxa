// Separating the upper and lower jaw in a CT, and marking the teeth.
//
// 1. Find the dental arch and unroll the scan along it.
// 2. Find the bite: a line through the unrolled image that avoids the teeth.
// 3. What lies well above it near the arch is upper, well below it is lower.
// 4. Both grow through the densest material first, so the lower jaw takes its own
//    rising branches and the border falls on the weak places: the contacts
//    between the teeth and the jaw joints.
//
// This is geometry and density, not recognition: it can be wrong, most likely
// with metal in the mouth or where the jaws are pressed tightly together.
//
// Lengths are millimetres. Volume axes run towards +x, +y, +z (superior).
import { panoramic, suggestArch, teethLevel } from './pano.js';

export const LABEL = { other: 0, upper: 1, lower: 2, upperTooth: 3, lowerTooth: 4 };
// Added to a label for a speck that is not attached to its jaw: it is shown and
// hidden with the jaw, and left out when the jaw is saved. `label & PART` is the part.
export const LOOSE = 8;
export const PART = 7;

const WORKING = 0.4; // voxel size the work is done at
const NEAR = 7; // how far from the arch still counts as the tooth row
const WIDE = 10; // and for colouring: molars are broad, and the fitted curve is only a guide
const CROWN = 8; // how far a tooth is coloured from its biting surface
const ENAMEL = 1.2; // how much enamel a column needs to count as a crown
const SIDEWAYS = 1.2; // how far that colour fills in what the columns missed
const SHELL = 2.4; // how far around a jaw faint material and specks still go with it
const SPECK = 5; // mm³: an unattached piece no bigger than this is a speck
const SMALLEST = 60; // mm³: less than this marked together is not a crown
// Furthest along the arch from the front, either way: a tooth row is only so long.
const REACH = { seeds: 43, contacts: 50, teeth: 60 };
const LEVELS = 128;
const QUEUED = 255;

const fail = (code) => Object.assign(new Error(code), { code });

/** How far a scan is shrunk before the work: to voxels of about 0.4 mm. */
export const workingFactor = (volume) => Math.max(1, Math.round(WORKING / Math.min(...volume.spacing)));

/** The row of the unrolled image where the two rows of teeth meet. */
function biteRow(volume, arch, enamel, sz) {
  const image = panoramic(volume, arch, { thickness: 10, mode: 'max', fill: -32768 });
  const { data, width, height } = image;
  const from = Math.floor(width * 0.12);
  const to = Math.ceil(width * 0.88);
  const share = new Float64Array(height);
  for (let v = 0; v < height; v++) {
    let n = 0;
    for (let u = from; u < to; u++) if (data[v * width + u] > enamel) n++;
    share[v] = n / Math.max(1, to - from);
  }
  // A dip with a lot of enamel both just above and just below it.
  const reach = Math.round(7 / sz);
  let best = null;
  for (let v = 1; v + 1 < height; v++) {
    let above = 0;
    let below = 0;
    for (let d = 1; d <= reach; d++) {
      if (v - d >= 0) above = Math.max(above, share[v - d]);
      if (v + d < height) below = Math.max(below, share[v + d]);
    }
    const score = Math.min(above, below) - share[v];
    if (!best || score > best.score) best = { v, score, flank: Math.min(above, below) };
  }
  if (!best || best.flank < 0.08) throw fail('no-teeth');
  return best.v;
}

/** For every column of the unrolled image, the row the bite passes through (smooth). */
function biteLine(volume, arch, start, low, high, sz) {
  const { data, width, height, curve } = panoramic(volume, arch, { thickness: 8, mode: 'mean', fill: low });
  const range = Math.max(1, high - low);
  const half = Math.round(7 / sz);
  const top = Math.max(0, start - half);
  const rows = Math.min(height - 1, start + half) - top + 1;
  const cost = (u, r) => Math.max(0, data[(top + r) * width + u] - low) / range + 0.0006 * (top + r - start) ** 2;
  const total = new Float64Array(rows);
  const from = new Int32Array(width * rows);
  for (let r = 0; r < rows; r++) total[r] = cost(0, r);
  const previous = new Float64Array(rows);
  for (let u = 1; u < width; u++) {
    previous.set(total);
    for (let r = 0; r < rows; r++) {
      let value = Infinity;
      let chosen = r;
      for (let d = -2; d <= 2; d++) {
        const q = r + d;
        if (q < 0 || q >= rows) continue;
        const v = previous[q] + 0.06 * Math.abs(d);
        if (v < value) {
          value = v;
          chosen = q;
        }
      }
      total[r] = value + cost(u, r);
      from[u * rows + r] = chosen;
    }
  }
  let r = 0;
  for (let q = 1; q < rows; q++) if (total[q] < total[r]) r = q;
  const line = new Int32Array(width);
  for (let u = width - 1; u >= 0; u--) {
    line[u] = top + r;
    r = from[u * rows + r];
  }
  return { line, curve };
}

/**
 * The stretch of the arch that has teeth: where there is enamel close to the bite.
 * Further back the curve runs on into the rising branch of the lower jaw.
 */
function toothRow(volume, arch, line, enamel, sz) {
  const { data, width, height, curve } = panoramic(volume, arch, { thickness: 10, mode: 'max', fill: -32768 });
  const reach = Math.round(8 / sz);
  const gap = Math.round(12 / curve.step); // a missing tooth does not end the row
  let best = [0, -1];
  let from = -1;
  let last = -1;
  for (let u = 0; u < width; u++) {
    let found = false;
    for (let v = Math.max(0, line[u] - reach); v <= Math.min(height - 1, line[u] + reach) && !found; v++) found = data[v * width + u] > enamel;
    if (!found) continue;
    if (from < 0 || u - last > gap) from = u;
    last = u;
    if (last - from > best[1] - best[0]) best = [from, last];
  }
  if ((best[1] - best[0]) * curve.step < 20) throw fail('no-teeth');
  return best;
}

/** For: the nearest point of the arch and how far it is. */
function archMap([nx, ny], [sx, sy], curve) {
  const stride = Math.max(1, Math.round(0.8 / curve.step));
  const samples = [];
  for (let u = 0; u < curve.points.length; u += stride) samples.push([curve.points[u].i * sx, curve.points[u].j * sy, u]);
  const index = new Int32Array(nx * ny);
  const away = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) {
    for (let i = 0; i < nx; i++) {
      const x = i * sx;
      const y = j * sy;
      let best = Infinity;
      let at = 0;
      for (const [px, py, u] of samples) {
        const d = (x - px) * (x - px) + (y - py) * (y - py);
        if (d < best) {
          best = d;
          at = u;
        }
      }
      index[j * nx + i] = at;
      away[j * nx + i] = Math.sqrt(best);
    }
  }
  return { index, away };
}

/** Grows the seeded labels through everything above `floor`, densest first. */
function grow(data, labels, [nx, ny, nz], floor, level, onProgress) {
  const slab = nx * ny;
  const head = new Int32Array(LEVELS).fill(-1);
  const tail = new Int32Array(LEVELS).fill(-1);
  const next = new Int32Array(labels.length);
  const around = new Int32Array(6);
  let current = -1;

  const neighbours = (p) => {
    const i = p % nx;
    const j = ((p / nx) | 0) % ny;
    const k = (p / slab) | 0;
    around[0] = i > 0 ? p - 1 : -1;
    around[1] = i + 1 < nx ? p + 1 : -1;
    around[2] = j > 0 ? p - nx : -1;
    around[3] = j + 1 < ny ? p + nx : -1;
    around[4] = k > 0 ? p - slab : -1;
    around[5] = k + 1 < nz ? p + slab : -1;
  };
  const offer = (p) => {
    neighbours(p);
    for (let n = 0; n < 6; n++) {
      const q = around[n];
      if (q < 0 || labels[q] !== 0 || data[q] < floor) continue;
      labels[q] = QUEUED;
      const l = level(q);
      next[q] = -1;
      if (head[l] < 0) head[l] = q;
      else next[tail[l]] = q;
      tail[l] = q;
      if (l > current) current = l;
    }
  };

  for (let p = 0; p < labels.length; p++) if (labels[p] === LABEL.upper || labels[p] === LABEL.lower) offer(p);
  let done = 0;
  while (current >= 0) {
    const p = head[current];
    if (p < 0) {
      current--;
      continue;
    }
    head[current] = next[p];
    // The densest neighbour that already belongs to a jaw decides.
    neighbours(p);
    let owner = 0;
    let densest = -Infinity;
    for (let n = 0; n < 6; n++) {
      const q = around[n];
      if (q >= 0 && (labels[q] === LABEL.upper || labels[q] === LABEL.lower) && data[q] > densest) {
        densest = data[q];
        owner = labels[q];
      }
    }
    labels[p] = owner;
    offer(p);
    if (++done % 400000 === 0) onProgress?.();
  }
}

/** Marks the crowns: dense material near the arch, close to its jaw's biting surface. */
function markTeeth(data, labels, [nx, ny, nz], sz, map, seamAt, inRow, { bone: solid, teeth: dense, enamel }) {
  const slab = nx * ny;
  const into = Math.round(CROWN / sz);
  const slack = Math.round(4 / sz);
  const start = Math.round(6 / sz);
  const clear = Math.max(1, Math.round(2 / sz));
  for (let p = 0; p < slab; p++) {
    if (map.away[p] > WIDE || !inRow(map.index[p])) continue;
    const seam = seamAt(map.index[p]);
    for (const [jaw, tooth, up] of [
      [LABEL.upper, LABEL.upperTooth, 1],
      [LABEL.lower, LABEL.lowerTooth, -1],
    ]) {
      // From a little beyond the bite (front teeth overlap) into this jaw.
      let surface = null;
      for (let d = -slack; d <= start; d++) {
        const k = seam + up * d;
        if (k < 0 || k >= nz) continue;
        if (labels[p + slab * k] === jaw && data[p + slab * k] >= dense) {
          // A biting surface has none of its own jaw just beyond it; bone that simply
          // carries on past the bite (the rising branch) does.
          const beyond = k - up * clear;
          const q = p + slab * beyond;
          if (beyond < 0 || beyond >= nz || labels[q] !== jaw || data[q] < solid) surface = k;
          break;
        }
      }
      if (surface === null) continue;
      // Every crown has enamel on it; dense bone behind the last tooth has next to none.
      let crowned = 0;
      for (let d = 0; d <= into; d++) {
        const k = surface + up * d;
        if (k >= 0 && k < nz && (labels[p + slab * k] === jaw || labels[p + slab * k] === tooth) && data[p + slab * k] >= enamel) crowned++;
      }
      if (crowned < Math.round(ENAMEL / sz)) continue;
      for (let d = 0; d <= into; d++) {
        const k = surface + up * d;
        if (k < 0 || k >= nz) break;
        const q = p + slab * k;
        // down to what counts as solid, so the colour reaches the visible surface
        if (labels[q] === jaw && data[q] >= solid) labels[q] = tooth;
      }
    }
  }
}

/** Crowns spread sideways through their own jaw: slanted faces have gaps between columns. */
function widen(data, labels, [nx, ny], solid, times) {
  let edge = [];
  for (let p = 0; p < labels.length; p++) if (labels[p] === LABEL.upperTooth || labels[p] === LABEL.lowerTooth) edge.push(p);
  for (let pass = 0; pass < times; pass++) {
    const grown = [];
    for (const p of edge) {
      const tooth = labels[p];
      const jaw = tooth === LABEL.upperTooth ? LABEL.upper : LABEL.lower;
      const i = p % nx;
      const j = ((p / nx) | 0) % ny;
      for (const q of [i > 0 ? p - 1 : -1, i + 1 < nx ? p + 1 : -1, j > 0 ? p - nx : -1, j + 1 < ny ? p + nx : -1]) {
        if (q >= 0 && labels[q] === jaw && data[q] >= solid) {
          labels[q] = tooth;
          grown.push(q);
        }
      }
    }
    edge = grown;
  }
}

/** Calls `use` for every connected piece of the voxels that `member` accepts. */
function eachPiece([nx, ny, nz], member, use) {
  const slab = nx * ny;
  const seen = new Uint8Array(slab * nz);
  const piece = [];
  const take = (q) => {
    if (seen[q] || !member(q)) return;
    seen[q] = 1;
    piece.push(q);
  };
  for (let start = 0; start < seen.length; start++) {
    piece.length = 0;
    take(start);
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
    if (piece.length) use(piece);
  }
}

/** A sliver marked as tooth is too small to be one: it goes back to being bone. */
function dropSlivers(labels, dims, limit) {
  for (const [tooth, jaw] of [
    [LABEL.upperTooth, LABEL.upper],
    [LABEL.lowerTooth, LABEL.lower],
  ]) {
    eachPiece(
      dims,
      (q) => labels[q] === tooth,
      (piece) => {
        if (piece.length < limit) for (const p of piece) labels[p] = jaw;
      }
    );
  }
}

/** Voxels of the solid pieces that neither jaw reached and that are at most `limit` voxels big. */
function specks(data, labels, dims, solid, limit) {
  const loose = new Uint8Array(labels.length);
  eachPiece(
    dims,
    (q) => labels[q] === 0 && data[q] >= solid,
    (piece) => {
      if (piece.length <= limit) for (const p of piece) loose[p] = 1;
    }
  );
  return loose;
}

/**
 * Gives the shell around each part its label, so the whole surface is covered and
 * nothing faint stays behind when a jaw is hidden. Teeth go first, so they win ties.
 */
function thicken(data, labels, [nx, ny, nz], below, loose, times) {
  const slab = nx * ny;
  let edge = [];
  const spread = (p, out) => {
    const value = labels[p] & PART;
    const i = p % nx;
    const j = ((p / nx) | 0) % ny;
    const k = (p / slab) | 0;
    const take = (q) => {
      if (labels[q] === 0 && (data[q] < below || loose[q])) {
        labels[q] = loose[q] ? value | LOOSE : value;
        out.push(q);
      }
    };
    if (i > 0) take(p - 1);
    if (i + 1 < nx) take(p + 1);
    if (j > 0) take(p - nx);
    if (j + 1 < ny) take(p + nx);
    if (k > 0) take(p - slab);
    if (k + 1 < nz) take(p + slab);
  };
  // First pass over everything, later ones only over what the last one added.
  for (let p = 0; p < labels.length; p++) if (labels[p]) edge.push(p);
  const isTooth = (p) => (labels[p] & PART) > LABEL.lower;
  for (let pass = 0; pass < times; pass++) {
    const grown = [];
    for (const p of edge) if (isTooth(p)) spread(p, grown);
    for (const p of edge) if (!isTooth(p)) spread(p, grown);
    edge = grown;
  }
}

/**
 * @param volume a CT in patient space
 * @param levels { bone, teeth, enamel } densities in the scan's own units
 * @returns {{ labels: Uint8Array, dims, spacing, origin, axes, biteZ: number }}
 *          labels (see LABEL and LOOSE) on a grid of about 0.4 mm covering the same space
 */
export function separateJaws(volume, { bone, teeth, enamel }, { onProgress } = {}) {
  const small = volume.downsample(workingFactor(volume));
  const { dims, spacing, data } = small;
  const [nx, ny, nz] = dims;
  const [, , sz] = spacing;
  const slab = nx * ny;
  const report = (done) => onProgress?.(done, 6);

  report(1);
  const arch = suggestArch(small, teethLevel(small, teeth), teeth);
  const start = biteRow(small, arch, enamel, sz);
  const { line, curve } = biteLine(small, arch, start, bone, enamel, sz);
  const seamAt = (u) => nz - 1 - line[u]; // image rows run downwards, k upwards
  const [first, last] = toothRow(small, arch, line, enamel, sz);
  // The front of the arch is its most forward point (smallest y).
  let apex = 0;
  for (let u = 1; u < curve.points.length; u++) if (curve.points[u].j < curve.points[apex].j) apex = u;
  // Part of the tooth row, and no further from the front than `reach` millimetres.
  const inRow = (u, reach) => u >= first && u <= last && Math.abs(u - apex) * curve.step <= reach;
  report(2);
  const map = archMap(dims, spacing, curve);

  // Seeds: dense material clearly above or below the bite, along the tooth row. Its
  // back end is left out, where the lower jaw rises past the upper teeth: there the
  // bone is dense too, and would be taken for upper jaw above the bite.
  const labels = new Uint8Array(data.length);
  const count = [0, 0, 0];
  for (let p = 0; p < slab; p++) {
    const u = map.index[p];
    if (map.away[p] > NEAR || !inRow(u, REACH.seeds)) continue;
    const seam = seamAt(u);
    for (let d = Math.round(4.5 / sz); d <= Math.round(14 / sz); d++) {
      for (const [label, k] of [
        [LABEL.upper, seam + d],
        [LABEL.lower, seam - d],
      ]) {
        if (k >= 0 && k < nz && data[p + slab * k] >= teeth) {
          labels[p + slab * k] = label;
          count[label]++;
        }
      }
    }
  }
  const enough = 200 / (spacing[0] * spacing[1] * sz); // 200 mm³ of dense material
  if (count[LABEL.upper] < enough || count[LABEL.lower] < enough) throw fail(count[LABEL.upper] < enough && count[LABEL.lower] < enough ? 'no-teeth' : 'one-jaw');
  report(3);

  // Densest first; on the bite itself everything counts as weaker, so that is where the two meet.
  const span = Math.max(1, enamel - bone);
  const thin = Math.max(1, Math.round(0.6 / sz));
  const level = (p) => {
    let l = Math.max(0, Math.min(LEVELS - 1, Math.floor(((data[p] - bone) / span) * (LEVELS - 1))));
    const column = p % slab;
    const u = map.index[column];
    // (not at the back end, where the lower jaw climbs through the bite and must not be held up)
    if (map.away[column] <= NEAR - 1 && inRow(u, REACH.contacts) && Math.abs(((p / slab) | 0) - seamAt(u)) <= thin) l = Math.max(0, l - LEVELS / 3);
    return l | 0;
  };
  grow(data, labels, dims, bone, level, () => report(4));
  report(4);
  markTeeth(data, labels, dims, sz, map, seamAt, (u) => inRow(u, REACH.teeth), { bone, teeth, enamel });
  const cubicMm = 1 / (spacing[0] * spacing[1] * sz); // voxels in one mm³
  dropSlivers(labels, dims, SMALLEST * cubicMm);
  widen(data, labels, dims, bone, Math.round(SIDEWAYS / spacing[0]));
  report(5);
  const loose = specks(data, labels, dims, bone, SPECK * cubicMm);
  thicken(data, labels, dims, bone, loose, Math.round(SHELL / spacing[0]));
  report(6);

  const middle = line[Math.floor(line.length / 2)];
  const biteZ = small.voxelToWorld([nx / 2, ny / 2, nz - 1 - middle])[2];
  return { labels, dims, spacing, origin: small.origin, axes: small.axes, biteZ };
}

/**
 * A copy of the scan holding only the wanted parts, for turning into a surface.
 * `parts` is a set of labels; everything else becomes as empty as the emptiest voxel.
 */
export function onlyParts(volume, separation, parts) {
  const { dims, labels } = separation;
  const [mx, my, mz] = dims;
  const [nx, ny, nz] = volume.dims;
  // Both grids start at the same corner of the scan, whatever their voxel sizes.
  const [rx, ry, rz] = volume.spacing.map((s, a) => s / separation.spacing[a]);
  const over = (n, ratio, size) => Math.min(size - 1, Math.floor((n + 0.5) * ratio));
  const keep = new Uint8Array(256);
  for (const part of parts) keep[part] = 1;
  let empty = Infinity;
  for (let p = 0; p < volume.data.length; p++) if (volume.data[p] < empty) empty = volume.data[p];
  const data = new volume.data.constructor(volume.data.length);
  let p = 0;
  for (let k = 0; k < nz; k++) {
    const c = over(k, rz, mz);
    for (let j = 0; j < ny; j++) {
      const row = mx * (over(j, ry, my) + my * c);
      for (let i = 0; i < nx; i++, p++) data[p] = keep[labels[row + over(i, rx, mx)]] ? volume.data[p] : empty;
    }
  }
  return new volume.constructor({ dims: volume.dims, spacing: volume.spacing, origin: volume.origin, axes: volume.axes, data, meta: volume.meta });
}

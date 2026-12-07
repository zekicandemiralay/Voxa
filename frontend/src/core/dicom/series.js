// Sorting loose DICOM files into series, and building volumes from them.
//
// A series is one of:
//   volume  3+ parallel slices at different positions  -> MPR + 3D
//   stack   2D images / frames to page through (X-ray, ultrasound, colour)
//   pdf     a PDF wrapped in DICOM
//   other   nothing to show but the tags (reports, structure sets, ...)
import { cross, dot, length, normalize, sub, distance } from '../vec.js';
import { toCanonical } from '../volume.js';
import { decodeFrames } from './decode.js';

const naturalOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const isColor = (info) => info.samplesPerPixel === 3 || info.photometric === 'PALETTE COLOR';

const orientationKey = (o) => (o ? o.map((v) => v.toFixed(3)).join(',') : '');

function byInstance(a, b) {
  return (a.info.instanceNumber ?? 0) - (b.info.instanceNumber ?? 0) || naturalOrder.compare(a.key, b.key) || a.frame - b.frame;
}

// One entry per image: single-frame files give one, multi-frame files one per frame.
function slicesOf(file) {
  const { info, key } = file;
  const count = info.frames || 1;
  return Array.from({ length: count }, (_, frame) => {
    const own = info.perFrame?.[frame] || {};
    const merged = info.perFrame ? { ...info, ...own, perFrame: undefined } : info;
    return {
      key,
      frame,
      info: merged,
      position: merged.imagePosition,
      orientation: merged.imageOrientation,
    };
  });
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

// Positions along the slice normal, or null when the slices do not form a volume.
function positionedGeometry(slices) {
  const first = slices[0];
  if (!first.orientation || first.orientation.length !== 6) return null;
  if (slices.some((s) => !s.position || s.position.length !== 3)) return null;
  const row = normalize(first.orientation.slice(0, 3));
  const column = normalize(first.orientation.slice(3, 6));
  const normal = normalize(cross(row, column));
  if (length(normal) < 0.5) return null;
  return { row, column, normal, along: (s) => dot(s.position, normal) };
}

/** Splits repeated positions (echoes, time points, contrast phases) into separate volumes. */
function splitPhases(slices, geometry) {
  const sorted = [...slices].sort((a, b) => geometry.along(a) - geometry.along(b) || byInstance(a, b));
  const positions = [];
  for (const slice of sorted) {
    const d = geometry.along(slice);
    const last = positions[positions.length - 1];
    if (last && Math.abs(d - last.d) < 0.01) last.slices.push(slice);
    else positions.push({ d, slices: [slice] });
  }
  const phases = Math.max(...positions.map((p) => p.slices.length));
  if (phases === 1) return { positions: positions.length, phases: [sorted] };
  if (positions.length < 3 || positions.some((p) => p.slices.length !== phases)) return { positions: positions.length, phases: null };
  const order = (s) => [s.info.temporalPosition ?? 0, s.info.echoNumber ?? 0, s.info.acquisitionNumber ?? 0, s.info.instanceNumber ?? 0];
  for (const p of positions) {
    p.slices.sort((a, b) => {
      const x = order(a);
      const y = order(b);
      for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
      return 0;
    });
  }
  return { positions: positions.length, phases: Array.from({ length: phases }, (_, i) => positions.map((p) => p.slices[i])) };
}

function volumeGeometry(slices, geometry) {
  const first = slices[0];
  const last = slices[slices.length - 1];
  const gaps = [];
  for (let i = 1; i < slices.length; i++) gaps.push(geometry.along(slices[i]) - geometry.along(slices[i - 1]));
  const step = median(gaps);
  const nonUniform = gaps.some((g) => Math.abs(g - step) > Math.max(0.01, step * 0.02));
  const run = sub(last.position, first.position);
  const direction = length(run) > 1e-6 ? normalize(run) : geometry.normal;
  const tilt = (Math.acos(Math.min(1, Math.abs(dot(direction, geometry.normal)))) * 180) / Math.PI;
  const offsets = slices.map((s) => distance(s.position, first.position));
  return {
    row: geometry.row,
    column: geometry.column,
    sliceDirection: direction,
    // Spacing measured along the direction the slices actually move in (differs from the normal when tilted).
    step: step / Math.max(0.2, Math.cos((tilt * Math.PI) / 180)),
    offsets,
    nonUniform,
    tilt,
    origin: first.position,
    estimated: false,
  };
}

// CT/MR exported without positions: stack them in instance order and say so.
function estimatedGeometry(slices) {
  const info = slices[0].info;
  const step = info.spacingBetweenSlices || info.sliceThickness;
  if (!step || !info.pixelSpacing || slices.length < 10) return null;
  if (!['CT', 'MR', 'PT'].includes(info.modality)) return null;
  return {
    row: [1, 0, 0],
    column: [0, 1, 0],
    sliceDirection: [0, 0, 1],
    step: Math.abs(step),
    offsets: slices.map((_, i) => i * Math.abs(step)),
    nonUniform: false,
    tilt: 0,
    origin: [0, 0, 0],
    estimated: true,
  };
}

function describe(base, extra) {
  const info = base[0].info;
  return {
    seriesUID: info.seriesUID,
    modality: info.modality || '??',
    description: info.seriesDescription || info.studyDescription || '',
    seriesNumber: info.seriesNumber ?? 0,
    rows: info.rows,
    columns: info.columns,
    ...extra,
  };
}

/**
 * @param {{key: string, info: object}[]} files header info of every DICOM file of a case
 * @returns series, volumes first, biggest first
 */
export function groupSeries(files) {
  const out = [];
  const groups = new Map();

  for (const file of [...files].sort((a, b) => naturalOrder.compare(a.key, b.key))) {
    const { info } = file;
    if (info.sopClass === '1.2.840.10008.1.3.10') continue; // DICOMDIR is only an index
    if (info.encapsulatedPdf) {
      out.push(describe([{ info }], { id: `pdf:${file.key}`, kind: 'pdf', count: 1, keys: [file.key], slices: [], warnings: [] }));
      continue;
    }
    const drawable = info.hasPixelData && info.rows && info.columns;
    const key = drawable
      ? [info.seriesUID, info.rows, info.columns, info.samplesPerPixel, orientationKey(info.imageOrientation)].join('|')
      : `other|${info.seriesUID || info.sopUID || file.key}`;
    if (!groups.has(key)) groups.set(key, { drawable, files: [] });
    groups.get(key).files.push(file);
  }

  for (const [key, group] of groups) {
    const keys = group.files.map((f) => f.key);
    if (!group.drawable) {
      out.push(describe(group.files, { id: key, kind: 'other', count: keys.length, keys, slices: [], warnings: [] }));
      continue;
    }
    const slices = group.files.flatMap(slicesOf);
    const info = slices[0].info;
    const stack = (list, id, extra = {}) =>
      describe(list, { id, kind: 'stack', count: list.length, keys: [...new Set(list.map((s) => s.key))], slices: [...list].sort(byInstance), warnings: [], ...extra });

    if (isColor(info) || slices.length < 3) {
      out.push(stack(slices, key));
      continue;
    }

    const geometry = positionedGeometry(slices);
    let phases = null;
    if (geometry) {
      const split = splitPhases(slices, geometry);
      if (split.positions >= 3) phases = split.phases;
    }
    if (phases) {
      phases.forEach((list, i) => {
        const g = volumeGeometry(list, geometry);
        if (!info.pixelSpacing || !(g.step > 0)) {
          out.push(stack(list, `${key}#${i}`));
          return;
        }
        const warnings = [];
        if (g.nonUniform) warnings.push('nonUniform');
        if (g.tilt > 0.5) warnings.push('tilted');
        out.push(
          describe(list, {
            id: phases.length > 1 ? `${key}#${i}` : key,
            kind: 'volume',
            phase: phases.length > 1 ? i + 1 : undefined,
            count: list.length,
            keys: [...new Set(list.map((s) => s.key))],
            slices: list,
            geometry: g,
            warnings,
          })
        );
      });
      continue;
    }

    const ordered = [...slices].sort(byInstance);
    const estimated = !geometry || !ordered[0].position ? estimatedGeometry(ordered) : null;
    if (estimated) {
      out.push(describe(ordered, { id: key, kind: 'volume', count: ordered.length, keys: [...new Set(ordered.map((s) => s.key))], slices: ordered, geometry: estimated, warnings: ['estimated'] }));
    } else {
      out.push(stack(ordered, key));
    }
  }

  const rank = { volume: 0, stack: 1, pdf: 2, other: 3 };
  return out.sort((a, b) => rank[a.kind] - rank[b.kind] || b.count - a.count || a.seriesNumber - b.seriesNumber);
}

// ---- volume assembly -------------------------------------------------------------

/**
 * The array type for a volume: 16 bits whenever the values are whole numbers,
 * because a large scan held as floats would need twice the memory.
 */
export function volumeArrayType(slices) {
  let low = Infinity;
  let high = -Infinity;
  let integral = true;
  for (const { info } of slices) {
    const bits = info.bitsStored || info.bitsAllocated || 16;
    const min = info.pixelRepresentation ? -(2 ** (bits - 1)) : 0;
    const max = info.pixelRepresentation ? 2 ** (bits - 1) - 1 : 2 ** bits - 1;
    const slope = info.slope ?? 1;
    const intercept = info.intercept ?? 0;
    if (!Number.isInteger(slope) || !Number.isInteger(intercept)) integral = false;
    low = Math.min(low, min * slope + intercept, max * slope + intercept);
    high = Math.max(high, min * slope + intercept, max * slope + intercept);
  }
  if (!integral) return Float32Array;
  if (low >= -32768 && high <= 32767) return Int16Array;
  if (low >= 0 && high <= 65535) return Uint16Array;
  // 16-bit data with an offset (CT stored with intercept -1024) could in theory run past
  // 16 bits; real images do not, and the stray padding value is clipped.
  return high - low <= 65535 ? Int16Array : Float32Array;
}

/**
 * Reads, decodes and stacks a volume series.
 * @param {object} series a 'volume' entry from groupSeries()
 * @param {(key: string) => Promise<Uint8Array>} getBytes
 * @param {(done: number, total: number) => void} [onProgress]
 */
export async function loadVolume(series, getBytes, onProgress) {
  const { slices, geometry: g } = series;
  const first = slices[0].info;
  const nx = first.columns;
  const ny = first.rows;
  const size = nx * ny;
  // Uneven gaps are resampled onto an even grid by linear interpolation.
  const nz = g.nonUniform ? Math.round(g.offsets[g.offsets.length - 1] / g.step) + 1 : slices.length;
  const Type = volumeArrayType(slices);
  const data = new Type(size * nz);

  const framesByKey = new Map();
  for (const s of slices) framesByKey.set(s.key, [...(framesByKey.get(s.key) || []), s.frame]);

  const cache = new Map(); // decoded frames of the file being read
  const frameOf = async (slice) => {
    if (!cache.has(slice.key)) {
      cache.clear();
      const wanted = framesByKey.get(slice.key);
      const decoded = await decodeFrames(await getBytes(slice.key), { frames: wanted });
      cache.set(slice.key, new Map(wanted.map((f, i) => [f, decoded.frames[i]])));
    }
    return cache.get(slice.key).get(slice.frame);
  };

  const [floor, ceiling] = Type === Int16Array ? [-32768, 32767] : Type === Uint16Array ? [0, 65535] : [-Infinity, Infinity];

  const readSlice = async (index) => {
    const slice = slices[index];
    const raw = await frameOf(slice);
    const slope = slice.info.slope ?? 1;
    const intercept = slice.info.intercept ?? 0;
    if (raw.length < size) throw new Error('slice is smaller than the series');
    if (slope === 1 && intercept === 0 && (raw instanceof Type || Type === Float32Array)) return raw.subarray(0, size);
    const out = new Float32Array(size);
    for (let p = 0; p < size; p++) {
      const v = raw[p] * slope + intercept;
      out[p] = v < floor ? floor : v > ceiling ? ceiling : v;
    }
    return out;
  };

  if (!g.nonUniform) {
    for (let k = 0; k < nz; k++) {
      data.set(await readSlice(k), k * size);
      onProgress?.(k + 1, nz);
    }
  } else {
    let lower = 0;
    let a = await readSlice(0);
    let b = await readSlice(1);
    for (let k = 0; k < nz; k++) {
      const z = Math.min(k * g.step, g.offsets[g.offsets.length - 1]);
      while (lower + 2 < slices.length && g.offsets[lower + 1] < z) {
        lower++;
        a = b;
        b = await readSlice(lower + 1);
      }
      const span = g.offsets[lower + 1] - g.offsets[lower];
      const t = span > 0 ? Math.min(1, Math.max(0, (z - g.offsets[lower]) / span)) : 0;
      const at = k * size;
      for (let p = 0; p < size; p++) data[at + p] = a[p] * (1 - t) + b[p] * t;
      onProgress?.(k + 1, nz);
    }
  }

  const [rowSpacing, columnSpacing] = first.pixelSpacing || [1, 1];
  const invert = first.photometric === 'MONOCHROME1';
  const window = first.windowCenter !== undefined && first.windowWidth > 0 ? { center: first.windowCenter, width: first.windowWidth } : null;

  return toCanonical({
    dims: [nx, ny, nz],
    spacing: [columnSpacing, rowSpacing, g.step],
    origin: g.origin,
    axes: [g.row, g.column, g.sliceDirection],
    data,
    meta: {
      modality: first.modality,
      manufacturer: first.manufacturer,
      model: first.model,
      window,
      invert,
      frameOfReferenceUID: first.frameOfReferenceUID,
      warnings: series.warnings,
    },
  });
}

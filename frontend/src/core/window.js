// Window/level: how voxel values become gray, and where the defaults come from.
// Cone-beam (dental) CT values are not calibrated Hounsfield units, so most
// defaults are derived from the image's own histogram.

export function histogram(data, bins = 2048, maxSamples = 2_000_000) {
  // An odd step so that regular structures in the image do not alias with the sampling.
  let step = Math.max(1, Math.floor(data.length / maxSamples));
  if (step > 1 && step % 2 === 0) step += 1;
  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < data.length; i += step) {
    const v = data[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  if (!Number.isFinite(min)) {
    min = 0;
    max = 1;
  }
  if (max <= min) max = min + 1;
  const counts = new Uint32Array(bins);
  const k = (bins - 1) / (max - min);
  let total = 0;
  for (let i = 0; i < data.length; i += step) {
    counts[Math.round((data[i] - min) * k)]++;
    total++;
  }
  return { min, max, counts, total };
}

export const binValue = (h, bin) => h.min + (bin / (h.counts.length - 1)) * (h.max - h.min);

export function percentile(h, p) {
  const target = (p / 100) * h.total;
  let seen = 0;
  for (let i = 0; i < h.counts.length; i++) {
    seen += h.counts[i];
    if (seen >= target) return binValue(h, i);
  }
  return h.max;
}

/**
 * Two Otsu thresholds splitting the image into three classes, which for a head
 * scan are roughly air | soft tissue | bone and teeth.
 */
export function otsuThresholds(h, coarse = 160) {
  // Ignore the extreme tails (padding values far below air, metal far above enamel).
  const low = percentile(h, 0.2);
  const high = percentile(h, 99.8);
  const span = Math.max(1e-6, high - low);
  const w = new Float64Array(coarse);
  for (let i = 0; i < h.counts.length; i++) {
    const v = binValue(h, i);
    const bin = Math.min(coarse - 1, Math.max(0, Math.floor(((v - low) / span) * coarse)));
    w[bin] += h.counts[i];
  }
  const cumulative = new Float64Array(coarse + 1);
  const moment = new Float64Array(coarse + 1);
  for (let i = 0; i < coarse; i++) {
    cumulative[i + 1] = cumulative[i] + w[i];
    moment[i + 1] = moment[i] + w[i] * i;
  }
  const classScore = (from, to) => {
    const weight = cumulative[to] - cumulative[from];
    if (weight <= 0) return 0;
    const sum = moment[to] - moment[from];
    return (sum * sum) / weight;
  };
  let best = -1;
  let pick = [Math.floor(coarse / 3), Math.floor((2 * coarse) / 3)];
  for (let a = 1; a < coarse - 1; a++) {
    for (let b = a + 1; b < coarse; b++) {
      const score = classScore(0, a) + classScore(a, b) + classScore(b, coarse);
      if (score > best) {
        best = score;
        pick = [a, b];
      }
    }
  }
  return pick.map((bin) => low + (bin / coarse) * span);
}

/** The numbers the viewer and the 3D renderer are built around. */
export function analyse(volume) {
  const h = histogram(volume.data);
  const [soft, hard] = otsuThresholds(h);
  const p1 = percentile(h, 1);
  const p995 = percentile(h, 99.5);
  const p999 = percentile(h, 99.9);
  return { min: h.min, max: h.max, p1, p995, p999, soft, hard, histogram: h };
}

const win = (low, high) => ({ center: Math.round((low + high) / 2), width: Math.max(1, Math.round(high - low)) });

// True Hounsfield presets, only offered when the scanner's values are calibrated.
const HOUNSFIELD = [
  { id: 'softTissue', center: 40, width: 400 },
  { id: 'bone', center: 400, width: 1800 },
  { id: 'lung', center: -600, width: 1500 },
  { id: 'brain', center: 40, width: 80 },
  { id: 'abdomen', center: 60, width: 400 },
];

export function isCalibratedCt(meta, stats) {
  // Medical CT is rescaled so that air is about -1000. Dental cone-beam machines usually are not.
  return meta.modality === 'CT' && stats.p1 < -700 && stats.p1 > -1300 && !/vatech|planmeca|carestream|morita|sirona|newtom|cefla|kavo/i.test(meta.manufacturer || '');
}

export function presetsFor(meta, stats) {
  const list = [];
  if (meta.window) list.push({ id: 'file', center: meta.window.center, width: meta.window.width });
  list.push({ id: 'auto', ...win(stats.p1, stats.p995) });
  if (isCalibratedCt(meta, stats)) {
    list.push(...HOUNSFIELD);
  } else {
    const range = stats.p999 - stats.soft;
    list.push({ id: 'bone', ...win(stats.soft - range * 0.15, stats.p999) });
    list.push({ id: 'teeth', ...win(stats.soft, stats.p999 + range * 0.35) });
    list.push({ id: 'softTissue', ...win(stats.p1, stats.hard + (stats.hard - stats.soft) * 0.5) });
  }
  return list;
}

export function defaultWindow(meta, stats) {
  const file = meta.window;
  if (file && file.width > 0) {
    // Some exports carry a window that shows nothing; fall back to the histogram then.
    const low = file.center - file.width / 2;
    const high = file.center + file.width / 2;
    if (high > stats.p1 && low < stats.p995 && file.width < (stats.max - stats.min) * 4) return { center: file.center, width: file.width };
  }
  return win(stats.p1, stats.p995);
}

/** Writes gray pixels (ABGR words of an ImageData) for a block of voxel values. */
export function renderGray(values, count, { center, width }, invert, out32) {
  const low = center - width / 2;
  const k = 255 / Math.max(1e-6, width);
  for (let i = 0; i < count; i++) {
    let g = (values[i] - low) * k;
    g = g <= 0 ? 0 : g >= 255 ? 255 : g | 0;
    if (invert) g = 255 - g;
    out32[i] = 0xff000000 | (g << 16) | (g << 8) | g;
  }
}

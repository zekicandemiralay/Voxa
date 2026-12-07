// Measurements. Points are in the space they were taken in (volume: patient mm,
// image: pixels with a spacing, mesh: the mesh's own mm).
import { distance, dot, sub, length } from './vec.js';

export function lengthMm(a, b, spacing) {
  if (!spacing) return distance(a, b);
  return Math.hypot((a[0] - b[0]) * spacing[0], (a[1] - b[1]) * spacing[1], (a[2] || 0) - (b[2] || 0));
}

/** The angle at `vertex`, in degrees. */
export function angleDeg(a, vertex, b, spacing) {
  const scaled = (p) => (spacing ? [p[0] * spacing[0], p[1] * spacing[1], p[2] || 0] : p);
  const u = sub(scaled(a), scaled(vertex));
  const v = sub(scaled(b), scaled(vertex));
  const l = length(u) * length(v);
  if (l < 1e-9) return 0;
  return (Math.acos(Math.max(-1, Math.min(1, dot(u, v) / l))) * 180) / Math.PI;
}

/** Statistics of the pixels inside the ellipse spanned by two opposite corners. */
export function ellipseStats(values, width, height, p0, p1) {
  const cu = (p0[0] + p1[0]) / 2;
  const cv = (p0[1] + p1[1]) / 2;
  const ru = Math.abs(p1[0] - p0[0]) / 2;
  const rv = Math.abs(p1[1] - p0[1]) / 2;
  let count = 0;
  let sum = 0;
  let squares = 0;
  let min = Infinity;
  let max = -Infinity;
  if (ru > 0 && rv > 0) {
    for (let v = Math.max(0, Math.floor(cv - rv)); v <= Math.min(height - 1, Math.ceil(cv + rv)); v++) {
      for (let u = Math.max(0, Math.floor(cu - ru)); u <= Math.min(width - 1, Math.ceil(cu + ru)); u++) {
        if (((u - cu) / ru) ** 2 + ((v - cv) / rv) ** 2 > 1) continue;
        const value = values[v * width + u];
        count++;
        sum += value;
        squares += value * value;
        if (value < min) min = value;
        if (value > max) max = value;
      }
    }
  }
  if (!count) return null;
  const mean = sum / count;
  return { count, mean, sd: Math.sqrt(Math.max(0, squares / count - mean * mean)), min, max };
}

export const formatMm = (mm) => `${mm.toFixed(mm < 10 ? 2 : 1)} mm`;

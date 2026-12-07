// What the 3D view shows for a given scan. Calibrated CT has fixed Hounsfield
// thresholds; dental cone-beam and everything else use the scan's own histogram.
import { isCalibratedCt } from '../core/window.js';

export const PRESETS_3D = ['bone', 'teeth', 'skin', 'volume', 'mip'];

export function defaultPreset3d(meta) {
  return meta.modality === 'CT' ? 'bone' : 'skin';
}

export function presetsFor3d(meta) {
  return meta.modality === 'CT' ? PRESETS_3D : ['skin', 'volume', 'mip'];
}

export function thresholds(meta, stats) {
  if (isCalibratedCt(meta, stats)) return { bone: 250, teeth: 1500, skin: -300 };
  // `hard` is where soft tissue ends and bone begins; anything lower fills the view with noise.
  const range = Math.max(0, stats.p999 - stats.hard);
  return {
    bone: stats.hard + 0.1 * range,
    teeth: stats.hard + 0.4 * range,
    skin: stats.soft,
  };
}

/** The densities jaw separation works with. */
export function jawLevels(meta, stats) {
  const t = thresholds(meta, stats);
  const enamel = isCalibratedCt(meta, stats) ? 2000 : Math.max(stats.p995, t.teeth + 0.25 * (stats.p999 - t.teeth));
  return { bone: t.bone, teeth: t.teeth, enamel };
}

/** Renderer settings for a preset; `shift` (-1..1) moves the threshold. */
export function rendering(meta, stats, { preset, shift = 0, density = 0.35, clip }) {
  const t = thresholds(meta, stats);
  const move = shift * (stats.p999 - stats.soft) * 0.5;
  if (preset === 'mip') {
    return { mode: 'mip', low: t.skin + move, high: stats.p999 + move, clip };
  }
  if (preset === 'volume') {
    return { mode: 'volume', low: t.skin + move, high: Math.max(t.skin + 1, stats.p999 + move), density, color: '#f1e9d6', lowColor: '#a4574a', clip };
  }
  const colors = { bone: '#e8dcc0', teeth: '#f2eee2', skin: '#d6a48b' };
  return { mode: 'surface', iso: (t[preset] ?? t.skin) + move, color: colors[preset] || colors.bone, clip };
}

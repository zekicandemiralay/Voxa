// Pictures of what is on screen, and the small preview shown in the library.
import { renderGray } from '../core/window';

/** All 2D canvases inside `root`, placed as they appear, as one PNG. */
export function captureCanvases(root) {
  const area = root.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(area.width * dpr));
  out.height = Math.max(1, Math.round(area.height * dpr));
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, out.width, out.height);
  for (const canvas of root.querySelectorAll('canvas')) {
    // three.js canvases are skipped: the 3D view has its own camera button.
    if (canvas.dataset.engine) continue;
    const box = canvas.getBoundingClientRect();
    if (!box.width || !box.height || getComputedStyle(canvas).visibility === 'hidden') continue;
    ctx.drawImage(canvas, (box.left - area.left) * dpr, (box.top - area.top) * dpr, box.width * dpr, box.height * dpr);
  }
  return new Promise((resolve) => out.toBlob(resolve, 'image/png'));
}

function shrink(source, width, height, size) {
  const out = document.createElement('canvas');
  out.width = out.height = size;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  const fit = Math.min(size / width, size / height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, (size - width * fit) / 2, (size - height * fit) / 2, width * fit, height * fit);
  return out.toDataURL('image/jpeg', 0.82);
}

/** The middle axial slice, correctly proportioned. */
export function volumeThumbnail(volume, win, invert, size = 192) {
  const info = volume.planeInfo('axial');
  const slice = volume.extractSlice('axial', Math.floor(info.depth / 2));
  const canvas = document.createElement('canvas');
  canvas.width = info.width;
  canvas.height = info.height;
  const ctx = canvas.getContext('2d');
  const image = ctx.createImageData(info.width, info.height);
  renderGray(slice.data, info.width * info.height, win, invert, new Uint32Array(image.data.buffer));
  ctx.putImageData(image, 0, 0);
  return shrink(canvas, info.width * info.sx, info.height * info.sy, size);
}

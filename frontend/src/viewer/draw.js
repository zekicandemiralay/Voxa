// Overlay drawing shared by the 2D views.
export const MEASURE_COLOR = '#facc15';
export const PLANE_COLORS = { axial: '#38bdf8', coronal: '#4ade80', sagittal: '#f87171' };
export const MESH_COLORS = ['#fbbf24', '#34d399', '#f472b6', '#a78bfa', '#fb7185', '#2dd4bf'];

export function label(ctx, text, x, y, { color = MEASURE_COLOR, align = 'left' } = {}) {
  ctx.font = '12px system-ui, sans-serif';
  const width = ctx.measureText(text).width + 8;
  const left = align === 'center' ? x - width / 2 : align === 'right' ? x - width : x;
  ctx.fillStyle = 'rgba(0,0,0,0.65)';
  ctx.fillRect(left, y - 9, width, 18);
  ctx.fillStyle = color;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  ctx.fillText(text, left + 4, y + 0.5);
}

export function dot(ctx, [x, y], color = MEASURE_COLOR, radius = 3.5) {
  ctx.beginPath();
  ctx.arc(x, y, radius, 0, Math.PI * 2);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = 'rgba(0,0,0,0.7)';
  ctx.stroke();
}

/** points are screen coordinates. kind: 'distance' | 'angle' | 'roi' | 'probe' */
export function measurement(ctx, kind, points, text, color = MEASURE_COLOR) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.shadowColor = 'rgba(0,0,0,0.9)';
  ctx.shadowBlur = 2;
  const [a, b] = points;
  if (kind === 'roi' && b) {
    ctx.beginPath();
    ctx.ellipse((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, Math.abs(b[0] - a[0]) / 2, Math.abs(b[1] - a[1]) / 2, 0, 0, Math.PI * 2);
    ctx.stroke();
  } else if (kind !== 'probe' && points.length > 1) {
    ctx.beginPath();
    points.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    ctx.stroke();
  }
  ctx.shadowBlur = 0;
  if (kind !== 'roi') points.forEach((p) => dot(ctx, p, color));
  if (text) {
    const anchor = kind === 'angle' && points[1] ? points[1] : points[points.length - 1];
    const lines = Array.isArray(text) ? text : [text];
    lines.forEach((line, i) => label(ctx, line, anchor[0] + 8, anchor[1] + 14 + i * 19, { color }));
  }
  ctx.restore();
}

export function orientationLabels(ctx, g, labels) {
  const style = { color: '#cbd5e1', align: 'center' };
  label(ctx, labels.top, g.w / 2, 12, style);
  label(ctx, labels.bottom, g.w / 2, g.h - 12, style);
  label(ctx, labels.left, 12, g.h / 2, style);
  label(ctx, labels.right, g.w - 12, g.h / 2, style);
}

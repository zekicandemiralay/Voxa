// 2D images and multi-frame series: X-ray, ultrasound, secondary captures, cine.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pause, Play } from 'lucide-react';
import useViewer from './viewerStore';
import SliceCanvas from './SliceCanvas';
import { useMeasure, MEASURE_TOOLS } from './useMeasure';
import { label, measurement, orientationLabels } from './draw';
import { decodeFrames } from '../core/dicom/decode';
import { directionLabel } from '../core/volume';
import { histogram, percentile, renderGray } from '../core/window';
import { angleDeg, ellipseStats, formatMm } from '../core/measure';
import { getBytes } from '../lib/cases';
import { Spinner } from '../components/ui';

const KEEP = 48; // decoded frames held in memory

export default function StackPane({ series }) {
  const { t } = useTranslation();
  const recordId = useViewer((s) => s.record.id);
  const index = useViewer((s) => Math.min(series.slices.length - 1, s.frame));
  const playing = useViewer((s) => s.playing);
  const win = useViewer((s) => s.stackWindow);
  const windowFor = useViewer((s) => s.windowFor);
  const invertToggle = useViewer((s) => s.stackInvert);
  const tool = useViewer((s) => s.tool);
  const resetCount = useViewer((s) => s.resetCount);
  const annotations = useViewer((s) => s.annotations);
  const [fps, setFps] = useState(() => Math.round(1000 / (series.slices[0].info.frameTime || 100)));
  const [current, setCurrent] = useState(null); // { index, data, color, width, height, info }
  const [error, setError] = useState(null);
  const cache = useRef(new Map());
  const files = useRef(new Map());
  const space = `img:${series.id}:${index}`;

  const decode = useCallback(
    async (n) => {
      const hit = cache.current.get(n);
      if (hit) return hit;
      const slice = series.slices[n];
      if (!files.current.has(slice.key)) {
        if (files.current.size > 8) files.current.clear();
        files.current.set(slice.key, getBytes(recordId, slice.key));
      }
      const { frames, color, info } = await decodeFrames(await files.current.get(slice.key), { frames: [slice.frame] });
      let data = frames[0];
      if (!color) {
        const slope = slice.info.slope ?? 1;
        const intercept = slice.info.intercept ?? 0;
        const values = new Float32Array(info.rows * info.columns);
        for (let i = 0; i < values.length; i++) values[i] = data[i] * slope + intercept;
        data = values;
      }
      const result = { index: n, data, color, width: info.columns, height: info.rows, info: slice.info };
      cache.current.set(n, result);
      if (cache.current.size > KEEP) cache.current.delete(cache.current.keys().next().value);
      return result;
    },
    [series, recordId]
  );

  useEffect(() => {
    let alive = true;
    decode(index)
      .then((frame) => {
        if (!alive) return;
        setError(null);
        setCurrent(frame);
        if (!frame.color && useViewer.getState().windowFor !== series.id) {
          const info = frame.info;
          let window = info.windowWidth > 0 && info.windowCenter !== undefined ? { center: info.windowCenter, width: info.windowWidth } : null;
          if (!window) {
            const h = histogram(frame.data);
            const low = percentile(h, 0.5);
            const high = percentile(h, 99.5);
            window = { center: (low + high) / 2, width: Math.max(1, high - low) };
          }
          useViewer.getState().set({ stackWindow: window, windowFor: series.id, stackInvert: info.photometric === 'MONOCHROME1' });
        }
        // Have the next frames ready for smooth playing and scrolling.
        for (const n of [index + 1, index + 2]) if (n < series.slices.length) decode(n).catch(() => {});
      })
      .catch((err) => {
        console.error(err);
        if (alive) setError(err.code === 'syntax' ? t('viewer.unsupportedFormat', { format: err.detail }) : t('viewer.cannotRead'));
      });
    return () => {
      alive = false;
    };
  }, [index, decode, series.id, t]);

  useEffect(() => {
    if (!playing || series.slices.length < 2) return undefined;
    const timer = setInterval(() => {
      const { frame } = useViewer.getState();
      // Wait for the picture before moving on, so slow decoding does not skip.
      const next = (frame + 1) % series.slices.length;
      if (cache.current.has(next)) useViewer.getState().set({ frame: next });
      else decode(next).then(() => useViewer.getState().set({ frame: next }), () => {});
    }, 1000 / Math.max(1, fps));
    return () => clearInterval(timer);
  }, [playing, fps, series, decode]);

  const spacing = current?.info.pixelSpacing;
  const sx = spacing?.[1] || 1;
  const sy = spacing?.[0] || 1;

  const paint = useCallback(
    (ctx) => {
      if (!current) return;
      const image = ctx.createImageData(current.width, current.height);
      const out = new Uint32Array(image.data.buffer);
      if (current.color) {
        const rgb = current.data;
        for (let i = 0, o = 0; i < out.length; i++, o += 3) out[i] = 0xff000000 | (rgb[o + 2] << 16) | (rgb[o + 1] << 8) | rgb[o];
      } else {
        renderGray(current.data, out.length, win, invertToggle, out);
      }
      ctx.putImageData(image, 0, 0);
    },
    [current, win, invertToggle]
  );

  const textFor = (kind, points) => {
    if (kind === 'distance') {
      const length = Math.hypot((points[1][0] - points[0][0]) * sx, (points[1][1] - points[0][1]) * sy);
      return spacing ? formatMm(length) : `${Math.round(length)} px`;
    }
    if (kind === 'angle') {
      if (points.length < 3) return '';
      const world = points.map(([u, v]) => [u * sx, v * sy, 0]);
      return `${angleDeg(world[0], world[1], world[2]).toFixed(1)}°`;
    }
    if (!current || current.color) return '';
    if (kind === 'roi') {
      const stats = ellipseStats(current.data, current.width, current.height, points[0], points[1]);
      if (!stats) return '';
      const area = (Math.PI * Math.abs(points[1][0] - points[0][0]) * sx * Math.abs(points[1][1] - points[0][1]) * sy) / 4;
      return [spacing ? `${area.toFixed(1)} mm²` : `${Math.round(area)} px²`, `${t('viewer.mean')} ${stats.mean.toFixed(0)} ± ${stats.sd.toFixed(0)}`];
    }
    const [u, v] = points[0].map(Math.round);
    if (u < 0 || v < 0 || u >= current.width || v >= current.height) return '';
    return `${t('viewer.value')}: ${Math.round(current.data[v * current.width + u])}`;
  };

  const commit = useCallback((kind, points) => useViewer.getState().addAnnotation({ kind, space, points }), [space]);
  const { draft, handle } = useMeasure(tool, commit, space);

  const step = (n) => useViewer.getState().set({ frame: Math.min(series.slices.length - 1, Math.max(0, index + n)), playing: false });

  const overlay = (ctx, g) => {
    for (const item of annotations) {
      if (item.del || item.space !== space) continue;
      measurement(ctx, item.kind, item.points.map(g.toScreen), textFor(item.kind, item.points));
    }
    const d = draft.current;
    if (d) measurement(ctx, d.kind, d.points.map(g.toScreen), textFor(d.kind, d.points), '#fde68a');
    const o = current?.info.imageOrientation;
    if (o?.length === 6) {
      const right = o.slice(0, 3);
      const down = o.slice(3);
      orientationLabels(ctx, g, {
        right: directionLabel(right),
        left: directionLabel(right.map((c) => -c)),
        bottom: directionLabel(down),
        top: directionLabel(down.map((c) => -c)),
      });
    }
    label(ctx, `${index + 1}/${series.slices.length}`, 8, 12, { color: '#cbd5e1' });
    if (current && !current.color) label(ctx, `W ${Math.round(win.width)}  L ${Math.round(win.center)}`, g.w - 8, 12, { color: '#cbd5e1', align: 'right' });
    if (current?.info.pixelSpacingFromDetector) label(ctx, t('viewer.detectorSpacing'), 8, 32, { color: '#fbbf24' });
    else if (current && !spacing) label(ctx, t('viewer.noSpacing'), 8, 32, { color: '#fbbf24' });
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-testid="stack-pane" data-ready={current?.index === index}>
      <div className="relative min-h-0 flex-1">
        <SliceCanvas
          width={current?.width || 0}
          height={current?.height || 0}
          sx={sx}
          sy={sy}
          paint={paint}
          paintKey={`${current?.index}|${win.center}|${win.width}|${invertToggle}|${windowFor}`}
          overlay={overlay}
          tool={tool}
          onPoint={(phase, uv, info) => MEASURE_TOOLS.includes(tool) && handle(phase, uv, info)}
          onStep={series.slices.length > 1 ? step : undefined}
          onWindow={(dx, dy) => current && !current.color && useViewer.getState().dragStackWindow(dx, dy)}
          resetKey={`${resetCount}|${series.id}`}
          label={series.description || series.modality}
        />
        {!current && !error && (
          <div className="absolute inset-0 flex items-center justify-center">
            <Spinner />
          </div>
        )}
        {error && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-amber-300">{error}</div>}
      </div>
      {series.slices.length > 1 && (
        <div className="flex items-center gap-3 border-t border-edge bg-panel px-3 py-1.5">
          <button type="button" className="icon-btn" onClick={() => useViewer.getState().set({ playing: !playing })} aria-label={t(playing ? 'viewer.pause' : 'viewer.play')}>
            {playing ? <Pause size={18} /> : <Play size={18} />}
          </button>
          <input type="range" className="min-w-0 flex-1" min={0} max={series.slices.length - 1} value={index} onChange={(e) => useViewer.getState().set({ frame: Number(e.target.value), playing: false })} aria-label={t('viewer.slice')} />
          <label className="hidden items-center gap-2 text-xs text-slate-400 sm:flex">
            <input type="range" min="1" max="60" value={fps} onChange={(e) => setFps(Number(e.target.value))} className="w-20" aria-label="fps" />
            <span className="w-12 tabular-nums">{fps} fps</span>
          </label>
        </div>
      )}
    </div>
  );
}

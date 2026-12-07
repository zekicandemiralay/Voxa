// Dental views: a curve through the teeth on an axial slice, the panoramic image
// unrolled along it, and cross-sections at right angles to it.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PencilLine, Wand2, Check, Trash2 } from 'lucide-react';
import useViewer from './viewerStore';
import SliceCanvas from './SliceCanvas';
import { useMeasure, MEASURE_TOOLS } from './useMeasure';
import { dot, label, measurement, orientationLabels } from './draw';
import { crossSection, panoramic, sampleCurve, suggestArch, teethLevel } from '../core/pano';
import { planeLabels } from '../core/volume';
import { histogram, percentile, renderGray } from '../core/window';
import { angleDeg, ellipseStats, formatMm } from '../core/measure';
import { thresholds } from './presets3d';

const HIT = 16; // pixels around a curve point that grab it
const SECTION_STEP = 2; // mm between neighbouring cross-sections

function paintGray(values, width, height, win, invert) {
  return (ctx) => {
    const image = ctx.createImageData(width, height);
    renderGray(values, width * height, win, invert, new Uint32Array(image.data.buffer));
    ctx.putImageData(image, 0, 0);
  };
}

// Measurements on a flat reconstructed image (panoramic or cross-section).
function useFlatMeasure(space, values, width, height, sx, sy) {
  const { t } = useTranslation();
  const tool = useViewer((s) => s.tool);
  const annotations = useViewer((s) => s.annotations);
  const textFor = (kind, points) => {
    if (kind === 'distance') return formatMm(Math.hypot((points[1][0] - points[0][0]) * sx, (points[1][1] - points[0][1]) * sy));
    if (kind === 'angle') {
      if (points.length < 3) return '';
      const mm = points.map(([u, v]) => [u * sx, v * sy, 0]);
      return `${angleDeg(mm[0], mm[1], mm[2]).toFixed(1)}°`;
    }
    if (kind === 'roi') {
      const stats = ellipseStats(values, width, height, points[0], points[1]);
      return stats ? `${t('viewer.mean')} ${stats.mean.toFixed(0)} ± ${stats.sd.toFixed(0)}` : '';
    }
    const [u, v] = points[0].map(Math.round);
    return u >= 0 && v >= 0 && u < width && v < height ? `${t('viewer.value')}: ${Math.round(values[v * width + u])}` : '';
  };
  const commit = useCallback((kind, points) => useViewer.getState().addAnnotation({ kind, space, points }), [space]);
  const { draft, handle } = useMeasure(tool, commit, space);
  const draw = (ctx, g) => {
    for (const item of annotations) {
      if (!item.del && item.space === space) measurement(ctx, item.kind, item.points.map(g.toScreen), textFor(item.kind, item.points));
    }
    const d = draft.current;
    if (d) measurement(ctx, d.kind, d.points.map(g.toScreen), textFor(d.kind, d.points), '#fde68a');
  };
  return { tool, handle, draw, measuring: MEASURE_TOOLS.includes(tool) };
}

function ArchPane({ points, slice, setSlice, onChange, drawing, thickness, curve, at, setAt }) {
  const { t } = useTranslation();
  const volume = useViewer((s) => s.volume);
  const win = useViewer((s) => s.window);
  const invert = useViewer((s) => s.invert);
  const resetCount = useViewer((s) => s.resetCount);
  const dragging = useRef(-1);
  const info = volume.planeInfo('axial');
  const buffer = useRef(null);

  const paint = useCallback(
    (ctx) => {
      if (!buffer.current) buffer.current = new Float32Array(info.width * info.height);
      const data = volume.extractSlice('axial', slice, { out: buffer.current }).data;
      paintGray(data, info.width, info.height, win, invert)(ctx);
    },
    [volume, slice, win, invert, info.width, info.height]
  );

  const nearest = (uv, geometry) => {
    const [x, y] = geometry.toScreen(uv);
    let best = -1;
    let bestDistance = HIT;
    points.forEach((p, i) => {
      const [px, py] = geometry.toScreen(p);
      const d = Math.hypot(px - x, py - y);
      if (d < bestDistance) {
        bestDistance = d;
        best = i;
      }
    });
    return best;
  };

  const onPoint = (phase, uv, event) => {
    const clamped = [Math.min(info.width - 1, Math.max(0, uv[0])), Math.min(info.height - 1, Math.max(0, uv[1]))];
    if (phase === 'down') {
      dragging.current = nearest(uv, event.geometry);
      if (dragging.current < 0) {
        if (drawing) {
          onChange([...points, clamped], false);
          dragging.current = points.length;
        } else if (curve.points.length) {
          // A tap on the curve moves the cross-sections there.
          const target = curve.points.reduce((best, p) => (Math.hypot(p.i - uv[0], p.j - uv[1]) < Math.hypot(best.i - uv[0], best.j - uv[1]) ? p : best));
          setAt(target.s);
        }
      }
    } else if (phase === 'move' && dragging.current >= 0) {
      onChange(points.map((p, i) => (i === dragging.current ? clamped : p)), false);
    } else if ((phase === 'up' || phase === 'cancel') && dragging.current >= 0) {
      dragging.current = -1;
      onChange(null, true);
    }
  };

  const overlay = (ctx, g) => {
    const [sx, sy] = volume.spacing;
    const line = (list, color, widthPx, dash = []) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = widthPx;
      ctx.setLineDash(dash);
      ctx.beginPath();
      list.forEach((p, i) => {
        const [x, y] = g.toScreen(p);
        if (i) ctx.lineTo(x, y);
        else ctx.moveTo(x, y);
      });
      ctx.stroke();
      ctx.setLineDash([]);
    };
    if (curve.points.length) {
      for (const side of [-1, 1]) {
        line(curve.points.map((p) => [p.i + (p.ni * side * thickness) / 2 / sx, p.j + (p.nj * side * thickness) / 2 / sy]), 'rgba(250,204,21,0.45)', 1, [4, 4]);
      }
      line(curve.points.map((p) => [p.i, p.j]), '#facc15', 2);
      const here = curve.points[Math.min(curve.points.length - 1, Math.round(at / curve.step))];
      line([[here.i - (here.ni * 15) / sx, here.j - (here.nj * 15) / sy], [here.i + (here.ni * 15) / sx, here.j + (here.nj * 15) / sy]], '#38bdf8', 2);
    }
    points.forEach((p) => dot(ctx, g.toScreen(p), '#facc15', 5));
    orientationLabels(ctx, g, planeLabels(volume, 'axial'));
    label(ctx, `${t('viewer.plane.axial')}  ${slice + 1}/${info.depth}`, 8, 12, { color: '#38bdf8' });
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="min-h-0 flex-1">
        <SliceCanvas
          width={info.width}
          height={info.height}
          sx={info.sx}
          sy={info.sy}
          paint={paint}
          paintKey={`${slice}|${win.center}|${win.width}|${invert}`}
          overlay={overlay}
          tool="navigate"
          grab={(uv, geometry) => drawing || nearest(uv, geometry) >= 0}
          onPoint={onPoint}
          onStep={(n) => setSlice(Math.min(info.depth - 1, Math.max(0, slice + n)))}
          onWindow={(dx, dy) => useViewer.getState().dragWindow(dx, dy)}
          resetKey={`${resetCount}`}
          label={t('viewer.arch')}
        />
      </div>
      <input type="range" className="slice-slider" min={0} max={info.depth - 1} value={slice} onChange={(e) => setSlice(Number(e.target.value))} aria-label={t('viewer.slice')} />
    </div>
  );
}

function PanoImage({ pano, win, onWindow, at, setAt, space }) {
  const { t } = useTranslation();
  const invert = useViewer((s) => s.invert);
  const resetCount = useViewer((s) => s.resetCount);
  const volume = useViewer((s) => s.volume);
  const measure = useFlatMeasure(space, pano.data, pano.width, pano.height, pano.sx, pano.sy);

  const overlay = (ctx, g) => {
    const x = g.toScreen([at / pano.sx, 0])[0];
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, g.top);
    ctx.lineTo(x, g.top + pano.height * g.scaleY);
    ctx.stroke();
    measure.draw(ctx, g);
    label(ctx, t('viewer.panoramic'), 8, 12, { color: '#facc15' });
    const sides = planeLabels(volume, 'axial');
    label(ctx, sides.left, 12, g.h / 2, { color: '#cbd5e1', align: 'center' });
    label(ctx, sides.right, g.w - 12, g.h / 2, { color: '#cbd5e1', align: 'center' });
  };

  const onPoint = (phase, uv, info) => {
    if (measure.measuring) measure.handle(phase, uv, info);
    else if (phase === 'down' || phase === 'move') {
      const u = Math.min(pano.width - 1, Math.max(0, uv[0]));
      setAt(u * pano.sx);
      // Keep the other views on the same spot.
      const point = pano.curve.points[Math.round(u)];
      const nz = volume.dims[2];
      const k = Math.min(nz - 1, Math.max(0, Math.round(nz - 1 - uv[1])));
      useViewer.getState().set({ cross: [Math.round(point.i), Math.round(point.j), k] });
    }
  };

  return (
    <SliceCanvas
      width={pano.width}
      height={pano.height}
      sx={pano.sx}
      sy={pano.sy}
      paint={paintGray(pano.data, pano.width, pano.height, win, invert)}
      paintKey={`${pano.key}|${win.center}|${win.width}|${invert}`}
      overlay={overlay}
      tool={measure.tool}
      onPoint={onPoint}
      onWindow={onWindow}
      resetKey={`${resetCount}`}
      label={t('viewer.panoramic')}
    />
  );
}

function Section({ curve, position, selected, space, onStep, onSelect }) {
  const volume = useViewer((s) => s.volume);
  const stats = useViewer((s) => s.stats);
  const win = useViewer((s) => s.window);
  const invert = useViewer((s) => s.invert);
  const resetCount = useViewer((s) => s.resetCount);
  const index = Math.min(curve.points.length - 1, Math.max(0, Math.round(position / curve.step)));
  const section = useMemo(() => crossSection(volume, curve.points[index], { fill: stats.min }), [volume, stats, curve, index]);
  const measure = useFlatMeasure(space, section.data, section.width, section.height, section.sx, section.sy);

  return (
    <div className={`h-full min-w-[150px] flex-1 border ${selected ? 'border-sky-400' : 'border-edge'}`} data-testid="cross-section">
      <SliceCanvas
        width={section.width}
        height={section.height}
        sx={section.sx}
        sy={section.sy}
        paint={paintGray(section.data, section.width, section.height, win, invert)}
        paintKey={`${index}|${curve.length}|${win.center}|${win.width}|${invert}`}
        overlay={(ctx, g) => {
          // Millimetre ruler, for judging bone height and width at a glance.
          ctx.strokeStyle = 'rgba(203,213,225,0.6)';
          ctx.lineWidth = 1;
          const top = g.toScreen([0, 0])[1];
          const left = Math.max(4, g.left);
          ctx.beginPath();
          for (let mm = 0; mm <= section.height * section.sy; mm += 5) {
            const y = top + (mm / section.sy) * g.scaleY;
            ctx.moveTo(left, y);
            ctx.lineTo(left + (mm % 10 === 0 ? 8 : 4), y);
          }
          ctx.stroke();
          measure.draw(ctx, g);
          label(ctx, `${position.toFixed(0)} mm`, g.w / 2, 12, { color: selected ? '#38bdf8' : '#cbd5e1', align: 'center' });
        }}
        tool={measure.tool}
        onPoint={(phase, uv, info) => {
          if (measure.measuring) measure.handle(phase, uv, info);
          else if (phase === 'down') onSelect(position);
        }}
        onStep={onStep}
        onWindow={(dx, dy) => useViewer.getState().dragWindow(dx, dy)}
        resetKey={`${resetCount}`}
      />
    </div>
  );
}

export default function PanoView() {
  const { t } = useTranslation();
  const volume = useViewer((s) => s.volume);
  const stats = useViewer((s) => s.stats);
  const seriesId = useViewer((s) => s.seriesId);
  const saved = useViewer((s) => s.arch);

  const initial = useMemo(() => {
    // A saved curve is only used for the scan it was drawn on.
    if (saved?.points?.length > 1 && saved.series === seriesId) return { points: saved.points, slice: saved.slice };
    const threshold = thresholds(volume.meta, stats).teeth;
    const slice = teethLevel(volume, threshold);
    return { points: suggestArch(volume, slice, threshold), slice };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [volume, stats, seriesId]);

  const [points, setPoints] = useState(initial.points);
  const [committed, setCommitted] = useState(initial.points);
  const [slice, setSlice] = useState(initial.slice);
  const [drawing, setDrawing] = useState(false);
  const [thickness, setThickness] = useState(10);
  const [mode, setMode] = useState('mean');
  const [at, setAt] = useState(null);
  const [chosenWindow, setChosenWindow] = useState(null); // set by dragging on the image
  const [archStamp, setArchStamp] = useState(saved?.u || 0);
  const latest = useRef(initial.points);

  useEffect(() => {
    setPoints(initial.points);
    setCommitted(initial.points);
    latest.current = initial.points;
    setSlice(initial.slice);
    setChosenWindow(null);
    setAt(null);
  }, [initial]);

  const save = (list, atSlice) => {
    setCommitted(list);
    if (list.length > 1) {
      useViewer.getState().setArch(list, atSlice, seriesId);
      setArchStamp(useViewer.getState().arch.u);
    }
  };

  const change = (list, done) => {
    if (list) {
      latest.current = list;
      setPoints(list);
    }
    // The images are rebuilt when the finger or mouse lets go, not on every movement.
    if (done) save(latest.current, slice);
  };

  const curve = useMemo(() => sampleCurve(points, volume.spacing), [points, volume]);
  const pano = useMemo(() => {
    if (committed.length < 2) return null;
    const result = panoramic(volume, committed, { thickness, mode, fill: stats.min });
    result.key = `${committed.flat().map(Math.round).join(',')}|${thickness}|${mode}`;
    return result;
  }, [volume, stats, committed, thickness, mode]);

  // The unrolled image averages across the jaw, so it needs its own window.
  const autoWindow = useMemo(() => {
    if (!pano?.width) return null;
    const h = histogram(pano.data);
    const low = percentile(h, 2);
    const high = percentile(h, 99.5);
    return { center: (low + high) / 2, width: Math.max(1, high - low) };
  }, [pano]);
  const panoWindow = chosenWindow || autoWindow;

  const position = Math.min(Math.max(0, at ?? curve.length / 2), curve.length);
  const centre = Math.round(position);
  const sections = [-2, -1, 0, 1, 2].map((k) => centre + k * SECTION_STEP).filter((s) => s >= 0 && s <= curve.length);
  const step = (n) => setAt(Math.min(curve.length, Math.max(0, centre + n)));

  const dragPano = (dx, dy) =>
    setChosenWindow((chosen) => {
      const w = chosen || autoWindow;
      const unit = Math.max(1e-3, w.width / 500);
      return { center: w.center + dy * unit, width: Math.max(unit, w.width + dx * unit) };
    });

  const redraw = () => {
    if (drawing) {
      setDrawing(false);
      if (points.length > 1) save(points, slice);
      else {
        latest.current = committed;
        setPoints(committed);
      }
    } else {
      setDrawing(true);
      latest.current = [];
      setPoints([]);
    }
  };

  const auto = () => {
    const list = suggestArch(volume, slice, thresholds(volume.meta, stats).teeth);
    setDrawing(false);
    latest.current = list;
    setPoints(list);
    setChosenWindow(null);
    save(list, slice);
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="pano">
      <div className="flex flex-wrap items-center gap-2 border-b border-edge bg-panel px-2 py-1.5 text-xs text-slate-300">
        <button type="button" className="chip" onClick={auto}>
          <Wand2 size={14} /> {t('viewer.autoArch')}
        </button>
        <button type="button" className={`chip ${drawing ? 'chip-on' : ''}`} onClick={redraw}>
          {drawing ? <Check size={14} /> : <PencilLine size={14} />} {t(drawing ? 'viewer.finishArch' : 'viewer.drawArch')}
        </button>
        {drawing && points.length > 0 && (
          <button
            type="button"
            className="chip"
            onClick={() => {
              latest.current = points.slice(0, -1);
              setPoints(latest.current);
            }}
          >
            <Trash2 size={14} /> {t('viewer.removePoint')}
          </button>
        )}
        <label className="flex items-center gap-2">
          {t('viewer.thickness')}
          <input type="range" min="1" max="30" value={thickness} onChange={(e) => setThickness(Number(e.target.value))} className="w-24" />
          <span className="w-10 tabular-nums">{thickness} mm</span>
        </label>
        <select className="field-sm" value={mode} onChange={(e) => {
            setMode(e.target.value);
            setChosenWindow(null);
          }} aria-label={t('viewer.projection')}>
          <option value="mean">{t('viewer.slabMode.mean')}</option>
          <option value="max">{t('viewer.slabMode.max')}</option>
        </select>
        {drawing && <span className="text-amber-300">{t('viewer.drawHint')}</span>}
      </div>

      <div className="grid min-h-0 flex-[3] grid-cols-1 grid-rows-2 gap-px bg-edge md:grid-cols-[2fr_3fr] md:grid-rows-1">
        <div className="min-h-0 min-w-0 bg-black">
          <ArchPane points={points} slice={slice} setSlice={setSlice} onChange={change} drawing={drawing} thickness={thickness} curve={curve} at={position} setAt={setAt} />
        </div>
        <div className="min-h-0 min-w-0 bg-black" data-testid="pano-image">
          {pano?.width && panoWindow ? (
            <PanoImage pano={pano} win={panoWindow} onWindow={dragPano} at={Math.min(position, pano.curve.length)} setAt={setAt} space={`pano:${seriesId}:${archStamp}:${mode}`} />
          ) : (
            <p className="flex h-full items-center justify-center p-4 text-center text-sm text-slate-400">{t('viewer.drawHint')}</p>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-[2] gap-px overflow-x-auto border-t border-edge bg-edge">
        {curve.points.length > 0 &&
          sections.map((s) => (
            <Section key={s} curve={curve} position={s} selected={s === centre} space={`cross:${seriesId}:${archStamp}:${s}`} onStep={step} onSelect={setAt} />
          ))}
      </div>
      <input type="range" className="slice-slider" min={0} max={Math.floor(curve.length)} value={centre} onChange={(e) => setAt(Number(e.target.value))} aria-label={t('viewer.crossSection')} disabled={!curve.points.length} />
    </div>
  );
}

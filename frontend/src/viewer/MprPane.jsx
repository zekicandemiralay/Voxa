// One of the three slice planes through a volume.
import { useCallback, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import useViewer from './viewerStore';
import SliceCanvas from './SliceCanvas';
import { useMeasure, MEASURE_TOOLS } from './useMeasure';
import { label, measurement, orientationLabels, dot, PLANE_COLORS } from './draw';
import { planeLabels } from '../core/volume';
import { renderGray } from '../core/window';
import { angleDeg, ellipseStats, formatMm } from '../core/measure';
import { distance } from '../core/vec';
import { intersectPlane, transformPositions } from '../core/mesh';
import { shownTeeth } from './toothAi';

const AXIS = { axial: 2, coronal: 1, sagittal: 0 };
// The two other planes show up as lines in this one: [vertical line, horizontal line].
const CROSS_LINES = { axial: ['sagittal', 'coronal'], coronal: ['sagittal', 'axial'], sagittal: ['coronal', 'axial'] };

const transformed = new WeakMap(); // mesh positions -> { key, positions }

function meshInWorld(positions, matrix) {
  const key = matrix.join(',');
  const cached = transformed.get(positions);
  if (cached?.key === key) return cached.positions;
  const moved = transformPositions(positions, matrix);
  transformed.set(positions, { key, positions: moved });
  return moved;
}

/**
 * `onPick(worldPoint)` replaces the normal behaviour (used while aligning a scan).
 * `preview` = { path, positions, matrix, color }: a placing not yet saved, outlined.
 */
export default function MprPane({ plane, onDouble, onPick, markers, preview }) {
  const { t } = useTranslation();
  const volume = useViewer((s) => s.volume);
  const cross = useViewer((s) => s.cross);
  const win = useViewer((s) => s.window);
  const invert = useViewer((s) => s.invert);
  const slab = useViewer((s) => s.slab);
  const slabMode = useViewer((s) => s.slabMode);
  const showCross = useViewer((s) => s.showCross);
  const storeTool = useViewer((s) => s.tool);
  const resetCount = useViewer((s) => s.resetCount);
  const annotations = useViewer((s) => s.annotations);
  const meshes = useViewer((s) => s.meshes);
  const transforms = useViewer((s) => s.transforms);
  const seriesId = useViewer((s) => s.seriesId);
  const toothAi = useViewer((s) => s.toothAi);
  const toothAiView = useViewer((s) => s.toothAiView);
  const toothAiHidden = useViewer((s) => s.toothAiHidden);
  const tool = onPick ? 'navigate' : storeTool;

  const info = volume.planeInfo(plane);
  const [u0, v0, sliceAt] = volume.voxelToSlice(plane, cross);
  const index = Math.min(info.depth - 1, Math.max(0, Math.round(sliceAt)));
  const slabSlices = slab > 0 ? Math.max(1, Math.round(slab / info.step)) : 1;
  const buffer = useRef(null);
  const values = useRef(null);
  const contourCache = useRef(new Map());
  const space = `vol:${seriesId}`;

  const paint = useCallback(
    (ctx) => {
      if (!buffer.current || buffer.current.length < info.width * info.height) buffer.current = new Float32Array(info.width * info.height);
      const slice = volume.extractSlice(plane, index, { slab: slabSlices, mode: slabMode, out: buffer.current });
      values.current = slice.data;
      const image = ctx.createImageData(info.width, info.height);
      renderGray(slice.data, info.width * info.height, win, invert, new Uint32Array(image.data.buffer));
      ctx.putImageData(image, 0, 0);
    },
    [volume, plane, index, slabSlices, slabMode, win, invert, info.width, info.height]
  );
  const paintKey = `${seriesId}|${plane}|${index}|${slabSlices}|${slabMode}|${win.center}|${win.width}|${invert}`;

  const toWorld = useCallback((u, v) => volume.voxelToWorld(volume.sliceToVoxel(plane, u, v, index)), [volume, plane, index]);

  const textFor = useCallback(
    (kind, uvs, world) => {
      if (kind === 'distance') return formatMm(distance(world[0], world[1]));
      if (kind === 'angle') return world.length === 3 ? `${angleDeg(world[0], world[1], world[2]).toFixed(1)}°` : '';
      if (kind === 'roi') {
        const stats = values.current && ellipseStats(values.current, info.width, info.height, uvs[0], uvs[1]);
        if (!stats) return '';
        const mm2 = (Math.PI * Math.abs(uvs[1][0] - uvs[0][0]) * info.sx * Math.abs(uvs[1][1] - uvs[0][1]) * info.sy) / 4;
        return [`${mm2.toFixed(1)} mm²`, `${t('viewer.mean')} ${stats.mean.toFixed(0)} ± ${stats.sd.toFixed(0)}`];
      }
      const [u, v] = uvs[0].map(Math.round);
      if (u < 0 || v < 0 || u >= info.width || v >= info.height) return '';
      return `${t('viewer.value')}: ${Math.round(values.current?.[v * info.width + u] ?? 0)}`;
    },
    [info.width, info.height, info.sx, info.sy, t]
  );

  const commit = useCallback(
    (kind, uvs) => {
      useViewer.getState().addAnnotation({ kind, space, plane, slice: index, points: uvs.map(([u, v]) => toWorld(u, v)) });
    },
    [space, plane, index, toWorld]
  );
  const { draft, handle } = useMeasure(tool, commit, `${plane}|${index}`);

  const onPoint = (phase, uv, event) => {
    if (!onPick && MEASURE_TOOLS.includes(tool)) {
      handle(phase, uv, event);
      return;
    }
    const inside = uv[0] >= -0.5 && uv[1] >= -0.5 && uv[0] <= info.width - 0.5 && uv[1] <= info.height - 0.5;
    if (onPick) {
      if (phase === 'up' && inside) onPick(toWorld(uv[0], uv[1]));
      return;
    }
    if (phase !== 'down' && phase !== 'move') return;
    const u = Math.min(info.width - 1, Math.max(0, uv[0]));
    const v = Math.min(info.height - 1, Math.max(0, uv[1]));
    useViewer.getState().set({ cross: volume.sliceToVoxel(plane, Math.round(u), Math.round(v), index) });
  };

  // The outline of each tooth of the optional tooth finder, to check it against the scan.
  const teeth = useMemo(
    () => (onPick ? [] : shownTeeth(useViewer.getState())),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [!onPick, toothAi, toothAiView, toothAiHidden, seriesId]
  );

  // Where each aligned scan, and each tooth, cuts this slice.
  const contours = useMemo(() => {
    const axis = AXIS[plane];
    const normal = volume._inverse[axis];
    const offset = index + normal[0] * volume.origin[0] + normal[1] * volume.origin[1] + normal[2] * volume.origin[2];
    const out = [];
    const outline = (key, positions, color) => {
      let segments = contourCache.current.get(key);
      if (!segments) {
        const cut = intersectPlane(positions(), normal, offset);
        segments = new Float32Array((cut.length / 3) * 2);
        for (let i = 0, o = 0; i < cut.length; i += 3) {
          const [u, v] = volume.voxelToSlice(plane, volume.worldToVoxel([cut[i], cut[i + 1], cut[i + 2]]));
          segments[o++] = u;
          segments[o++] = v;
        }
        if (contourCache.current.size > 300) contourCache.current.clear();
        contourCache.current.set(key, segments);
      }
      out.push({ color, segments });
    };
    for (const [path, mesh] of Object.entries(meshes)) {
      const matrix = transforms[path]?.matrix;
      if (path === preview?.path || !matrix || !mesh.visible || !mesh.positions) continue;
      outline(`${path}|${plane}|${index}|${matrix.join(',')}`, () => meshInWorld(mesh.positions, matrix), mesh.lineColor || mesh.color);
    }
    if (preview) outline(`preview:${preview.path}|${plane}|${index}|${preview.matrix.join(',')}`, () => meshInWorld(preview.positions, preview.matrix), preview.color);
    for (const item of teeth) outline(`${seriesId}|${item.key}|${item.positions.length}|${plane}|${index}`, () => item.positions, item.color);
    return out;
  }, [volume, plane, index, meshes, transforms, teeth, seriesId, preview]);

  const overlay = (ctx, g) => {
    for (const { color, segments } of contours) {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < segments.length; i += 4) {
        const a = g.toScreen([segments[i], segments[i + 1]]);
        const b = g.toScreen([segments[i + 2], segments[i + 3]]);
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
      }
      ctx.stroke();
    }

    if (showCross && !onPick) {
      const [x, y] = g.toScreen([u0, v0]);
      const [vertical, horizontal] = CROSS_LINES[plane];
      const gap = 10;
      ctx.lineWidth = 1;
      ctx.globalAlpha = 0.8;
      ctx.strokeStyle = PLANE_COLORS[vertical];
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, y - gap);
      ctx.moveTo(x, y + gap);
      ctx.lineTo(x, g.h);
      ctx.stroke();
      ctx.strokeStyle = PLANE_COLORS[horizontal];
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(x - gap, y);
      ctx.moveTo(x + gap, y);
      ctx.lineTo(g.w, y);
      ctx.stroke();
      ctx.globalAlpha = 1;
    }

    const axis = AXIS[plane];
    for (const item of annotations) {
      if (item.del || item.space !== space || item.plane !== plane || Math.abs(item.slice - index) > 0.5) continue;
      const uvs = item.points.map((p) => volume.voxelToSlice(plane, volume.worldToVoxel(p)).slice(0, 2));
      measurement(ctx, item.kind, uvs.map(g.toScreen), textFor(item.kind, uvs, item.points));
    }
    const d = draft.current;
    if (d) {
      const world = d.points.map(([u, v]) => toWorld(u, v));
      measurement(ctx, d.kind, d.points.map(g.toScreen), textFor(d.kind, d.points, d.kind === 'angle' && d.points.length < 3 ? [] : world), '#fde68a');
    }

    for (const marker of markers || []) {
      const slice = volume.voxelToSlice(plane, volume.worldToVoxel(marker.point));
      if (Math.abs(slice[2] - index) > 2.5) continue;
      const at = g.toScreen(slice);
      dot(ctx, at, marker.color, 5);
      label(ctx, marker.label, at[0] + 8, at[1], { color: marker.color });
    }

    orientationLabels(ctx, g, planeLabels(volume, plane));
    const position = volume.voxelToWorld(volume.sliceToVoxel(plane, (info.width - 1) / 2, (info.height - 1) / 2, index))[axis];
    label(ctx, `${t(`viewer.plane.${plane}`)}  ${index + 1}/${info.depth}`, 8, 12, { color: PLANE_COLORS[plane] });
    label(ctx, `${position.toFixed(1)} mm${slabSlices > 1 ? ` · ${t(`viewer.slabMode.${slabMode}`)} ${slab} mm` : ''}`, 8, 32, { color: '#cbd5e1' });
    label(ctx, `W ${Math.round(win.width)}  L ${Math.round(win.center)}`, g.w - 8, 12, { color: '#cbd5e1', align: 'right' });
  };

  return (
    <div className="flex h-full min-h-0 w-full flex-col" data-plane={plane} data-slice={index}>
      <div className="min-h-0 flex-1">
        <SliceCanvas
          width={info.width}
          height={info.height}
          sx={info.sx}
          sy={info.sy}
          paint={paint}
          paintKey={paintKey}
          overlay={overlay}
          tool={tool}
          onPoint={onPoint}
          onStep={(n) => useViewer.getState().stepSlice(plane, n)}
          onWindow={(dx, dy) => useViewer.getState().dragWindow(dx, dy)}
          onDouble={onDouble}
          resetKey={`${resetCount}|${seriesId}`}
          label={t(`viewer.plane.${plane}`)}
        />
      </div>
      <input
        type="range"
        className="slice-slider"
        min={0}
        max={info.depth - 1}
        value={index}
        onChange={(e) => useViewer.getState().setSlice(plane, Number(e.target.value))}
        aria-label={`${t(`viewer.plane.${plane}`)} ${t('viewer.slice')}`}
        style={{ accentColor: PLANE_COLORS[plane] }}
      />
    </div>
  );
}

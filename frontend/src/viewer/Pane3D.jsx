// The 3D view: the scan rendered as a volume, surface scans, or both.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Camera, Scissors, Rotate3d, X } from 'lucide-react';
import useViewer from './viewerStore';
import useSettings from '../store/settingsStore';
import { createScene } from './scene3d';
import { presetsFor3d, rendering } from './presets3d';
import JawControls from './JawControls';
import ToothAiControls from './ToothAiControls';
import { shownTeeth } from './toothAi';
import { currentCompare } from './compare';
import DragHandle from './DragHandle';
import { drawnParts } from './jaws';
import { Spinner, Menu, MenuItem, toast } from '../components/ui';
import { saveBlob, safeName } from '../lib/saveFile';
import { isTouchDevice } from '../lib/platform';
import { angleDeg, formatMm } from '../core/measure';
import { distance } from '../core/vec';
import { zoomKey } from '../core/navigate';

const VIEW_NAMES = ['front', 'back', 'left', 'right', 'top', 'bottom'];
const TAP_MOVE = 6;

/**
 * @param showVolume   ray-cast the loaded scan
 * @param meshPaths    which STL files to draw
 * @param placed       apply the saved alignment to the meshes
 * @param onPick       (worldPoint, hit) replaces measuring (used while aligning)
 * @param markers      [{ point, color, label }]
 * @param colors       { [path]: RGB bytes per corner } drawn instead of the single colour
 * @param shapes       { [path]: positions } drawn instead of the whole file (parts left out)
 * @param solo         show only this mesh for the moment
 * @param labels       [{ id, point, text, active, onClick, normal? }] tags that follow the model
 * @param lines        [{ id, points, color, strong, normal? }] drawn over the model
 *                     (with `normal`, a tag or line is left out while that direction faces away)
 * @param handles      [{ id, point, path, label, onMove(point), onEnd(moved) }] points that can
 *                     be dragged over the mesh `path`
 * @param look         { from, up, focus?, at }: look from a direction; { fit, at }: frame
 *                     everything again (each new `at` once)
 * @param extra        more controls for the top right corner
 */
export default function Pane3D({ showVolume = false, meshPaths = [], placed = true, onPick, markers, onDouble, toolbar = true, space, only, renderOverride, colors, shapes, solo, labels, lines, handles, look, extra }) {
  const { t } = useTranslation();
  const holder = useRef(null);
  const scene = useRef(null);
  const [failed, setFailed] = useState(false);
  const [preparing, setPreparing] = useState(!!showVolume);
  const [factor, setFactor] = useState(1);
  const [clipping, setClipping] = useState(false);
  const [, setFrame] = useState(0);
  const [pending, setPending] = useState([]); // points of a measurement being placed
  const placing = useRef([]);
  const setPlacing = useCallback((points) => {
    placing.current = points;
    setPending(points);
  }, []);

  const volume = useViewer((s) => s.volume);
  const stats = useViewer((s) => s.stats);
  const seriesId = useViewer((s) => s.seriesId);
  const meshes = useViewer((s) => s.meshes);
  const transforms = useViewer((s) => s.transforms);
  const storeRender = useViewer((s) => s.render);
  const render = renderOverride || storeRender;
  const renderRef = useRef(render);
  renderRef.current = render;
  const annotations = useViewer((s) => s.annotations);
  const resetCount = useViewer((s) => s.resetCount);
  const separation = useViewer((s) => (s.jaws?.seriesId === s.seriesId ? s.jaws?.result : null));
  // The teeth of the optional tooth finder: alone, over the scan, or not drawn.
  const toothAi = useViewer((s) => s.toothAi);
  const toothAiView = useViewer((s) => s.toothAiView);
  const toothAiHidden = useViewer((s) => s.toothAiHidden);
  const toothAiNumbers = useViewer((s) => s.toothAiNumbers);
  const toothAiThrough = useViewer((s) => s.toothAiThrough);
  // Placed scans coloured by their distance from those teeth, while that panel is open.
  const found = useViewer(currentCompare);
  const leftPanel = useViewer((s) => s.leftPanel);
  const compare = showVolume && !onPick && leftPanel === 'toothAi' && found?.status === 'done' ? found : null;
  const teeth = useMemo(
    () => (showVolume && !onPick && !compare ? shownTeeth(useViewer.getState()) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [showVolume, !onPick, !compare, toothAi, toothAiView, toothAiHidden, seriesId]
  );
  const teethAlone = showVolume && !onPick && !compare && toothAiView === 'teeth' && toothAi?.seriesId === seriesId && !!toothAi?.list;
  const comparedJaw = compare ? (compare.results.find((r) => r.path === compare.shown) || compare.results[0]) : null;
  // The numbers written over what is on screen.
  const numbered = useMemo(() => {
    if (!comparedJaw) return teeth.filter((item) => item.kind === 'tooth');
    const judged = new Set(comparedJaw.teeth.map((tooth) => tooth.fdi));
    return (toothAi?.list || []).filter((item) => item.kind === 'tooth' && judged.has(item.fdi));
  }, [teeth, comparedJaw, toothAi]);
  // With the teeth drawn over the scan, the number of a tooth that the scan hides is left off.
  const toCheck = useRef([]);
  const behindScan = useRef(new Set());
  toCheck.current = showVolume && !onPick && !compare && !teethAlone && !toothAiThrough ? numbered.map((item) => ({ key: item.key, path: `tooth-ai:${item.key}`, point: item.label })) : [];
  const jawShow = useViewer((s) => s.jawShow);
  const jawColors = useViewer((s) => s.jawColors);
  const storeTool = useViewer((s) => s.tool);
  const title = useViewer((s) => s.record?.title);
  const quality = useSettings((s) => s.quality3d);
  const tool = onPick ? 'navigate' : storeTool;
  const spaceId = space || (showVolume ? `3d:${seriesId}` : `3d:mesh:${meshPaths.join('|')}`);
  const measuring = tool === 'distance' || tool === 'angle';

  const list = useMemo(
    () => [
      ...meshPaths
        .filter((path) => meshes[path]?.positions && (!showVolume || transforms[path]?.matrix))
        .map((path) => ({
          path,
          ...meshes[path],
          ...(shapes?.[path] ? { positions: shapes[path] } : {}),
          matrix: placed ? transforms[path]?.matrix : null,
          colors: colors?.[path],
          ...(solo ? { visible: path === solo } : {}),
          ...(comparedJaw ? { visible: path === comparedJaw.path, opacity: 1, colors: path === comparedJaw.path ? comparedJaw.colors : null } : {}),
        })),
      // Over the scan they hide behind whatever of it is nearer, unless asked to show through.
      ...teeth.map((item) => ({ path: `tooth-ai:${item.key}`, positions: item.positions, color: item.color, onTop: !teethAlone && toothAiThrough })),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [meshPaths.join('\n'), meshes, transforms, placed, showVolume, colors, shapes, solo, teeth, teethAlone, comparedJaw, toothAiThrough]
  );
  const loadingMeshes = meshPaths.some((path) => !meshes[path]);

  useEffect(() => {
    let api;
    try {
      api = createScene(holder.current, { touch: isTouchDevice() });
    } catch (err) {
      console.error(err);
      setFailed(true);
      return undefined;
    }
    scene.current = api;
    holder.current.voxaScene = api; // lets the end-to-end test aim at real anatomy
    // Which numbers the scan hides takes a moment to work out: not after every frame of a
    // turn, but a little after each one, and the labels follow when the answer changes.
    let timer = 0;
    let last = 0;
    const refresh = () => {
      timer = 0;
      if (api.isMoving()) {
        timer = setTimeout(refresh, 200); // after the turn, so that it stays smooth
        return;
      }
      last = performance.now();
      const next = toCheck.current.length ? api.hiddenBehindScan(toCheck.current) : new Set();
      const now = behindScan.current;
      if (next.size === now.size && [...next].every((key) => now.has(key))) return;
      behindScan.current = next;
      setFrame((n) => (n + 1) % 1_000_000);
    };
    api.onRender = () => {
      setFrame((n) => (n + 1) % 1_000_000);
      if (!timer && (toCheck.current.length || behindScan.current.size)) timer = setTimeout(refresh, Math.max(20, 150 - (performance.now() - last)));
    };
    const lost = (e) => {
      e.preventDefault();
      setFailed(true);
    };
    api.element.addEventListener('webglcontextlost', lost);
    return () => {
      clearTimeout(timer);
      api.element.removeEventListener('webglcontextlost', lost);
      scene.current = null;
      api.dispose();
    };
  }, []);

  // Preparing the volume takes a moment for large scans; show that first.
  useEffect(() => {
    const api = scene.current;
    if (!api || !showVolume || !volume) {
      api?.clearVolume();
      setPreparing(false);
      return undefined;
    }
    setPreparing(true);
    const timer = setTimeout(() => {
      try {
        setFactor(api.setVolume(volume, { low: stats.min, high: stats.max, quality }));
        api.setRendering(rendering(volume.meta, stats, renderRef.current));
      } catch (err) {
        console.error(err);
        setFailed(true);
      }
      setPreparing(false);
    }, 40);
    return () => clearTimeout(timer);
  }, [volume, stats, showVolume, quality]);

  useEffect(() => {
    if (scene.current && showVolume && volume) scene.current.setRendering({ ...rendering(volume.meta, stats, render), ...(teethAlone || comparedJaw ? { visible: false } : {}) });
  }, [render, volume, stats, showVolume, preparing, teethAlone, comparedJaw]);

  useEffect(() => {
    if (scene.current && showVolume) scene.current.setParts(separation || null, drawnParts(jawShow, jawColors));
  }, [separation, jawShow, jawColors, showVolume, volume, preparing]);

  useEffect(() => {
    scene.current?.setMeshes(list);
  }, [list]);

  // Teeth on their own are framed on their own; the scan again when it comes back. A
  // compared scan is turned to show its biting side.
  const alone = comparedJaw ? comparedJaw.path : teethAlone ? 'teeth' : '';
  const framed = useRef('');
  useEffect(() => {
    if (!scene.current || framed.current === alone || preparing) return;
    const compared = framed.current && framed.current !== 'teeth';
    framed.current = alone;
    if (comparedJaw) scene.current.setView(comparedJaw.jaw === 'upper' ? 'bottom' : 'top');
    else if (compared) scene.current.setView('front');
    else scene.current.refit();
  }, [alone, list, preparing]); // eslint-disable-line react-hooks/exhaustive-deps

  // After the effect above, so the framing takes in what is now visible.
  useEffect(() => {
    if (!look) return;
    if (look.fit) scene.current?.refit();
    else scene.current?.lookFrom(look.from, look.up, look.focus);
  }, [look?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  const done = annotations.filter((a) => !a.del && a.space === spaceId);

  useEffect(() => {
    const all = [
      ...(markers || []),
      ...pending.map((point, i) => ({ point, color: '#fde68a', label: String(i + 1) })),
    ];
    scene.current?.setMarkers(all);
  }, [markers, pending]);

  useEffect(() => setPlacing([]), [tool, spaceId, setPlacing]);

  // "Reset" puts the view back as it started. Measurements are the person's notes,
  // not part of the view: they stay, and have their own delete buttons.
  const seenReset = useRef(resetCount);
  useEffect(() => {
    if (seenReset.current === resetCount) return;
    seenReset.current = resetCount;
    setPlacing([]);
    setClipping(false);
    scene.current?.reset();
    if (showVolume) {
      const state = useViewer.getState();
      state.set({ render: { ...state.render, shift: 0, density: undefined, clip: [[0, 1], [0, 1], [0, 1]] }, jawShow: { upper: true, lower: true, other: true }, toothAiHidden: {} });
    }
  }, [resetCount, showVolume, setPlacing]);

  // A tap (not a drag) picks a point on whatever surface is under it.
  useEffect(() => {
    const api = scene.current;
    if (!api) return undefined;
    let start = null;
    let touches = 0;
    const down = (e) => {
      touches++;
      start = touches === 1 && e.button === 0 ? [e.clientX, e.clientY] : null;
    };
    const up = (e) => {
      touches = Math.max(0, touches - 1);
      const from = start;
      start = null; // a later release elsewhere (a button) must not count as a tap
      if (!from || Math.hypot(e.clientX - from[0], e.clientY - from[1]) > TAP_MOVE) return;
      if (!onPick && !measuring) return;
      const hit = api.pick(e.clientX, e.clientY, { only });
      if (!hit) return;
      if (onPick) {
        onPick(hit.point, hit);
        return;
      }
      const next = [...placing.current, hit.point];
      if (next.length < (tool === 'angle' ? 3 : 2)) {
        setPlacing(next);
        return;
      }
      setPlacing([]);
      useViewer.getState().addAnnotation({ kind: tool, space: spaceId, points: next });
    };
    const el = api.element;
    // Capture phase: the rotate controls take the pointer for themselves.
    el.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    return () => {
      el.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
    };
  }, [onPick, measuring, tool, spaceId, only, setPlacing]);

  // + and - zoom, in the view under the pointer (or the only one on screen).
  useEffect(() => {
    const onKey = (e) => {
      const factor = zoomKey(e.key);
      const api = scene.current;
      if (factor === 1 || !api || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || document.querySelector('[role=dialog]')) return;
      const inGrid = !!api.element.closest('[data-pane]');
      if (!api.element.offsetParent || !(api.element.matches(':hover') || !inGrid || useViewer.getState().layout === '3d')) return;
      api.zoomBy(factor);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const snapshot = useCallback(async () => {
    const blob = await scene.current?.snapshot();
    if (!blob) return;
    try {
      await saveBlob(blob, `${safeName(title || 'voxa')}-3d.png`);
    } catch (err) {
      console.error(err);
      toast(t('viewer.saveFailed'), { error: true });
    }
  }, [title, t]);

  const set = (patch) => useViewer.getState().set({ render: { ...useViewer.getState().render, ...patch } });
  const presets = volume ? presetsFor3d(volume.meta) : [];

  const api = scene.current;
  const axes = api?.axesOnScreen();
  const towards = (item) => !item.normal || api.facing(item.normal) > -0.3;
  const projected = api
    ? done.map((item) => ({ item, points: item.points.map((p) => api.project(p)) }))
    : [];

  return (
    <div className="relative h-full min-h-0 w-full overflow-hidden bg-[#05080f]" data-testid="pane3d" data-ready={!preparing && !failed && !loadingMeshes}>
      <div ref={holder} className="absolute inset-0" onDoubleClick={measuring || onPick ? undefined : onDouble} />

      <svg className="pointer-events-none absolute inset-0 h-full w-full">
        {api &&
          lines?.filter(towards).map((line) => {
            const ends = line.points.map((p) => api.project(p));
            return (
              <g key={line.id}>
                <polyline points={ends.map((p) => p.join(',')).join(' ')} fill="none" stroke="#000" strokeWidth={line.strong ? 5 : 3} opacity="0.6" />
                <polyline points={ends.map((p) => p.join(',')).join(' ')} fill="none" stroke={line.color} strokeWidth={line.strong ? 2.5 : 1.25} />
                {ends.map((p, i) => (
                  <circle key={i} cx={p[0]} cy={p[1]} r={line.strong ? 4.5 : 2} fill={line.color} stroke="#000" />
                ))}
              </g>
            );
          })}
        {projected.map(({ item, points }) => (
          <g key={item.id}>
            <polyline points={points.map((p) => p.join(',')).join(' ')} fill="none" stroke="#facc15" strokeWidth="1.5" />
            {points.map((p, i) => (
              <circle key={i} cx={p[0]} cy={p[1]} r="3.5" fill="#facc15" stroke="#000" />
            ))}
          </g>
        ))}
      </svg>

      {projected.map(({ item, points }) => {
        const at = points[item.kind === 'angle' ? 1 : points.length - 1];
        return (
          <div key={item.id} className="pointer-events-none absolute flex items-center gap-1 whitespace-nowrap rounded-md bg-black/70 py-0.5 pl-1.5 pr-0.5 text-xs text-yellow-300" style={{ left: at[0] + 8, top: at[1] + 6 }} data-testid="measurement-label">
            {item.kind === 'angle' ? `${angleDeg(...item.points).toFixed(1)}°` : formatMm(distance(item.points[0], item.points[1]))}
            {!onPick && (
              <button type="button" className="pointer-events-auto inline-flex h-6 w-6 items-center justify-center rounded text-slate-300 hover:bg-white/15 hover:text-red-400" onClick={() => useViewer.getState().removeAnnotation(item.id)} aria-label={t('viewer.deleteMeasurement')} title={t('viewer.deleteMeasurement')}>
                <X size={14} />
              </button>
            )}
          </div>
        );
      })}

      {api &&
        toothAiNumbers &&
        numbered
          .filter((item) => !toCheck.current.length || !behindScan.current.has(item.key))
          .map((item) => {
            const [x, y] = api.project(item.label);
            return (
              <span key={item.key} className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-md border border-black/60 bg-black/65 px-1 text-[10px] font-bold leading-4 text-white" style={{ left: x, top: y }} data-testid={`ai-label-${item.key}`}>
                {item.key}
              </span>
            );
          })}

      {api &&
        labels?.filter(towards).map((label) => {
          const [x, y] = api.project(label.point);
          return (
            <button
              key={label.id}
              type="button"
              className={`absolute -translate-x-1/2 -translate-y-1/2 rounded-md border px-1 text-[10px] font-bold leading-4 ${label.active ? 'border-white bg-white text-black' : 'border-black/60 bg-black/65 text-white'} ${onPick || measuring ? 'pointer-events-none opacity-60' : ''}`}
              style={{ left: x, top: y }}
              onClick={label.onClick}
              data-testid={`tooth-label-${label.text}`}
            >
              {label.text}
            </button>
          );
        })}

      {/* After the tags, so that an end under a tag can still be taken hold of. */}
      {api && !measuring && handles?.map((handle) => <DragHandle key={handle.id} api={api} handle={handle} />)}

      {axes && showVolume && (
        <svg className="pointer-events-none absolute bottom-2 left-2" width="72" height="72" viewBox="-36 -36 72 72">
          {[
            ['L', 'R', 0, '#f87171'],
            ['P', 'A', 1, '#4ade80'],
            ['S', 'I', 2, '#38bdf8'],
          ].map(([plus, minus, i, color]) =>
            [
              [plus, 1],
              [minus, -1],
            ].map(([letter, sign]) => (
              <g key={letter} opacity={axes[i][2] * sign > -0.3 ? 1 : 0.4}>
                <line x1="0" y1="0" x2={axes[i][0] * sign * 22} y2={axes[i][1] * sign * 22} stroke={color} strokeWidth="1.5" />
                <text x={axes[i][0] * sign * 29} y={axes[i][1] * sign * 29} fill={color} fontSize="11" textAnchor="middle" dominantBaseline="middle">
                  {letter}
                </text>
              </g>
            ))
          )}
        </svg>
      )}

      {toolbar && !failed && (
        <div className="absolute right-2 top-2 flex flex-col items-end gap-1.5">
          {showVolume && volume && !teethAlone && (
            <select className="field-sm" value={render.preset} onChange={(e) => set({ preset: e.target.value, shift: 0 })} aria-label={t('viewer.render')}>
              {presets.map((id) => (
                <option key={id} value={id}>
                  {t(`viewer.preset3d.${id}`)}
                </option>
              ))}
            </select>
          )}
          {extra}
          <div className="flex gap-1.5">
            <Menu
              button={(toggle) => (
                <button type="button" className="chip" onClick={toggle} title={t('viewer.views')} aria-label={t('viewer.views')}>
                  <Rotate3d size={16} />
                </button>
              )}
            >
              {(close) =>
                VIEW_NAMES.map((name) => (
                  <MenuItem
                    key={name}
                    onClick={() => {
                      close();
                      api?.setView(name);
                    }}
                  >
                    {t(`viewer.view.${name}`)}
                  </MenuItem>
                ))
              }
            </Menu>
            {showVolume && (
              <button type="button" className={`chip ${clipping ? 'chip-on' : ''}`} onClick={() => setClipping((v) => !v)} title={t('viewer.clip')} aria-label={t('viewer.clip')}>
                <Scissors size={16} />
              </button>
            )}
            <button type="button" className="chip" onClick={snapshot} title={t('viewer.saveImage')} aria-label={t('viewer.saveImage')}>
              <Camera size={16} />
            </button>
          </div>
        </div>
      )}

      {toolbar && !onPick && showVolume && volume?.meta.modality === 'CT' && !failed && !preparing && (
        // Only its buttons and panels take the pointer, not the space around them.
        <div className="pointer-events-none absolute left-2 top-2 flex max-h-[calc(100%-1rem)] max-w-[calc(100%-1rem)] flex-col items-start gap-1.5 [&>*]:pointer-events-auto">
          <JawControls />
          <ToothAiControls />
        </div>
      )}

      {toolbar && showVolume && volume && !failed && !teethAlone && (
        <div className="absolute bottom-2 right-2 w-48 max-w-[55%] space-y-1 rounded-lg bg-black/55 p-2 text-[11px] text-slate-300">
          <label className="block">
            {t(render.preset === 'mip' ? 'viewer.brightness' : 'viewer.threshold')}
            <input type="range" min="-1" max="1" step="0.01" value={render.shift} onChange={(e) => set({ shift: Number(e.target.value) })} className="w-full" />
          </label>
          {render.preset === 'volume' && (
            <label className="block">
              {t('viewer.density')}
              <input type="range" min="0.05" max="1" step="0.01" value={render.density ?? 0.35} onChange={(e) => set({ density: Number(e.target.value) })} className="w-full" />
            </label>
          )}
          {clipping &&
            ['clipX', 'clipY', 'clipZ'].map((name, axis) => (
              <div key={name}>
                {t(`viewer.${name}`)}
                {[0, 1].map((end) => (
                  <input
                    key={end}
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    className="block w-full"
                    aria-label={`${t(`viewer.${name}`)} ${end + 1}`}
                    value={render.clip[axis][end]}
                    onChange={(e) => {
                      const clip = render.clip.map((c) => [...c]);
                      const value = Number(e.target.value);
                      clip[axis][end] = end ? Math.max(value, clip[axis][0] + 0.01) : Math.min(value, clip[axis][1] - 0.01);
                      set({ clip });
                    }}
                  />
                ))}
              </div>
            ))}
          {factor > 1 && <p className="text-slate-400">{t('viewer.reduced', { factor })}</p>}
        </div>
      )}

      {(preparing || loadingMeshes) && !failed && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-3 text-sm text-slate-300">
          <Spinner />
          {t('viewer.preparing3d')}
        </div>
      )}
      {failed && <div className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-slate-300">{t('viewer.no3d')}</div>}
    </div>
  );
}

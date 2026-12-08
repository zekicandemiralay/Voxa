// Placing a surface scan (STL) onto the CT: by itself (viewer/autofit.js), or by
// marking the same spots on both and then optionally fine-tuning against the CT's
// own surface. Nothing is saved until the person says so.
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Check, Sparkles, Trash2, Wand2, X } from 'lucide-react';
import useViewer from './viewerStore';
import Pane3D from './Pane3D';
import MprPane from './MprPane';
import { useMeshes } from './meshes';
import { autoPlace } from './autofit';
import { rendering, presetsFor3d, thresholds } from './presets3d';
import { fitRigid, refine, rmsError, surfacePoints, verticesNear } from '../core/registration';
import { applyMatrix } from '../core/vec';
import { Spinner, toast } from '../components/ui';
import { baseName } from '../core/classify';

const COLORS = ['#f87171', '#4ade80', '#38bdf8', '#facc15', '#c084fc', '#fb923c', '#f472b6', '#2dd4bf'];

export default function AlignDialog({ path, onClose }) {
  const { t } = useTranslation();
  const volume = useViewer((s) => s.volume);
  const stats = useViewer((s) => s.stats);
  const meshes = useViewer((s) => s.meshes);
  const saved = useViewer((s) => s.transforms[path]);
  const [pairs, setPairs] = useState([]); // { scan, ct }
  const [half, setHalf] = useState(null); // { side, point }
  const [result, setResult] = useState(null); // { matrix, error, refined } or { matrix, auto }
  const [busy, setBusy] = useState(false); // false | 'auto' | 'tune'
  const [failed, setFailed] = useState(null); // why auto placing did not work
  const running = useRef(null);
  const [ctView, setCtView] = useState('3d');
  const [render, setRender] = useState(() => ({ preset: presetsFor3d(volume.meta).includes('teeth') ? 'teeth' : 'skin', shift: 0, clip: [[0, 1], [0, 1], [0, 1]] }));
  useMeshes([path]);
  useEffect(() => () => running.current?.abort(), []);

  const positions = meshes[path]?.positions;
  const preview = useMemo(() => (result && positions ? { path, positions, matrix: result.matrix, color: '#fb923c' } : null), [path, positions, result]);

  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const add = (side, point) => {
    // An automatic placing does not depend on the points, so looking around keeps it.
    setResult((current) => (current?.auto ? current : null));
    setFailed(null);
    if (!half || half.side === side) {
      setHalf({ side, point });
      return;
    }
    const pair = side === 'ct' ? { scan: half.point, ct: point } : { scan: point, ct: half.point };
    setPairs((list) => [...list, pair]);
    setHalf(null);
  };

  const markers = useMemo(() => {
    const make = (side) => {
      const list = pairs.map((pair, i) => ({ point: pair[side], color: COLORS[i % COLORS.length], label: String(i + 1) }));
      if (half?.side === side) list.push({ point: half.point, color: COLORS[pairs.length % COLORS.length], label: String(pairs.length + 1) });
      return list;
    };
    return { scan: make('scan'), ct: make('ct') };
  }, [pairs, half]);

  const align = () => {
    try {
      const from = pairs.map((p) => p.scan);
      const to = pairs.map((p) => p.ct);
      const matrix = fitRigid(from, to);
      setResult({ matrix, error: rmsError(matrix, from, to), refined: false });
      setFailed(null);
    } catch (err) {
      toast(t(`align.error.${err.message}`, { defaultValue: t('align.error.failed') }), { error: true });
    }
  };

  const placeByItself = async () => {
    const controller = new AbortController();
    running.current = controller;
    setBusy('auto');
    setFailed(null);
    setResult(null);
    try {
      const fit = await autoPlace(path, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setResult({ matrix: fit.matrix, auto: fit });
      setHalf(null);
      // Onto the slices, through the middle of the placed teeth, to be checked.
      const cross = volume.worldToVoxel(fit.center).map((v, a) => Math.min(volume.dims[a] - 1, Math.max(0, Math.round(v))));
      useViewer.getState().set({ cross });
      setCtView('axial');
    } catch (err) {
      if (err.name === 'AbortError') return;
      // Not finding a place is an answer, not a fault.
      if (!['no-fit', 'not-teeth', 'no-teeth'].includes(err.code)) console.error(err);
      setFailed(err.code || 'failed');
    }
    setBusy(false);
  };

  const fineTune = () => {
    const start = result?.matrix || saved?.matrix;
    if (!start || !positions) return;
    setBusy('tune');
    setFailed(null);
    // Let the spinner appear before the heavy loop.
    setTimeout(() => {
      try {
        const settings = rendering(volume.meta, stats, render);
        const iso = settings.mode === 'surface' ? settings.iso : thresholds(volume.meta, stats).teeth;
        // Compare only around the marked spots; with no marks, sample the whole scan.
        let seeds = pairs.map((p) => p.scan);
        if (!seeds.length) {
          const stride = Math.max(9, Math.floor(positions.length / 9 / 12) * 9);
          for (let i = 0; i < positions.length; i += stride) seeds.push([positions[i], positions[i + 1], positions[i + 2]]);
        }
        const source = verticesNear(positions, seeds, 7, 3000);
        const near = seeds.map((p) => applyMatrix(start, p));
        const target = surfacePoints(volume, iso, { near, radius: 9 });
        const tuned = refine(source, target, start, { reach: 2.5 });
        if (!(tuned.matched > 0.2)) throw new Error('not-enough-surface');
        setResult({ matrix: tuned.matrix, error: tuned.error, refined: true });
      } catch (err) {
        toast(t(`align.error.${err.message}`, { defaultValue: t('align.error.failed') }), { error: true });
      }
      setBusy(false);
    }, 40);
  };

  const save = () => {
    useViewer.getState().setTransform(path, result.matrix);
    toast(t('align.saved'));
    onClose();
  };

  const step = result?.auto
    ? t('align.autoStep')
    : half
      ? t(half.side === 'scan' ? 'align.nowCt' : 'align.nowScan', { number: pairs.length + 1 })
      : t('align.pickEither', { number: pairs.length + 1 });

  return createPortal(
    <div role="dialog" aria-modal="true" aria-label={t('align.title')} className="safe-top safe-bottom fixed inset-0 z-[800] flex flex-col bg-ink" data-testid="align">
      <header className="flex items-center gap-3 border-b border-edge bg-panel px-3 py-2">
        <div className="mr-auto min-w-0">
          <h2 className="truncate text-sm font-semibold">
            {t('align.title')} · {baseName(path)}
          </h2>
          <p className="text-xs leading-snug text-slate-400">{step}</p>
        </div>
        <button type="button" className="icon-btn" onClick={onClose} aria-label={t('common.cancel')}>
          <X size={18} />
        </button>
      </header>

      <div className="grid min-h-0 flex-1 grid-rows-2 gap-px bg-edge md:grid-cols-2 md:grid-rows-1">
        <section className="relative min-h-0 min-w-0 bg-black" data-testid="align-scan">
          <Pane3D meshPaths={[path]} placed={false} onPick={(point) => add('scan', point)} markers={markers.scan} toolbar={false} space="align:scan" only="mesh" />
          <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/70 px-2 py-0.5 text-xs">{t('align.scan')}</span>
        </section>
        <section className="relative flex min-h-0 min-w-0 flex-col bg-black" data-testid="align-ct">
          <div className="flex items-center gap-1.5 border-b border-edge bg-panel px-2 py-1 text-xs">
            <span className="mr-auto">{t('align.ct')}</span>
            {['3d', 'axial', 'coronal', 'sagittal'].map((view) => (
              <button key={view} type="button" className={`chip ${ctView === view ? 'chip-on' : ''}`} onClick={() => setCtView(view)}>
                {view === '3d' ? '3D' : t(`viewer.plane.${view}`)}
              </button>
            ))}
          </div>
          <div className="relative min-h-0 flex-1">
            {/* Kept mounted so the 3D scan is not prepared again on every switch. */}
            <div className={`absolute inset-0 ${ctView === '3d' ? '' : 'invisible'}`}>
              <Pane3D showVolume onPick={(point) => add('ct', point)} markers={markers.ct} toolbar={false} space="align:ct" only="volume" renderOverride={render} />
            </div>
            {ctView !== '3d' && (
              <div className="absolute inset-0">
                <MprPane plane={ctView} onPick={(point) => add('ct', point)} markers={markers.ct} preview={preview} />
              </div>
            )}
          </div>
          {ctView === '3d' && (
            <label className="flex items-center gap-2 border-t border-edge bg-panel px-3 py-1 text-xs text-slate-400">
              {t('viewer.threshold')}
              <input type="range" min="-1" max="1" step="0.01" value={render.shift} onChange={(e) => setRender((r) => ({ ...r, shift: Number(e.target.value) }))} className="min-w-0 flex-1" />
            </label>
          )}
        </section>
      </div>

      <footer className="flex flex-wrap items-center gap-2 border-t border-edge bg-panel px-3 py-2">
        <div className="mr-auto flex flex-wrap items-center gap-1.5">
          {pairs.map((_, i) => (
            <button key={i} type="button" className="chip" style={{ borderColor: COLORS[i % COLORS.length] }} onClick={() => setPairs((list) => list.filter((__, n) => n !== i))} title={t('align.removePair')}>
              <span style={{ color: COLORS[i % COLORS.length] }}>{i + 1}</span>
              <Trash2 size={12} />
            </button>
          ))}
          {result && !result.auto && (
            <span className={`text-xs ${result.error < 1 ? 'text-emerald-400' : 'text-amber-300'}`} data-testid="align-error">
              {t(result.refined ? 'align.errorRefined' : 'align.errorPoints', { error: result.error.toFixed(2) })}
            </span>
          )}
          {result?.auto && (
            <span className={`max-w-prose text-xs leading-snug ${result.auto.weak ? 'text-amber-300' : 'text-emerald-400'}`} data-testid="align-auto" data-weak={result.auto.weak}>
              {t('align.autoResult', { share: Math.round(result.auto.within * 100), typical: result.auto.typical.toFixed(2) })} {t(result.auto.weak ? 'align.autoWeak' : 'align.autoCheck')}
            </span>
          )}
          {failed && (
            <span className="max-w-prose text-xs leading-snug text-amber-300" data-testid="align-failed">
              {t(`align.error.${failed}`, { defaultValue: t('align.error.failed') })}
            </span>
          )}
          {busy === 'auto' && <span className="text-xs text-slate-300">{t('align.autoWorking')}</span>}
          {!result && !failed && !busy && pairs.length < 3 && <span className="text-xs text-slate-400">{t('align.needThree')}</span>}
        </div>
        <button type="button" className="btn" onClick={placeByItself} disabled={!!busy || !positions} data-testid="align-auto-button">
          {busy === 'auto' ? <Spinner className="!h-4 !w-4" /> : <Sparkles size={15} />} {t('align.auto')}
        </button>
        <button type="button" className="btn" onClick={align} disabled={pairs.length < 3 || !!busy}>
          {t('align.align')}
        </button>
        {/* An automatic placing already ends finer than this would. */}
        <button type="button" className="btn" onClick={fineTune} disabled={!!busy || !(result || saved) || !!result?.auto}>
          <Wand2 size={15} /> {busy === 'tune' ? t('align.working') : t('align.fineTune')}
        </button>
        <button type="button" className="btn-primary" onClick={save} disabled={!result || !!busy}>
          <Check size={15} /> {t('align.save')}
        </button>
      </footer>
    </div>,
    document.body
  );
}

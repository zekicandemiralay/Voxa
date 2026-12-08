// The case on screen.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft, Download, HardDrive, Info, PanelRight, X } from 'lucide-react';
import useViewer from './viewerStore';
import useSettings from '../store/settingsStore';
import useTransfers, { startDownload } from '../store/transferStore';
import VolumeView from './VolumeView';
import ModelView from './ModelView';
import StackPane from './StackPane';
import DocPane from './DocPane';
import SidePanel, { seriesTitle } from './SidePanel';
import Toolbar, { TOOLS } from './Toolbar';
import AlignDialog from './AlignDialog';
import TagsDialog from './TagsDialog';
import ExportSurface from './ExportSurface';
import { captureCanvases, volumeThumbnail } from './capture';
import { meshFiles, useMeshes } from './meshes';
import { stopSeparation } from './jaws';
import { groupSeries } from '../core/dicom/series';
import { defaultPreset3d } from './presets3d';
import { getBlob, getCase, keepCase, markOpened, setThumb } from '../lib/cases';
import { runLoadVolume } from '../lib/tasks';
import { on } from '../lib/events';
import { mergeState } from '../lib/merge';
import { safeName, saveBlob } from '../lib/saveFile';
import { Progress, Spinner, toast } from '../components/ui';
import { baseName } from '../core/classify';

const LAYOUTS = ['quad', 'axial', 'coronal', 'sagittal', '3d', 'pano'];
const FLAT_TOOLS = ['navigate', 'window', 'pan', 'zoom', 'distance', 'angle', 'roi', 'probe'];
const MODEL_TOOLS = ['navigate', 'distance', 'angle'];

function seriesOf(record) {
  const files = Object.entries(record.infos || {}).map(([key, info]) => ({ key, info }));
  return groupSeries(files);
}

function firstItem(series, models, documents) {
  const volume = series.find((s) => s.kind === 'volume');
  if (volume) return { type: 'volume', id: volume.id };
  const stack = series.find((s) => s.kind === 'stack');
  if (stack) return { type: 'stack', id: stack.id };
  if (models.length) return { type: 'model', id: models[0].path };
  const pdf = series.find((s) => s.kind === 'pdf');
  if (pdf) return { type: 'doc', id: pdf.id };
  if (documents.length) return { type: 'doc', id: documents[0].path };
  return null;
}

function useRecord(id) {
  const navigate = useNavigate();
  const [record, setRecord] = useState(null);
  useEffect(() => {
    let alive = true;
    let opened = false;
    const load = async () => {
      const found = await getCase(id);
      if (!alive) return;
      if (!found) {
        navigate('/', { replace: true });
        return;
      }
      if (!opened) {
        opened = true;
        useViewer.getState().open(found);
        setRecord(found);
        markOpened(id);
        return;
      }
      // Something changed underneath: a download finished, or a sync brought notes from another device.
      const state = useViewer.getState();
      if (!state.record) return;
      // Merged, so a note made a moment ago and not yet written is not lost.
      const merged = mergeState({ annotations: state.annotations, arch: state.arch || undefined, transforms: state.transforms, teeth: state.teeth }, found.state);
      state.set({ record: found, annotations: merged.annotations, arch: merged.arch || null, transforms: merged.transforms, teeth: merged.teeth || {} });
      setRecord(found);
    };
    load();
    const off = on('cases', load);
    return () => {
      alive = false;
      off();
      useViewer.getState().close();
    };
  }, [id, navigate]);
  return record;
}

function useVolume(record, series) {
  const item = useViewer((s) => s.item);
  const loaded = useViewer((s) => s.seriesId);
  const wanted = item?.type === 'volume' ? item.id : null;

  useEffect(() => {
    if (!record || !wanted || useViewer.getState().seriesId === wanted) return undefined;
    const target = series.find((s) => s.id === wanted);
    if (!target) return undefined;
    const controller = new AbortController();
    useViewer.getState().set({ volume: null, stats: null, seriesId: null, error: null, loading: { done: 0, total: target.count } });
    (async () => {
      const blobs = new Map();
      for (const key of target.keys) {
        const blob = await getBlob(record.id, key);
        if (!blob) throw Object.assign(new Error('missing file'), { code: 'missing-file' });
        blobs.set(key, blob);
      }
      const { volume, stats } = await runLoadVolume(target, blobs, {
        signal: controller.signal,
        onProgress: (p) => useViewer.getState().set({ loading: { done: p.done, total: p.total } }),
      });
      if (controller.signal.aborted) return;
      const state = useViewer.getState();
      state.setVolume(wanted, volume, stats);
      state.set({ render: { ...state.render, preset: defaultPreset3d(volume.meta), shift: 0, clip: [[0, 1], [0, 1], [0, 1]] } });
      if (!state.record.thumb) setThumb(record.id, volumeThumbnail(volume, useViewer.getState().window, useViewer.getState().invert));
    })().catch((err) => {
      if (err.name === 'AbortError') return;
      console.error(err);
      useViewer.getState().set({ loading: null, error: { code: err.code || 'failed', detail: err.detail } });
    });
    return () => controller.abort();
    // `loaded` is deliberately not a dependency: it changes when this very effect finishes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [record?.id, wanted, series]);

  return loaded;
}

function useShortcuts(series, enabled) {
  useEffect(() => {
    if (!enabled) return undefined;
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) && e.target.type !== 'range') return;
      if (document.querySelector('[role=dialog]')) return;
      const state = useViewer.getState();
      const step = { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1, PageUp: -10, PageDown: 10 }[e.key];
      if (step) {
        if (state.item?.type === 'volume' && state.layout !== 'pano') {
          const plane = ['axial', 'coronal', 'sagittal'].includes(state.layout) ? state.layout : ['coronal', 'sagittal'].includes(state.hover) ? state.hover : 'axial';
          state.stepSlice(plane, step);
          e.preventDefault();
        } else if (state.item?.type === 'stack') {
          const target = series.find((s) => s.id === state.item.id);
          state.set({ frame: Math.min(target.slices.length - 1, Math.max(0, state.frame + step)), playing: false });
          e.preventDefault();
        }
        return;
      }
      const key = e.key.toLowerCase();
      const tool = TOOLS.find((item) => item.key.toLowerCase() === key);
      if (tool) state.set({ tool: tool.id });
      else if (key === 'c') state.set({ showCross: !state.showCross });
      else if (key === 'r') state.set({ resetCount: state.resetCount + 1 });
      else if (key === 'f' && state.item?.type === 'volume') state.set({ layout: state.layout === 'quad' ? state.hover || 'axial' : 'quad' });
      else if (key === ' ' && state.item?.type === 'stack') {
        state.set({ playing: !state.playing });
        e.preventDefault();
      } else if (e.key === 'Escape') {
        // First out of marking a tooth, then off the tooth.
        state.set(state.toothPick ? { tool: 'navigate', toothPick: null } : { tool: 'navigate', toothSelected: null, toothDraft: null });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [series, enabled]);
}

function ViewerBody({ record }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const hidePatient = useSettings((s) => s.hidePatient);
  const item = useViewer((s) => s.item);
  const layout = useViewer((s) => s.layout);
  const volume = useViewer((s) => s.volume);
  const loading = useViewer((s) => s.loading);
  const error = useViewer((s) => s.error);
  const stackFrame = useViewer((s) => s.frame);
  const main = useRef(null);
  const [panel, setPanel] = useState(() => window.innerWidth >= 1024);
  const [align, setAlign] = useState(null);
  const [tags, setTags] = useState(null);
  const [exporting, setExporting] = useState(false);

  const series = useMemo(() => seriesOf(record), [record.id, record.onDevice]); // eslint-disable-line react-hooks/exhaustive-deps
  // Files of a case are only ever added, so these stay the same objects until one is.
  const models = useMemo(() => meshFiles(record), [record.id, record.manifest.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const documents = useMemo(() => record.manifest.filter((f) => ['pdf', 'image', 'info'].includes(f.kind)), [record.id, record.manifest.length]); // eslint-disable-line react-hooks/exhaustive-deps
  const modelPaths = useMemo(() => models.map((m) => m.path), [models]);

  // Scans are needed for the model view, and in the volume views once they are placed on it.
  useMeshes(item?.type === 'model' || item?.type === 'volume' ? modelPaths : []);
  useVolume(record, series);
  useShortcuts(series, !align);
  useEffect(() => stopSeparation, []);

  useEffect(() => {
    const start = firstItem(series, models, documents);
    useViewer.getState().set({ item: start, layout: window.innerWidth < 700 ? 'axial' : 'quad' });
  }, [record.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = useCallback((next) => {
    const state = useViewer.getState();
    state.set({ item: next, tool: 'navigate', playing: false, ...(next.type === 'stack' && state.item?.id !== next.id ? { frame: 0 } : {}) });
    if (next.type === 'model' && state.meshes[next.id]) state.setMesh(next.id, { visible: true });
    if (window.innerWidth < 1024) setPanel(false);
  }, []);

  const closeAlign = useCallback(() => setAlign(null), []);
  // On a narrow screen the panel covers the model.
  const makeRoom = useCallback(() => {
    if (window.innerWidth < 1024) setPanel(false);
  }, []);

  // On a narrow screen the panel covers the model: it steps aside while a tooth is
  // being marked, and comes back afterwards.
  const picking = useViewer((s) => !!s.toothPick);
  const stepped = useRef(false);
  useEffect(() => {
    if (picking && panel && window.innerWidth < 1024) {
      stepped.current = true;
      setPanel(false);
    } else if (!picking && stepped.current) {
      stepped.current = false;
      setPanel(true);
    }
  }, [picking]); // eslint-disable-line react-hooks/exhaustive-deps

  const openAlign = useCallback(
    (path) => {
      const state = useViewer.getState();
      const target = state.volume ? state.seriesId : series.find((s) => s.kind === 'volume')?.id;
      if (!target) return;
      state.set({ item: { type: 'volume', id: target } });
      setAlign(path);
      if (window.innerWidth < 1024) setPanel(false);
    },
    [series]
  );

  const current = series.find((s) => s.id === item?.id);
  const document_ = item?.type === 'doc' ? (current?.kind === 'pdf' ? { path: current.keys[0], kind: 'dicom-pdf' } : documents.find((d) => d.path === item.id)) : null;

  const title = hidePatient ? t('viewer.caseHidden') : record.title;
  const subtitle = !item ? '' : item.type === 'volume' || item.type === 'stack' ? current && `${current.modality} · ${seriesTitle(current, t)}` : item.type === 'model' ? t('viewer.models') : document_ ? baseName(document_.path) : '';

  const tagsPath = item?.type === 'stack' ? current?.slices[Math.min(current.slices.length - 1, stackFrame)]?.key : item?.type === 'volume' || current?.kind === 'pdf' ? current?.keys[0] : null;

  const capture = async () => {
    try {
      const blob = await captureCanvases(main.current);
      await saveBlob(blob, `${safeName(record.title)}.png`);
    } catch (err) {
      console.error(err);
      toast(t('viewer.saveFailed'), { error: true });
    }
  };

  const showToolbar = item && item.type !== 'doc';
  const tools = item?.type === 'model' || (item?.type === 'volume' && layout === '3d') ? MODEL_TOOLS : FLAT_TOOLS;

  return (
    <div className="safe-top safe-bottom flex h-full flex-col bg-ink">
      <header className="flex items-center gap-2 border-b border-edge bg-panel px-2 py-1.5">
        <button type="button" className="icon-btn" onClick={() => navigate('/')} aria-label={t('common.back')}>
          <ArrowLeft size={18} />
        </button>
        <div className="min-w-0 flex-1">
          <h1 className="truncate text-sm font-semibold" data-testid="viewer-title">
            {title}
          </h1>
          <p className="truncate text-xs text-slate-400">{subtitle}</p>
        </div>
        {record.temporary && (
          <button type="button" className="btn !px-2.5 !py-1 text-xs" onClick={() => keepCase(record.id).then(() => toast(t('viewer.kept')), () => toast(t('import.error.storage-full'), { error: true }))}>
            <HardDrive size={14} /> <span className="hidden sm:inline">{t('import.keepDevice')}</span>
          </button>
        )}
        {tagsPath && (
          <button type="button" className="icon-btn" onClick={() => setTags(tagsPath)} aria-label={t('viewer.tags')} title={t('viewer.tags')} data-testid="tags-button">
            <Info size={18} />
          </button>
        )}
        <button type="button" className={`icon-btn ${panel ? 'text-accent' : ''}`} onClick={() => setPanel((v) => !v)} aria-label={t('viewer.panel')} title={t('viewer.panel')} data-testid="panel-button">
          <PanelRight size={18} />
        </button>
      </header>

      {showToolbar && (
        <div className="flex flex-wrap items-center justify-between border-b border-edge bg-panel">
          <div className="order-2 w-full min-w-0 sm:order-1 sm:w-auto">
            <Toolbar tools={tools} volumeControls={item.type === 'volume' && layout !== '3d'} imageControls={item.type === 'stack'} onCapture={item.type === 'model' || layout === '3d' ? null : capture} />
          </div>
          {item.type === 'volume' && (
            <nav className="order-1 flex w-full gap-1 overflow-x-auto px-2 py-1.5 sm:order-2 sm:w-auto" aria-label={t('viewer.layout.label')}>
              {LAYOUTS.map((id) => (
                <button key={id} type="button" className={`chip whitespace-nowrap ${layout === id ? 'chip-on' : ''}`} onClick={() => useViewer.getState().set({ layout: id, tool: 'navigate' })} data-testid={`layout-${id}`}>
                  {t(`viewer.layout.${id}`)}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <main ref={main} className="relative min-h-0 min-w-0 flex-1">
          {item?.type === 'volume' && volume && <VolumeView key={record.id} meshPaths={modelPaths} />}
          {item?.type === 'volume' && !volume && (
            <div className="flex h-full items-center justify-center p-8">
              {error ? (
                <p className="max-w-md text-center text-sm text-amber-300" data-testid="load-error">
                  {t(`viewer.loadError.${error.code}`, { format: error.detail, defaultValue: t('viewer.loadError.failed') })}
                </p>
              ) : (
                <div className="w-full max-w-sm">
                  <Progress label={t('viewer.loading')} done={loading?.done || 0} total={loading?.total || 0} />
                </div>
              )}
            </div>
          )}
          {item?.type === 'stack' && current && <StackPane key={current.id} series={current} />}
          {item?.type === 'model' && <ModelView key={record.id} models={models} space={`3d:mesh:${record.id}`} onPanel={() => setPanel((v) => !v)} />}
          {item?.type === 'doc' && document_ && <DocPane key={document_.path} item={document_} />}
          {!item && <p className="flex h-full items-center justify-center p-8 text-center text-sm text-slate-400">{t('viewer.nothing')}</p>}
        </main>

        {panel && (
          <>
            <div className="absolute inset-0 z-20 bg-black/50 lg:hidden" onClick={() => setPanel(false)} />
            <aside className="absolute inset-y-0 right-0 z-30 flex w-80 max-w-[88%] flex-col border-l border-edge bg-panel lg:static lg:w-72">
              <div className="flex justify-end px-2 pt-2 lg:hidden">
                <button type="button" className="icon-btn" onClick={() => setPanel(false)} aria-label={t('common.back')}>
                  <X size={18} />
                </button>
              </div>
              <div className="min-h-0 flex-1">
                <SidePanel series={series} models={models} documents={documents} onSelect={select} onAlign={openAlign} onTags={setTags} onExport={() => setExporting(true)} onCheck={makeRoom} />
              </div>
            </aside>
          </>
        )}
      </div>

      {align && volume && <AlignDialog path={align} onClose={closeAlign} />}
      {tags && <TagsDialog path={tags} onClose={() => setTags(null)} />}
      {exporting && volume && <ExportSurface onClose={() => setExporting(false)} />}
    </div>
  );
}

export default function Viewer() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { t } = useTranslation();
  const record = useRecord(id);
  const ready = useViewer((s) => s.record?.id === id);
  const transfer = useTransfers((s) => s.byId[id]);

  if (!record || !ready) {
    return (
      <div className="flex h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }
  if (!record.onDevice) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-4 p-8 text-center">
        <p className="text-sm text-slate-300">{t('library.onServer')}</p>
        {transfer ? (
          <div className="w-full max-w-xs">
            <Progress label={t('sync.downloading')} done={transfer.done} total={transfer.total} />
          </div>
        ) : (
          <button type="button" className="btn-primary" onClick={() => startDownload(id)}>
            <Download size={16} /> {t('library.download')}
          </button>
        )}
        <button type="button" className="btn" onClick={() => navigate('/')}>
          {t('common.back')}
        </button>
      </div>
    );
  }
  return <ViewerBody key={record.id} record={record} />;
}

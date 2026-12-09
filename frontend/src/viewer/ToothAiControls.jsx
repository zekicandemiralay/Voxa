// The optional tooth finder in the 3D view of a CT: asking once whether it is wanted,
// running it, and a dental chart to show or hide what it found.
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, GitCompareArrows, Sparkles, Trash2, X } from 'lucide-react';
import useViewer from './viewerStore';
import useToothAi from '../store/toothAiStore';
import useSettings from '../store/settingsStore';
import { discardTeeth, findTeethInCt, saveTeethStl, setToothEdges, showSavedTeeth, stopToothAi } from './toothAi';
import { toothColor } from './dental';
import { compareWithTeeth, currentCompare, placedScans } from './compare';
import { meshFiles } from './meshes';
import ComparePanel, { FoldButton } from './ComparePanel';
import { teethBridge } from '../lib/teethAi';
import { ARCH_ORDER } from '../core/bolton';
import { formatBytes } from '../lib/storage';
import { Progress, toast } from '../components/ui';

const VIEWS = ['teeth', 'both', 'scan'];

function Chart({ list }) {
  const { t } = useTranslation();
  const hidden = useViewer((s) => s.toothAiHidden);
  const found = new Set(list.map((item) => item.key));
  const set = (keys, off) => {
    const next = { ...useViewer.getState().toothAiHidden };
    for (const key of keys) {
      if (off) next[key] = true;
      else delete next[key];
    }
    // Choosing what to see also brings the teeth back on screen.
    useViewer.getState().set({ toothAiHidden: next, ...(useViewer.getState().toothAiView === 'scan' ? { toothAiView: 'teeth' } : {}) });
  };
  const restorations = list.filter((item) => item.kind !== 'tooth');

  return (
    <div className="space-y-1">
      {['upper', 'lower'].map((jaw) => {
        const row = ARCH_ORDER[jaw].map(String);
        const present = row.filter((key) => found.has(key));
        const allOff = present.every((key) => hidden[key]);
        return (
          <div key={jaw}>
            <button type="button" className="mb-0.5 text-[10px] uppercase tracking-wide text-slate-400 hover:text-white disabled:opacity-40" disabled={!present.length} onClick={() => set(present, !allOff)} data-testid={`ai-row-${jaw}`}>
              {t(`jaws.${jaw}`)}
            </button>
            <div className="grid gap-px" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
              {row.map((key, n) => {
                const here = found.has(key);
                const on = here && !hidden[key];
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={!here}
                    onClick={() => set([key], on)}
                    aria-pressed={on}
                    title={here ? key : `${key}: ${t('toothAi.notFound')}`}
                    data-testid={`ai-tooth-${key}`}
                    className={`h-5 rounded-sm text-[9px] font-bold leading-none ${here ? (on ? 'text-black' : 'border text-slate-300') : 'text-slate-600'} ${n === 8 ? 'ml-1' : ''}`}
                    style={here ? (on ? { background: toothColor(Number(key)) } : { borderColor: toothColor(Number(key)) }) : undefined}
                  >
                    {key}
                  </button>
                );
              })}
            </div>
          </div>
        );
      })}
      {restorations.length > 0 && (
        <div className="flex flex-wrap gap-1 pt-1">
          {restorations.map((item) => (
            <button key={item.key} type="button" aria-pressed={!hidden[item.key]} onClick={() => set([item.key], !hidden[item.key])} className={`flex items-center gap-1 rounded border border-edge px-1.5 py-0.5 ${hidden[item.key] ? 'opacity-50' : ''}`} data-testid={`ai-part-${item.key}`}>
              <span className="h-2.5 w-2.5 rounded-sm" style={{ background: item.color }} />
              {t(`toothAi.kind.${item.kind}`)}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Holding a placed surface scan against the teeth, with a word on what is missing. */
function CompareOffer() {
  const { t } = useTranslation();
  const placed = useViewer((s) => placedScans(s).paths.length);
  const models = useViewer((s) => meshFiles(s.record).length);
  return (
    <div className="space-y-1 border-t border-white/10 pt-1.5">
      <button type="button" className="chip" onClick={compareWithTeeth} disabled={!placed} data-testid="compare-run">
        <GitCompareArrows size={13} /> {t('compare.run')}
      </button>
      {!placed && <p className="text-[10px] leading-snug text-slate-400">{t(models ? 'compare.placeFirst' : 'compare.addFirst')}</p>}
    </div>
  );
}

function Panel({ state, info, download, error, folded, onFold }) {
  const { t } = useTranslation();
  const view = useViewer((s) => s.toothAiView);
  const numbers = useViewer((s) => s.toothAiNumbers);
  const edges = useViewer((s) => s.toothAiEdges);
  const through = useViewer((s) => s.toothAiThrough);
  const compare = useViewer(currentCompare);

  if (download) {
    return (
      <>
        <Progress label={t(`toothAi.phase.${download.phase}`)} done={download.phase === 'download' ? download.done : 0} total={download.phase === 'download' ? download.total : 0} />
        <button type="button" className="chip" onClick={() => useToothAi.getState().cancel()}>
          {t('common.cancel')}
        </button>
      </>
    );
  }
  if (state?.status === 'busy') {
    return (
      <>
        <Progress label={t(`toothAi.phase.${state.phase}`)} done={state.done} total={state.total} />
        {state.phase === 'run' && <p className="text-[10px] leading-snug text-slate-400">{t('toothAi.patience')}</p>}
        <button type="button" className="chip" onClick={stopToothAi} data-testid="ai-cancel">
          {t('common.cancel')}
        </button>
      </>
    );
  }
  if (state?.status === 'done' && compare) return <ComparePanel compare={compare} folded={folded} onFold={onFold} />;
  if (state?.status === 'done') {
    const count = state.list.filter((item) => item.kind === 'tooth').length;
    const heading = (
      <div className="flex items-center gap-2">
        <p className="mr-auto font-medium" data-testid="ai-count">
          {t('toothAi.found', { count })}
        </p>
        <FoldButton folded={folded} onFold={onFold} />
      </div>
    );
    if (folded) return heading;
    return (
      <>
        {heading}
        <div className="flex gap-1" role="group" aria-label={t('toothAi.view.label')}>
          {VIEWS.map((id) => (
            <button key={id} type="button" className={`chip !px-2 ${view === id ? 'chip-on' : ''}`} aria-pressed={view === id} onClick={() => useViewer.getState().set({ toothAiView: id })} data-testid={`ai-view-${id}`}>
              {t(`toothAi.view.${id}`)}
            </button>
          ))}
        </div>
        {view === 'both' && (
          <div>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={through} onChange={(e) => useViewer.getState().set({ toothAiThrough: e.target.checked })} data-testid="ai-through" />
              {t('toothAi.through')}
            </label>
            <p className="pl-5 text-[10px] leading-snug text-slate-400">{t('toothAi.throughHint')}</p>
          </div>
        )}
        <Chart list={state.list} />
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={numbers} onChange={(e) => useViewer.getState().set({ toothAiNumbers: e.target.checked })} data-testid="ai-numbers" />
          {t('toothAi.numbers')}
        </label>
        {state.list.some((item) => item.fitted) && (
          <div>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="checkbox" checked={edges} onChange={(e) => setToothEdges(e.target.checked)} data-testid="ai-edges" />
              {t('toothAi.edges')}
            </label>
            <p className="pl-5 text-[10px] leading-snug text-slate-400">{t('toothAi.edgesHint')}</p>
          </div>
        )}
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            className="chip"
            onClick={() =>
              saveTeethStl().catch((err) => {
                console.error(err);
                toast(t('viewer.saveFailed'), { error: true });
              })
            }
            data-testid="ai-save"
          >
            <Download size={13} /> {t('toothAi.save')}
          </button>
          <button type="button" className="chip" onClick={discardTeeth} data-testid="ai-discard">
            <Trash2 size={13} /> {t('toothAi.discard')}
          </button>
        </div>
        <CompareOffer />
        <p className="text-[10px] leading-snug text-amber-200/90">{t('toothAi.check')}</p>
      </>
    );
  }

  const code = state?.status === 'failed' ? state.code : error;
  return (
    <>
      {code && (
        <p className="leading-snug text-amber-300" data-testid="ai-error">
          {t(`toothAi.error.${code}`, { defaultValue: t('toothAi.error.failed') })}
        </p>
      )}
      <p className="leading-snug text-slate-300">{t(info?.installed ? 'toothAi.ready' : 'toothAi.short')}</p>
      {info?.installed ? (
        <button type="button" className="chip chip-on" onClick={findTeethInCt} data-testid="ai-run">
          <Sparkles size={13} /> {t('toothAi.run')}
        </button>
      ) : (
        <button type="button" className="chip chip-on" onClick={() => useToothAi.getState().open()} data-testid="ai-about">
          <Download size={13} /> {t('toothAi.get', { size: formatBytes(info?.downloadBytes) })}
        </button>
      )}
      <button type="button" className="block text-left text-[11px] text-slate-400 underline hover:text-white" onClick={() => useToothAi.getState().open()}>
        {t('toothAi.requirements')}
      </button>
    </>
  );
}

export default function ToothAiControls() {
  const { t } = useTranslation();
  const open = useViewer((s) => s.leftPanel === 'toothAi');
  const seriesId = useViewer((s) => s.seriesId);
  const state = useViewer((s) => (s.toothAi?.seriesId === s.seriesId ? s.toothAi : null));
  const info = useToothAi((s) => s.info);
  const download = useToothAi((s) => s.download);
  const error = useToothAi((s) => s.error);
  const hintSeen = useSettings((s) => s.toothHintSeen);
  const [folded, setFolded] = useState(false);
  const available = !!teethBridge();

  useEffect(() => {
    if (!available) return;
    useToothAi.getState().refresh();
    showSavedTeeth();
  }, [available, seriesId]);

  if (!available || !info?.supported) return null;
  const seen = () => useSettings.getState().update({ toothHintSeen: true });
  const toggle = () => {
    seen();
    setFolded(false);
    useViewer.getState().set({ leftPanel: open ? null : 'toothAi' });
  };

  return (
    <>
      <button type="button" className={`chip shrink-0 ${open ? 'chip-on' : ''}`} onClick={toggle} title={t('toothAi.title')} data-testid="ai-button">
        <Sparkles size={14} /> {t('toothAi.button')}
      </button>
      {open && (
        <div className="w-[19rem] max-w-full space-y-1.5 overflow-y-auto rounded-lg bg-black/80 p-2 text-xs text-slate-200" data-testid="ai-panel" data-status={download ? 'downloading' : state?.status || (info.installed ? 'ready' : 'absent')}>
          <Panel state={state} info={info} download={download} error={error} folded={folded} onFold={setFolded} />
        </div>
      )}
      {/* Asked once; the button above stays either way. */}
      {!open && !info.installed && !download && !hintSeen && (
        <div className="relative w-60 space-y-1.5 rounded-lg border border-accent/50 bg-black/85 p-2.5 pr-7 text-xs text-slate-200" data-testid="ai-hint">
          <button type="button" className="absolute right-1 top-1 rounded p-0.5 text-slate-400 hover:text-white" onClick={seen} aria-label={t('toothAi.no')}>
            <X size={14} />
          </button>
          <p className="leading-snug">{t('toothAi.ask')}</p>
          <div className="flex gap-1">
            <button
              type="button"
              className="chip chip-on"
              onClick={() => {
                seen();
                useToothAi.getState().open();
              }}
              data-testid="ai-hint-more"
            >
              {t('toothAi.more')}
            </button>
            <button type="button" className="chip" onClick={seen} data-testid="ai-hint-no">
              {t('toothAi.no')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}

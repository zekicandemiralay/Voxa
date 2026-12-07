// Bolton analysis: the width of every tooth, correcting them, and the two ratios.
import { useTranslation } from 'react-i18next';
import { Percent } from 'lucide-react';
import useViewer from './viewerStore';
import Section from './Section';
import { chooseJawFile, occlusalView, placeTooth, toothColor, useDentition } from './dental';
import { JAWS, unusualWidth } from '../core/teeth';
import { ARCH_ORDER, bolton, shiftNumbers } from '../core/bolton';
import { baseName } from '../core/classify';
import { askConfirm } from '../components/ui';

function showJaw(models, jaw) {
  const state = useViewer.getState();
  for (const model of models) {
    if (state.meshes[model.path]) useViewer.getState().setMesh(model.path, { visible: model.path === jaw.path });
  }
  useViewer.getState().set({ look: occlusalView(jaw) });
}

function Chart({ name, jaw }) {
  const selected = useViewer((s) => s.toothSelected);
  const detailed = useViewer((s) => s.toothColors) === 'detailed';
  return [ARCH_ORDER[name].slice(0, 8), ARCH_ORDER[name].slice(8)].map((row) => (
    <div key={row[0]} className="grid grid-cols-8 gap-px">
      {row.map((fdi) => {
        const width = jaw.widths[fdi];
        const active = selected?.path === jaw.path && selected.fdi === fdi;
        return (
          <button
            key={fdi}
            type="button"
            className={`rounded py-0.5 text-center leading-tight ${active ? 'bg-accent/30 ring-1 ring-accent' : 'bg-white/5 hover:bg-white/10'}`}
            style={width && detailed ? { boxShadow: `inset 0 3px 0 ${toothColor(fdi)}` } : undefined}
            onClick={() => useViewer.getState().set({ toothSelected: { path: jaw.path, fdi }, toothPick: null })}
            data-testid={`tooth-${fdi}`}
          >
            <span className="block text-[10px] text-slate-400">{fdi}</span>
            <span className={`block text-[11px] tabular-nums ${width && unusualWidth(fdi, width) ? 'font-bold text-amber-300' : fdi % 10 > 6 ? 'text-slate-400' : ''}`}>{width ? width.toFixed(1) : '–'}</span>
          </button>
        );
      })}
    </div>
  ));
}

function ToothEditor({ name, jaw, fdi }) {
  const { t } = useTranslation();
  const width = jaw.widths[fdi];

  const renumber = (delta) => {
    const next = shiftNumbers(jaw.teeth, fdi, delta);
    if (!next) return;
    useViewer.getState().setTeeth(jaw.path, { jaw: name, points: next });
    useViewer.getState().set({ toothSelected: { path: jaw.path, fdi: fdi + delta } });
  };

  return (
    <div className="space-y-1.5 rounded-lg border border-accent/40 p-2" data-testid="tooth-editor">
      <p className="text-sm">
        {t('bolton.tooth', { tooth: fdi })}
        <span className="ml-2 text-slate-400">{width ? `${width.toFixed(2)} mm` : t('bolton.unmarked')}</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        <button type="button" className="chip" onClick={() => useViewer.getState().set({ toothPick: { path: jaw.path, fdi, first: null }, look: occlusalView(jaw) })} data-testid="tooth-place">
          {t('bolton.setEnds')}
        </button>
        {width && (
          <button type="button" className="chip" onClick={() => placeTooth(name, jaw, fdi, null)} data-testid="tooth-remove">
            {t('bolton.remove')}
          </button>
        )}
      </div>
      {width && (
        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-400">
          <span>{t('bolton.renumber')}</span>
          {[-1, 1].map((delta) => (
            <button key={delta} type="button" className="chip disabled:opacity-40" disabled={!shiftNumbers(jaw.teeth, fdi, delta)} onClick={() => renumber(delta)} data-testid={`renumber-${delta > 0 ? 'up' : 'down'}`}>
              {delta > 0 ? '+1' : '−1'}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Jaw({ name, jaw, jaws, models }) {
  const { t } = useTranslation();
  const flip = useViewer((s) => !!s.teeth[jaw.path]?.flip);
  const count = Object.keys(jaw.teeth).length;

  // Turning the scan over or starting again throws away what was corrected by hand.
  const startOver = async (patch) => {
    if (jaw.manual && !(await askConfirm(t('bolton.confirmReset')))) return;
    useViewer.getState().setTeeth(jaw.path, { jaw: name, points: null, ...patch });
    useViewer.getState().set({ toothSelected: null, toothPick: null });
  };

  return (
    <div className="space-y-1" data-testid={`jaw-${name}`}>
      <label className="flex items-center gap-2 text-xs">
        <span className="w-16 shrink-0 font-semibold">{t(`bolton.${name}`)}</span>
        <select className="field-sm min-w-0 flex-1" value={jaw.path || ''} onChange={(e) => chooseJawFile(jaws, name, e.target.value || null)} data-testid={`jaw-file-${name}`}>
          <option value="">{t('bolton.noFile')}</option>
          {models.map((model) => (
            <option key={model.path} value={model.path}>
              {baseName(model.path)}
            </option>
          ))}
        </select>
      </label>
      {jaw.status === 'busy' && <p className="text-[11px] text-slate-400">{t('teeth.finding')}</p>}
      {jaw.status === 'failed' && <p className="text-[11px] text-amber-300">{t('teeth.failed')}</p>}
      {jaw.found && (
        <>
          <p className="text-[11px] text-slate-400" data-testid={`jaw-count-${name}`}>
            {count ? t('bolton.found', { count }) : t('bolton.none')}
            {jaw.manual && ` · ${t('bolton.corrected')}`}
          </p>
          <Chart name={name} jaw={jaw} />
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            <button type="button" className="chip" onClick={() => showJaw(models, jaw)} data-testid={`jaw-show-${name}`}>
              {t('bolton.show')}
            </button>
            <button type="button" className={`chip ${flip ? 'chip-on' : ''}`} onClick={() => startOver({ flip: !flip })} title={t('bolton.flipHint')} data-testid={`jaw-flip-${name}`}>
              {t('bolton.flip')}
            </button>
            {jaw.manual && (
              <button type="button" className="chip" onClick={() => startOver({})} data-testid={`jaw-auto-${name}`}>
                {t('bolton.automatic')}
              </button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Ratio({ id, result }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-lg bg-white/5 p-2" data-testid={`bolton-${id}`}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-xs font-semibold">{t(`bolton.${id}`)}</span>
        <span className="text-lg font-semibold tabular-nums" data-testid="bolton-ratio">
          {result.ratio ? `${result.ratio.toFixed(1)} %` : '–'}
        </span>
      </div>
      <p className="text-[11px] text-slate-400">{t('bolton.norm', { mean: result.mean, sd: result.sd })}</p>
      {result.ratio ? (
        <>
          <p className="text-[11px] text-slate-400">{t('bolton.sums', { upper: result.upper.toFixed(1), lower: result.lower.toFixed(1) })}</p>
          <p className="text-xs">{t(`bolton.excess_${result.excess.jaw}`, { mm: result.excess.mm.toFixed(1) })}</p>
        </>
      ) : (
        <p className="text-[11px] text-amber-300">{t('bolton.missing', { teeth: result.missing.join(', ') })}</p>
      )}
    </div>
  );
}

export default function BoltonPanel({ models }) {
  const { t } = useTranslation();
  const dentition = useDentition(models);
  const selected = useViewer((s) => s.toothSelected);
  const hidden = useViewer((s) => models.some((m) => s.meshes[m.path] && !s.meshes[m.path].visible));
  const jaws = { upper: dentition.upper.path, lower: dentition.lower.path };
  const editing = selected && JAWS.find((name) => dentition[name].path === selected.path && dentition[name].found);
  const both = jaws.upper && jaws.lower;
  const unusual = JAWS.some((name) => Object.entries(dentition[name].widths).some(([fdi, width]) => unusualWidth(Number(fdi), width)));
  const result = dentition.upper.found && dentition.lower.found ? bolton({ ...dentition.upper.widths, ...dentition.lower.widths }) : null;

  const showAll = () => {
    for (const model of models) if (useViewer.getState().meshes[model.path]) useViewer.getState().setMesh(model.path, { visible: true });
  };

  return (
    <Section title={t('bolton.title')} icon={Percent}>
      <div className="space-y-3" data-testid="bolton-panel">
        <p className="text-[11px] leading-relaxed text-amber-200/90">{t('bolton.check')}</p>
        {JAWS.map((name) => (
          <Jaw key={name} name={name} jaw={dentition[name]} jaws={jaws} models={models} />
        ))}
        {unusual && (
          <p className="text-[11px] text-amber-300" data-testid="bolton-unusual">
            {t('bolton.unusual')}
          </p>
        )}
        {hidden && (
          <button type="button" className="chip" onClick={showAll}>
            {t('bolton.showAll')}
          </button>
        )}
        {editing ? <ToothEditor name={editing} jaw={dentition[editing]} fdi={selected.fdi} /> : <p className="text-[11px] text-slate-500">{t('bolton.hint')}</p>}
        {!both ? (
          <p className="text-xs text-slate-300" data-testid="bolton-need">
            {t('bolton.needBoth')}
          </p>
        ) : (
          result && ['anterior', 'overall'].map((id) => <Ratio key={id} id={id} result={result[id]} />)
        )}
      </div>
    </Section>
  );
}

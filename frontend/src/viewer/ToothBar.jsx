// The tooth being looked at, over the 3D view: its width and the ratios as they
// stand, the next and previous tooth, hiding it, removing a wrong one, and taking
// back a change.
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronLeft, ChevronRight, Eye, EyeOff, Trash2, Undo2, X } from 'lucide-react';
import useViewer from './viewerStore';
import { closeGap, closedGap, goToTooth, hiddenKey, placeTooth, toggleHidden, undoTooth } from './dental';
import { bolton } from '../core/bolton';
import { unusualWidth } from '../core/teeth';

export default function ToothBar({ dentition, jaw, fdi, onClose }) {
  const { t } = useTranslation();
  const points = useViewer((s) => s.teeth[jaw.path]?.points);
  const undo = useViewer((s) => s.toothUndo);
  const canUndo = !!undo && undo.path === jaw.path && undo.fdi === fdi && undo.after === (points ?? null);
  const width = jaw.widths[fdi];
  const hidden = useViewer((s) => !!s.toothHidden[hiddenKey(jaw.path, fdi)]);
  const name = dentition.upper.path === jaw.path ? 'upper' : 'lower';
  const gap = !!closedGap(jaw.teeth, fdi);
  const result = dentition.upper.found && dentition.lower.found ? bolton({ ...dentition.upper.widths, ...dentition.lower.widths }) : null;

  useEffect(() => {
    const onKey = (e) => {
      const delta = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!delta || e.ctrlKey || e.metaKey || e.altKey) return;
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || document.querySelector('[role=dialog]')) return;
      e.preventDefault();
      goToTooth(dentition, delta);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [dentition]);

  const button = (name, label, Icon, onClick, disabled) => (
    <button type="button" className="icon-btn disabled:opacity-30" onClick={onClick} disabled={disabled} aria-label={label} title={label} data-testid={`tooth-${name}`}>
      <Icon size={18} />
    </button>
  );

  return (
    <div className="absolute inset-x-2 bottom-2 mx-auto w-fit max-w-[calc(100%-1rem)] rounded-lg bg-black/80 px-1.5 py-1 text-center" data-testid="tooth-bar">
      <div className="flex items-center justify-center gap-0.5">
        {button('prev', t('bolton.previous'), ChevronLeft, () => goToTooth(dentition, -1))}
        <span className="min-w-[6.5rem] text-sm tabular-nums" data-testid="tooth-current">
          <b>{fdi}</b> · <span className={width && unusualWidth(fdi, width) ? 'text-amber-300' : ''}>{width ? (hidden ? t('bolton.hidden') : `${width.toFixed(2)} mm`) : t('bolton.unmarked')}</span>
        </span>
        {button('next', t('bolton.next'), ChevronRight, () => goToTooth(dentition, 1))}
        <span className="mx-0.5 h-5 w-px bg-white/20" />
        {button('hide', t(hidden ? 'bolton.unhide' : 'bolton.hide'), hidden ? Eye : EyeOff, () => toggleHidden(jaw.path, fdi), !width)}
        {button(
          'delete',
          t('bolton.removeMark'),
          Trash2,
          () => {
            if (hidden) toggleHidden(jaw.path, fdi);
            placeTooth(name, jaw, fdi, null);
          },
          !width
        )}
        {button('undo', t('bolton.undo'), Undo2, undoTooth, !canUndo)}
        {button('close', t('bolton.close'), X, onClose)}
      </div>
      {gap && (
        <button type="button" className="chip mb-1" onClick={() => closeGap(name, jaw, fdi)} data-testid="tooth-close-gap">
          {t('bolton.closeGap', { from: fdi + 1 })}
        </button>
      )}
      {result && (
        <p className="px-1 text-[11px] tabular-nums text-slate-400" data-testid="tooth-ratios">
          {['anterior', 'overall'].map((id) => `${t(`bolton.${id}`)} ${result[id].ratio ? `${result[id].ratio.toFixed(1)} %` : '–'}`).join(' · ')}
        </p>
      )}
    </div>
  );
}

// Separating the upper and lower jaw of a CT in the 3D view: showing either one,
// colouring them and the teeth, and saving a jaw as a surface.
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, SplitSquareVertical } from 'lucide-react';
import useViewer from './viewerStore';
import ExportSurface from './ExportSurface';
import { JAW_COLORS, separate } from './jaws';
import { Progress } from '../components/ui';

export default function JawControls() {
  const { t } = useTranslation();
  const jaws = useViewer((s) => (s.jaws?.seriesId === s.seriesId ? s.jaws : null));
  const show = useViewer((s) => s.jawShow);
  const colors = useViewer((s) => s.jawColors);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const toggle = () => {
    setOpen((v) => !v);
    if (!open && !jaws) separate();
  };

  return (
    <div className="absolute left-2 top-2 flex max-h-[calc(100%-1rem)] flex-col items-start gap-1.5">
      <button type="button" className={`chip shrink-0 ${open ? 'chip-on' : ''}`} onClick={toggle} title={t('jaws.title')} data-testid="jaws-button">
        <SplitSquareVertical size={14} /> {t('jaws.short')}
      </button>
      {open && jaws && (
        <div className="w-44 space-y-1.5 overflow-y-auto rounded-lg bg-black/75 p-2 text-xs text-slate-200" data-testid="jaws-panel" data-status={jaws.status}>
          {jaws.status === 'busy' && <Progress label={t('jaws.working')} done={jaws.done} total={jaws.total} />}
          {jaws.status === 'failed' && (
            <>
              <p className="text-amber-300" data-testid="jaws-error">
                {t(`jaws.error.${jaws.code}`, { defaultValue: t('jaws.error.failed') })}
              </p>
              <button type="button" className="chip" onClick={separate}>
                {t('jaws.retry')}
              </button>
            </>
          )}
          {jaws.status === 'done' && (
            <>
              {['upper', 'lower', 'other'].map((name) => (
                <label key={name} className="flex cursor-pointer items-center gap-2 py-0.5">
                  <input type="checkbox" checked={show[name]} onChange={(e) => useViewer.getState().set({ jawShow: { ...show, [name]: e.target.checked } })} data-testid={`jaw-visible-${name}`} />
                  <span className="mr-auto">{t(`jaws.${name}`)}</span>
                  {colors === 'detailed' && name !== 'other' && <span className="h-3 w-3 rounded-sm" style={{ background: JAW_COLORS[name] }} />}
                </label>
              ))}
              {colors === 'detailed' && (
                <p className="flex items-center gap-2 py-0.5 pl-6">
                  <span className="mr-auto">{t('jaws.teeth')}</span>
                  <span className="h-3 w-3 rounded-sm" style={{ background: JAW_COLORS.teeth }} />
                </p>
              )}
              <div className="flex gap-1" role="group" aria-label={t('teeth.colors')}>
                {['standard', 'detailed'].map((mode) => (
                  <button key={mode} type="button" className={`chip !px-2 ${colors === mode ? 'chip-on' : ''}`} onClick={() => useViewer.getState().set({ jawColors: mode })} data-testid={`jaw-colors-${mode}`}>
                    {t(`teeth.${mode}`)}
                  </button>
                ))}
              </div>
              <button type="button" className="chip" onClick={() => setSaving(true)} data-testid="jaws-save">
                <Download size={13} /> {t('jaws.save')}
              </button>
              <p className="text-[10px] leading-snug text-slate-400">{t('jaws.note')}</p>
            </>
          )}
        </div>
      )}
      {saving && <ExportSurface part={show.upper && !show.lower ? 'upper' : 'lower'} onClose={() => setSaving(false)} />}
    </div>
  );
}

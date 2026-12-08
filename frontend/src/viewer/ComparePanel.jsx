// What the comparison of a placed scan with the drawn teeth found: the colours'
// meaning and a line per tooth, which can be saved as a table.
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronUp, Download, X } from 'lucide-react';
import useViewer from './viewerStore';
import { stopCompare } from './compare';
import { BAND, FULL, SCALE, compareCsv } from '../core/compare';
import { baseName } from '../core/classify';
import { saveBlob } from '../lib/saveFile';
import { Progress, toast } from '../components/ui';

const gradient = `linear-gradient(to right, ${SCALE.map(([d, [r, g, b]]) => `rgb(${r} ${g} ${b}) ${((d + FULL) / (2 * FULL)) * 100}%`).join(', ')})`;
const signed = (value) => `${value > 0.005 ? '+' : value < -0.005 ? '−' : ''}${Math.abs(value).toFixed(2)}`;
const percent = (share) => Math.round(share * 100);

/** Makes a floating panel one line high, so that it covers less of the model; what is shown stays. */
export function FoldButton({ folded, onFold }) {
  const { t } = useTranslation();
  const Icon = folded ? ChevronDown : ChevronUp;
  const label = t(folded ? 'toothAi.unfold' : 'toothAi.fold');
  return (
    <button type="button" className="rounded p-0.5 text-slate-400 hover:text-white" onClick={() => onFold(!folded)} aria-label={label} title={label} aria-expanded={!folded} data-testid="panel-fold">
      <Icon size={14} />
    </button>
  );
}

function Legend({ brief = false }) {
  const { t } = useTranslation();
  return (
    <div>
      <div className="h-2 rounded" style={{ background: gradient }} />
      <div className="flex justify-between text-[10px] tabular-nums text-slate-400">
        <span>−{FULL} mm</span>
        <span>0</span>
        <span>+{FULL} mm</span>
      </div>
      {!brief && <p className="text-[10px] leading-snug text-slate-400">{t('compare.legend')}</p>}
    </div>
  );
}

/** Every compared scan's figures, as a file for a spreadsheet or the patient's notes. */
async function saveTable(results, name, t, language) {
  const decimal = language?.startsWith('tr') ? ',' : '.';
  const csv = compareCsv({
    scans: results.map((r) => ({ name: name(r), teeth: r.teeth, all: r.all })),
    text: {
      jaw: t('compare.jaw'),
      tooth: t('compare.tooth'),
      middle: t('compare.middle'),
      typical: t('compare.typical'),
      within: t('compare.share', { band: String(BAND).replace('.', decimal) }),
      all: t('compare.every'),
      meaning: t('compare.meaning'),
      note: t('compare.note'),
    },
    decimal,
  });
  try {
    await saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), 'voxa-compare.csv');
  } catch (err) {
    console.error(err);
    toast(t('viewer.saveFailed'), { error: true });
  }
}

/** `folded`: only what is needed to read the colours. */
function Results({ compare, folded }) {
  const { t } = useTranslation();
  const result = compare.results.find((r) => r.path === compare.shown) || compare.results[0];
  const twice = new Set(compare.results.map((r) => r.jaw)).size < compare.results.length;
  // Two scans of one jaw are told apart by their files' names.
  const name = (r) => `${t(`jaws.${r.jaw}`)}${twice ? ` · ${baseName(r.path)}` : ''}`;
  return (
    <>
      {compare.results.length > 1 && (
        <div className="flex flex-wrap gap-1">
          {compare.results.map((r) => (
            <button key={r.path} type="button" className={`chip !px-2 ${r === result ? 'chip-on' : ''}`} aria-pressed={r === result} onClick={() => useViewer.getState().set({ compare: { ...compare, shown: r.path } })} data-testid={`compare-${r.jaw}`}>
              {name(r)}
            </button>
          ))}
        </div>
      )}
      <p className="font-medium" data-testid="compare-all">
        {t('compare.all', { within: percent(result.all.within), band: BAND, typical: result.all.typical.toFixed(2) })}
      </p>
      <Legend brief={folded} />
      {result.all.within < 0.5 && (
        <p className="leading-snug text-amber-300" data-testid="compare-large">
          {t('compare.large')}
        </p>
      )}
      {!folded && <Details compare={compare} result={result} name={name} />}
    </>
  );
}

function Details({ compare, result, name }) {
  const { t, i18n } = useTranslation();
  return (
    <>
      {/* Above the table, so that it is in sight when the view is small. */}
      <button type="button" className="chip" onClick={() => saveTable(compare.results, name, t, i18n.language)} data-testid="compare-save">
        <Download size={13} /> {t('compare.saveTable')}
      </button>
      <table className="w-full text-right tabular-nums">
        <thead className="text-[10px] text-slate-400">
          <tr>
            <th className="text-left font-normal">{t('compare.tooth')}</th>
            <th className="font-normal">{t('compare.middle')}</th>
            <th className="font-normal">{t('compare.typical')}</th>
            <th className="font-normal">{t('compare.within', { band: BAND })}</th>
          </tr>
        </thead>
        <tbody>
          {result.teeth.map((tooth) => (
            <tr key={tooth.fdi} className="border-t border-white/10" data-testid={`compare-tooth-${tooth.fdi}`}>
              <td className="text-left font-semibold">{tooth.fdi}</td>
              <td>{signed(tooth.middle)}</td>
              <td>{tooth.typical.toFixed(2)}</td>
              <td>{t('compare.percent', { value: percent(tooth.within) })}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="text-[10px] leading-snug text-amber-200/90">{t('compare.note')}</p>
    </>
  );
}

export default function ComparePanel({ compare, folded = false, onFold }) {
  const { t } = useTranslation();
  return (
    <div className="space-y-1.5" data-testid="compare-panel" data-status={compare.status}>
      <div className="flex items-center gap-2">
        <p className="mr-auto font-semibold">{t('compare.title')}</p>
        {onFold && compare.status === 'done' && <FoldButton folded={folded} onFold={onFold} />}
        <button type="button" className="rounded p-0.5 text-slate-400 hover:text-white" onClick={stopCompare} aria-label={t('compare.close')} title={t('compare.close')} data-testid="compare-close">
          <X size={14} />
        </button>
      </div>
      {compare.status === 'busy' && <Progress label={t('compare.working')} done={0} total={0} />}
      {compare.status === 'failed' && <p className="leading-snug text-amber-300">{t(`compare.error.${compare.code}`, { defaultValue: t('compare.error.failed') })}</p>}
      {compare.status === 'done' && <Results compare={compare} folded={folded} />}
    </div>
  );
}

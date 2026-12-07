// From picked files to a case: reading, (password), what was found, where to keep it.
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { create } from 'zustand';
import { Box, FileText, Layers, HardDrive, CloudUpload, Eye } from 'lucide-react';
import { Modal, Progress, askText, toast } from './ui';
import { runIngest } from '../lib/tasks';
import { createCase } from '../lib/cases';
import { nameOf } from '../lib/pick';
import { formatBytes } from '../lib/storage';
import { isViewable } from '../core/ingest';
import useAuthStore from '../store/authStore';
import { startUpload } from '../store/transferStore';
import { baseName } from '../core/classify';

const useImport = create(() => ({ phase: 'idle', progress: null, result: null, controller: null }));

const reset = () => useImport.setState({ phase: 'idle', progress: null, result: null, controller: null });

/** Starts importing [{ path, blob }]. */
export async function startImport(inputs, t) {
  if (!inputs.length || useImport.getState().phase !== 'idle') return;
  const name = nameOf(inputs);
  let password;
  for (;;) {
    const controller = new AbortController();
    useImport.setState({ phase: 'reading', progress: { stage: 'read', done: 0, total: 0 }, result: null, controller });
    try {
      const result = await runIngest(inputs, {
        password,
        name,
        signal: controller.signal,
        onProgress: (progress) => useImport.setState({ progress }),
      });
      if (!isViewable(result.entries)) {
        reset();
        toast(t('import.nothing'), { error: true });
        return;
      }
      useImport.setState({ phase: 'choose', result });
      return;
    } catch (err) {
      reset();
      if (err.name === 'AbortError') return;
      if (err.code === 'password' || err.code === 'wrong-password') {
        const typed = await askText(t(err.code === 'password' ? 'import.password' : 'import.wrongPassword'), { password: true });
        if (!typed) return;
        password = typed;
        continue;
      }
      toast(t(`import.error.${err.code}`, { defaultValue: t('import.error.failed') }), { error: true });
      return;
    }
  }
}

function Choice({ value, selected, onSelect, icon: Icon, title, hint, disabled }) {
  return (
    <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-3 ${selected ? 'border-accent bg-accent/10' : 'border-edge hover:bg-white/5'} ${disabled ? 'cursor-not-allowed opacity-50' : ''}`}>
      <input type="radio" name="keep" value={value} checked={selected} disabled={disabled} onChange={() => onSelect(value)} className="sr-only" />
      <Icon size={18} className={`mt-0.5 shrink-0 ${selected ? 'text-accent' : 'text-slate-400'}`} />
      <span>
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-slate-400">{hint}</span>
      </span>
    </label>
  );
}

function Found({ summary }) {
  const { t } = useTranslation();
  const rows = [
    ...summary.series.map((s) => ({
      icon: Layers,
      key: s.id,
      text: `${s.modality} · ${t(`kind.${s.kind}`)}${s.description ? ` · ${s.description}` : ''}`,
      extra: s.kind === 'volume' ? t('import.slices', { count: s.count }) : s.count > 1 ? t('import.images', { count: s.count }) : '',
    })),
    ...summary.meshes.map((m) => ({ icon: Box, key: m.path, text: baseName(m.path), extra: m.triangles ? t('import.triangles', { count: m.triangles }) : 'STL' })),
  ];
  return (
    <ul className="max-h-44 divide-y divide-edge overflow-y-auto rounded-xl border border-edge">
      {rows.map(({ icon: Icon, key, text, extra }) => (
        <li key={key} className="flex items-center gap-3 px-3 py-2 text-sm">
          <Icon size={16} className="shrink-0 text-accent" />
          <span className="min-w-0 flex-1 truncate">{text}</span>
          <span className="shrink-0 text-xs text-slate-400">{extra}</span>
        </li>
      ))}
      {summary.documents.length > 0 && (
        <li className="flex items-center gap-3 px-3 py-2 text-sm">
          <FileText size={16} className="shrink-0 text-accent" />
          <span className="flex-1">{t('import.documents', { count: summary.documents.length })}</span>
        </li>
      )}
    </ul>
  );
}

function ChooseStep({ result, onClose }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const [title, setTitle] = useState(result.summary.title);
  const [keep, setKeep] = useState('device');
  const [busy, setBusy] = useState(false);

  async function open(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const summary = { ...result.summary, title: title.trim() || result.summary.title };
      const record = await createCase({ entries: result.entries, summary, keep: keep !== 'view' });
      if (keep === 'server' && user) startUpload(record.id, user.id);
      onClose();
      navigate(`/case/${record.id}`);
    } catch (err) {
      toast(t(`import.error.${err.code}`, { defaultValue: t('import.error.failed') }), { error: true });
      setBusy(false);
    }
  }

  return (
    <form onSubmit={open} className="space-y-4 p-5">
      <label className="block text-xs font-medium text-slate-400">
        {t('import.caseName')}
        <input className="field mt-1" value={title} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <Found summary={result.summary} />
      <p className="text-xs text-slate-400">
        {t('import.total', { count: result.summary.files, size: formatBytes(result.summary.bytes) })}
        {result.problems.length > 0 && <span className="text-amber-400"> · {t('import.problems', { count: result.problems.length })}</span>}
      </p>
      <div className="space-y-2">
        <Choice value="device" selected={keep === 'device'} onSelect={setKeep} icon={HardDrive} title={t('import.keepDevice')} hint={t('import.keepDeviceHint')} />
        <Choice value="server" selected={keep === 'server'} onSelect={setKeep} icon={CloudUpload} title={t('import.keepServer')} hint={user ? t('import.keepServerHint') : t('import.keepServerSignIn')} disabled={!user} />
        <Choice value="view" selected={keep === 'view'} onSelect={setKeep} icon={Eye} title={t('import.viewOnly')} hint={t('import.viewOnlyHint')} />
      </div>
      <div className="flex justify-end gap-2">
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="btn-primary" disabled={busy}>
          {busy ? t('import.saving') : t('common.open')}
        </button>
      </div>
    </form>
  );
}

export default function ImportFlow() {
  const { t } = useTranslation();
  const { phase, progress, result, controller } = useImport();
  if (phase === 'reading') {
    return (
      <Modal open title={t('import.title')}>
        <div className="space-y-4 p-5">
          <Progress label={t(progress?.stage === 'unpack' ? 'import.unpacking' : 'import.reading')} done={progress?.done} total={progress?.total} />
          <div className="flex justify-end">
            <button
              type="button"
              className="btn"
              onClick={() => {
                controller?.abort();
                reset();
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      </Modal>
    );
  }
  if (phase === 'choose') {
    return (
      <Modal open title={t('import.found')} onClose={reset}>
        <ChooseStep result={result} onClose={reset} />
      </Modal>
    );
  }
  return null;
}

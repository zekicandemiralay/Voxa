import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Cloud, CloudOff, CloudUpload, Download, Eye, EyeOff, FileArchive, FolderOpen, HardDrive, MoreVertical, Pencil, Search, Settings, Trash2, User, X } from 'lucide-react';
import { Menu, MenuItem, askConfirm, askText, toast } from '../components/ui';
import { startImport } from '../components/ImportFlow';
import useAuthStore from '../store/authStore';
import useSettings from '../store/settingsStore';
import useTransfers, { startDownload, startUpload } from '../store/transferStore';
import useIncoming from '../store/incomingStore';
import { deleteLocal, keepCase, listCases, removeDownload, renameCase } from '../lib/cases';
import { deleteEverywhere, removeFromServer, syncNow } from '../lib/sync';
import { canPickFolder, fromDrop, pickFiles, pickFolder } from '../lib/pick';
import { formatBytes } from '../lib/storage';
import { on } from '../lib/events';

export function formatDicomDate(value, language) {
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(value || '');
  if (!m) return '';
  return new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString(language);
}

function useCases(userId) {
  const [cases, setCases] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = () => listCases(userId).then((list) => alive && setCases(list));
    load();
    const off = on('cases', load);
    return () => {
      alive = false;
      off();
    };
  }, [userId]);
  return cases;
}

function Badges({ summary }) {
  const modalities = [...new Set(summary.series.filter((s) => s.kind !== 'other' && s.kind !== 'pdf').map((s) => s.modality))];
  const volume = summary.series.find((s) => s.kind === 'volume');
  const chips = [...modalities, volume && '3D', summary.meshes.length > 0 && (summary.meshes.length > 1 ? `STL ×${summary.meshes.length}` : 'STL'), summary.documents.length > 0 && `DOC ×${summary.documents.length}`].filter(Boolean);
  return (
    <div className="flex flex-wrap gap-1">
      {chips.map((chip) => (
        <span key={chip} className="rounded-md bg-white/10 px-1.5 py-0.5 text-[11px] font-medium text-slate-300">
          {chip}
        </span>
      ))}
    </div>
  );
}

function CaseCard({ item, number }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const hidePatient = useSettings((s) => s.hidePatient);
  const transfer = useTransfers((s) => s.byId[item.id]);
  const title = hidePatient ? t('library.hiddenCase', { number }) : item.title;
  const cloud = item.sync === 'cloud';

  const open = () => {
    if (!item.onDevice) {
      if (item.uploaded) startDownload(item.id);
      else toast(t('library.notReady'));
      return;
    }
    navigate(`/case/${item.id}`);
  };

  const rename = async () => {
    const name = await askText(t('library.renamePrompt'), { value: item.title });
    if (name?.trim()) await renameCase(item.id, name.trim());
  };

  const remove = async () => {
    if (!(await askConfirm(t(cloud ? 'library.confirmDeleteEverywhere' : 'library.confirmDelete', { title }), { confirmLabel: t('common.delete') }))) return;
    if (cloud) await deleteEverywhere(item.id, item.ownerId);
    else await deleteLocal(item.id);
  };

  const freeSpace = async () => {
    try {
      await removeDownload(item.id);
    } catch (err) {
      if (err.code !== 'not-sent') throw err;
      toast(t('library.notSent'), { error: true });
    }
  };

  const stopSync = async () => {
    if (!(await askConfirm(t('library.confirmStopSync'), { confirmLabel: t('library.stopSync') }))) return;
    try {
      await removeFromServer(item.id);
      toast(t('library.nowLocal'));
    } catch (err) {
      toast(t(`sync.error.${err.code}`, { defaultValue: t('sync.error.request') }), { error: true });
    }
  };

  return (
    <article className="group relative flex gap-3 rounded-2xl border border-edge bg-panel p-3 transition hover:border-accent/60" data-case={item.id}>
      <button type="button" className="flex min-w-0 flex-1 gap-3 text-left" onClick={open}>
        <span className="flex h-24 w-24 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-black">
          {item.thumb && !hidePatient ? <img src={item.thumb} alt="" className="h-full w-full object-cover" /> : <img src="logo.png" alt="" className="h-10 w-10 opacity-40" />}
        </span>
        <span className="flex min-w-0 flex-1 flex-col justify-between py-0.5">
          <span>
            <span className="block truncate font-semibold" data-testid="case-title">
              {title}
            </span>
            <span className="block text-xs text-slate-400">
              {[formatDicomDate(item.summary.studyDate, i18n.language), formatBytes(item.summary.bytes)].filter(Boolean).join(' · ')}
            </span>
          </span>
          <Badges summary={item.summary} />
          <span className="flex items-center gap-1.5 text-[11px] text-slate-400">
            {item.temporary ? <Eye size={12} /> : cloud ? <Cloud size={12} className="text-accent" /> : <HardDrive size={12} />}
            {transfer
              ? `${t(`sync.${transfer.kind === 'upload' ? 'uploading' : 'downloading'}`)} ${transfer.total ? Math.round((transfer.done / transfer.total) * 100) : 0}%`
              : item.temporary
                ? t('library.temporary')
                : cloud
                  ? !item.uploaded
                    ? t('library.uploadIncomplete')
                    : item.onDevice
                      ? t('library.synced')
                      : t('library.onServer')
                  : t('library.localOnly')}
          </span>
        </span>
      </button>
      <Menu
        button={(toggle) => (
          <button type="button" className="icon-btn self-start" onClick={toggle} aria-label={t('library.more')}>
            <MoreVertical size={18} />
          </button>
        )}
      >
        {(close) => {
          const act = (fn) => () => {
            close();
            fn();
          };
          return (
            <>
              <MenuItem icon={Pencil} onClick={act(rename)}>
                {t('library.rename')}
              </MenuItem>
              {item.temporary && (
                <MenuItem icon={HardDrive} onClick={act(() => keepCase(item.id))}>
                  {t('import.keepDevice')}
                </MenuItem>
              )}
              {transfer && (
                <MenuItem icon={X} onClick={act(transfer.cancel)}>
                  {t('common.cancel')}
                </MenuItem>
              )}
              {!transfer && !item.temporary && user && item.onDevice && (!cloud || !item.uploaded) && (
                <MenuItem icon={CloudUpload} onClick={act(() => startUpload(item.id, user.id))}>
                  {t('library.upload')}
                </MenuItem>
              )}
              {!transfer && cloud && !item.onDevice && item.uploaded && (
                <MenuItem icon={Download} onClick={act(() => startDownload(item.id))}>
                  {t('library.download')}
                </MenuItem>
              )}
              {!transfer && cloud && item.onDevice && item.uploaded && (
                <MenuItem icon={HardDrive} onClick={act(freeSpace)}>
                  {t('library.freeSpace')}
                </MenuItem>
              )}
              {!transfer && cloud && item.onDevice && user && (
                <MenuItem icon={CloudOff} onClick={act(stopSync)}>
                  {t('library.stopSync')}
                </MenuItem>
              )}
              <MenuItem icon={Trash2} danger onClick={act(remove)}>
                {cloud ? t('library.deleteEverywhere') : t('common.delete')}
              </MenuItem>
            </>
          );
        }}
      </Menu>
    </article>
  );
}

export default function Library() {
  const { t } = useTranslation();
  const user = useAuthStore((s) => s.user);
  const cases = useCases(user?.id);
  const hidePatient = useSettings((s) => s.hidePatient);
  const updateSettings = useSettings((s) => s.update);
  const [query, setQuery] = useState('');
  const [dragging, setDragging] = useState(false);
  const waiting = useIncoming((s) => s.files.length + s.failed);

  const importPicked = useCallback((inputs) => startImport(inputs, t), [t]);

  // Files opened with the app from outside.
  useEffect(() => {
    if (!waiting) return;
    const { files, failed } = useIncoming.getState().take();
    if (failed) toast(t('import.openFailed'), { error: true });
    if (files.length) importPicked(files);
  }, [waiting, importPicked, t]);

  useEffect(() => {
    if (user?.id) syncNow(user.id).catch(() => {});
  }, [user?.id]);

  useEffect(() => {
    let depth = 0;
    const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    const enter = (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth++;
      setDragging(true);
    };
    const over = (e) => hasFiles(e) && e.preventDefault();
    const leave = () => {
      depth = Math.max(0, depth - 1);
      if (!depth) setDragging(false);
    };
    const drop = async (e) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      importPicked(await fromDrop(e.dataTransfer));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [importPicked]);

  const shown = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('tr');
    return (cases || []).filter((c) => !q || c.title.toLocaleLowerCase('tr').includes(q));
  }, [cases, query]);

  const chooseFiles = async () => importPicked(await pickFiles());
  const chooseFolder = async () => {
    try {
      importPicked(await pickFolder({ onReading: () => toast(t('import.readingFolder')) }));
    } catch (err) {
      if (!/cancel/i.test(String(err?.message))) toast(t('import.openFailed'), { error: true });
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="safe-top flex items-center gap-2 border-b border-edge bg-panel px-3 py-2 sm:px-5">
        <img src="logo.png" alt="" className="h-9 w-9" />
        <h1 className="mr-auto text-lg font-semibold tracking-tight">Voxa</h1>
        <button type="button" className="icon-btn" onClick={() => updateSettings({ hidePatient: !hidePatient })} aria-label={t('settings.hidePatient')} title={t('settings.hidePatient')} aria-pressed={hidePatient}>
          {hidePatient ? <EyeOff size={18} className="text-accent" /> : <Eye size={18} />}
        </button>
        {user ? (
          <Link to="/settings" className="btn !px-3 !py-1.5">
            <User size={15} /> <span className="max-w-[9rem] truncate">{user.username}</span>
          </Link>
        ) : (
          <Link to="/login" className="btn !px-3 !py-1.5">
            <User size={15} /> {t('auth.login')}
          </Link>
        )}
        <Link to="/settings" className="icon-btn" aria-label={t('settings.title')} title={t('settings.title')}>
          <Settings size={18} />
        </Link>
      </header>

      <main className="safe-bottom min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-6xl space-y-5 p-3 sm:p-6">
          <section className={`rounded-2xl border border-dashed bg-gradient-to-br from-panel to-ink text-center ${cases?.length ? 'p-4' : 'p-8 sm:p-14'} ${dragging ? 'border-accent' : 'border-edge'}`}>
            {!cases?.length && (
              <>
                <img src="logo.png" alt="" className="mx-auto mb-4 h-20 w-20" />
                <h2 className="text-xl font-semibold">{t('library.welcome')}</h2>
                <p className="mx-auto mt-2 max-w-md text-sm text-slate-400">{t('library.welcomeBody')}</p>
              </>
            )}
            <div className={`flex flex-wrap items-center justify-center gap-3 ${cases?.length ? '' : 'mt-6'}`}>
              <button type="button" className="btn-primary" onClick={chooseFiles} data-testid="open-files">
                <FileArchive size={17} /> {t('library.openFiles')}
              </button>
              {canPickFolder() && (
                <button type="button" className="btn" onClick={chooseFolder} data-testid="open-folder">
                  <FolderOpen size={17} /> {t('library.openFolder')}
                </button>
              )}
              <p className="w-full text-xs text-slate-500">{t('library.formats')}</p>
            </div>
          </section>

          {cases?.length > 0 && (
            <section>
              <div className="mb-3 flex items-center gap-3">
                <h2 className="mr-auto text-sm font-semibold uppercase tracking-wide text-slate-400">{t('library.cases')}</h2>
                {cases.length > 4 && (
                  <label className="relative">
                    <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-500" />
                    <input className="field !py-1.5 !pl-8" placeholder={t('library.search')} value={query} onChange={(e) => setQuery(e.target.value)} />
                  </label>
                )}
              </div>
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {shown.map((item, i) => (
                  <CaseCard key={item.id} item={item} number={i + 1} />
                ))}
              </div>
              {!shown.length && <p className="py-6 text-center text-sm text-slate-500">{t('library.noMatch')}</p>}
            </section>
          )}
          <p className="pb-2 text-center text-xs text-slate-500">{t('about.disclaimer')}</p>
        </div>
      </main>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-[950] flex items-center justify-center bg-accent/10 ring-4 ring-inset ring-accent">
          <p className="rounded-2xl bg-panel px-6 py-4 text-lg font-semibold">{t('library.drop')}</p>
        </div>
      )}
    </div>
  );
}

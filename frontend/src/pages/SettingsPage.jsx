import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import useSettings from '../store/settingsStore';
import useAuthStore from '../store/authStore';
import { formatBytes, storageUsage } from '../lib/storage';
import { API_BASE } from '../lib/apiUrl';
import { syncNow } from '../lib/sync';
import { checkForUpdate, currentVersion, installUpdate } from '../lib/updateCheck';
import { getPlatform } from '../lib/platform';
import { askConfirm, Progress, toast } from '../components/ui';
import { teethBridge } from '../lib/teethAi';
import useToothAi from '../store/toothAiStore';

function Section({ title, children }) {
  return (
    <section className="rounded-2xl border border-edge bg-panel p-4">
      <h2 className="mb-3 text-xs font-semibold uppercase tracking-wide text-slate-400">{title}</h2>
      <div className="space-y-3">{children}</div>
    </section>
  );
}

function Row({ label, hint, children }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="text-sm">{label}</div>
        {hint && <div className="text-xs text-slate-400">{hint}</div>}
      </div>
      {children}
    </div>
  );
}

function Segmented({ value, onChange, options }) {
  return (
    <div className="flex rounded-xl border border-edge p-0.5">
      {options.map(([id, label]) => (
        <button key={id} type="button" className={`rounded-lg px-3 py-1.5 text-sm ${value === id ? 'bg-accent text-slate-950' : 'text-slate-300 hover:bg-white/10'}`} onClick={() => onChange(id)} aria-pressed={value === id}>
          {label}
        </button>
      ))}
    </div>
  );
}

const Switch = ({ checked, onChange, label }) => (
  <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)} className={`relative h-6 w-11 shrink-0 rounded-full transition ${checked ? 'bg-accent' : 'bg-slate-600'}`}>
    <span className={`absolute top-0.5 h-5 w-5 rounded-full bg-white transition-all ${checked ? 'left-[22px]' : 'left-0.5'}`} />
  </button>
);

// The optional tooth finder: where it is downloaded and removed.
function ToothFinder() {
  const { t } = useTranslation();
  const available = !!teethBridge();
  const info = useToothAi((s) => s.info);
  const download = useToothAi((s) => s.download);
  const error = useToothAi((s) => s.error);
  useEffect(() => {
    if (available) useToothAi.getState().refresh();
  }, [available]);

  const remove = async () => {
    if (await askConfirm(t('toothAi.removeAsk'), { confirmLabel: t('toothAi.remove') })) await useToothAi.getState().remove();
  };
  const status = !available ? 'toothAi.desktopOnly' : info && !info.supported ? 'toothAi.error.unsupported' : info?.installed ? 'toothAi.installed' : 'toothAi.short';

  return (
    <Section title={t('toothAi.settings')}>
      <Row label={t('toothAi.title')} hint={t(status, { size: formatBytes(info?.installedBytes) })}>
        {available && info?.supported && !download && (
          <div className="flex gap-2">
            <button type="button" className={info.installed ? 'btn' : 'btn-primary'} onClick={() => useToothAi.getState().open()} data-testid="settings-ai-about">
              {info.installed ? t('toothAi.requirements') : t('toothAi.get', { size: formatBytes(info.downloadBytes) })}
            </button>
            {info.installed && (
              <button type="button" className="btn" onClick={remove} data-testid="settings-ai-remove">
                {t('toothAi.remove')}
              </button>
            )}
          </div>
        )}
      </Row>
      {download && (
        <>
          <Progress label={t(`toothAi.phase.${download.phase}`)} done={download.phase === 'download' ? download.done : 0} total={download.phase === 'download' ? download.total : 0} />
          <button type="button" className="btn" onClick={() => useToothAi.getState().cancel()}>
            {t('toothAi.stop')}
          </button>
        </>
      )}
      {error && <p className="text-xs text-red-300">{t(`toothAi.error.${error}`, { defaultValue: t('toothAi.error.failed') })}</p>}
    </Section>
  );
}

export default function SettingsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const settings = useSettings();
  const user = useAuthStore((s) => s.user);
  const logout = useAuthStore((s) => s.logout);
  const [usage, setUsage] = useState(null);
  const [version, setVersion] = useState(null);
  const [update, setUpdate] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    storageUsage().then(setUsage);
    currentVersion().then(setVersion);
  }, []);

  const check = async () => {
    setBusy(true);
    try {
      const result = await checkForUpdate();
      setUpdate(result);
      if (!result.newer && result.current) toast(t('settings.upToDate'));
    } catch {
      toast(t('settings.updateFailed'), { error: true });
    }
    setBusy(false);
  };

  const sync = async () => {
    try {
      await syncNow(user.id);
      toast(t('sync.done'));
    } catch (err) {
      toast(t(`sync.error.${err.code}`, { defaultValue: t('sync.error.request') }), { error: true });
    }
  };

  return (
    <div className="flex h-full flex-col">
      <header className="safe-top flex items-center gap-2 border-b border-edge bg-panel px-3 py-2">
        <button type="button" className="icon-btn" onClick={() => navigate('/')} aria-label={t('common.back')}>
          <ArrowLeft size={18} />
        </button>
        <h1 className="text-lg font-semibold">{t('settings.title')}</h1>
      </header>
      <main className="safe-bottom min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto max-w-2xl space-y-4 p-3 sm:p-5">
          <Section title={t('settings.general')}>
            <Row label={t('settings.language')}>
              <Segmented value={settings.language} onChange={(language) => settings.update({ language })} options={[['tr', 'Türkçe'], ['en', 'English']]} />
            </Row>
            <Row label={t('settings.hidePatient')} hint={t('settings.hidePatientHint')}>
              <Switch label={t('settings.hidePatient')} checked={settings.hidePatient} onChange={(hidePatient) => settings.update({ hidePatient })} />
            </Row>
          </Section>

          <Section title={t('settings.viewing')}>
            <Row label={t('settings.quality3d')} hint={t('settings.quality3dHint')}>
              <Segmented value={settings.quality3d} onChange={(quality3d) => settings.update({ quality3d })} options={[['low', t('settings.low')], ['auto', t('settings.auto')], ['high', t('settings.high')]]} />
            </Row>
            <Row label={t('settings.smoothing')} hint={t('settings.smoothingHint')}>
              <Switch label={t('settings.smoothing')} checked={settings.smoothing} onChange={(smoothing) => settings.update({ smoothing })} />
            </Row>
          </Section>

          <ToothFinder />

          <Section title={t('settings.account')}>
            {user ? (
              <>
                <Row label={user.username} hint={API_BASE || window.location.origin}>
                  <div className="flex gap-2">
                    <button type="button" className="btn" onClick={sync}>
                      {t('settings.syncNow')}
                    </button>
                    <button type="button" className="btn" onClick={logout}>
                      {t('auth.logout')}
                    </button>
                  </div>
                </Row>
                <p className="text-xs text-slate-400">{t('settings.serverNote')}</p>
              </>
            ) : (
              <Row label={t('settings.signedOut')} hint={t('auth.why')}>
                <Link to="/login" className="btn-primary">
                  {t('auth.login')}
                </Link>
              </Row>
            )}
          </Section>

          <Section title={t('settings.storage')}>
            <Row label={t('settings.used')} hint={t('settings.storageHint')}>
              <span className="text-sm tabular-nums text-slate-300">{usage ? formatBytes(usage.usage) : '…'}</span>
            </Row>
          </Section>

          <Section title={t('settings.about')}>
            <Row label="Voxa" hint={version ? `${t('settings.version')} ${version}` : t(`settings.platform.${getPlatform()}`)}>
              {getPlatform() !== 'web' && (
                <div className="flex gap-2">
                  {update?.newer && (
                    <button type="button" className="btn-primary" onClick={() => installUpdate(update)}>
                      {t('settings.install', { version: update.latest })}
                    </button>
                  )}
                  <button type="button" className="btn" onClick={check} disabled={busy}>
                    {t('settings.checkUpdate')}
                  </button>
                </div>
              )}
            </Row>
            <p className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed text-amber-200">{t('about.disclaimerLong')}</p>
            <p className="text-xs text-slate-500">{t('about.libraries')}</p>
          </Section>
        </div>
      </main>
    </div>
  );
}

import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { ArrowLeft } from 'lucide-react';
import useAuthStore from '../store/authStore';
import { apiUrl } from '../lib/apiUrl';
import StoreLoginButton from '../components/StoreLoginButton';

export default function Login() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const login = useAuthStore((s) => s.login);
  const [mode, setMode] = useState('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const done = () => navigate('/', { replace: true });

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (mode === 'login') {
        await login(username, password);
      } else {
        const res = await fetch(apiUrl('/api/auth/register'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ username, password }),
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw Object.assign(new Error(body.error), { status: res.status });
        }
        await useAuthStore.getState().checkSession();
      }
      done();
    } catch (err) {
      setError(err.status === 401 ? t('auth.wrong') : err.status ? err.message : t('auth.unreachable'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="safe-top safe-bottom flex min-h-full flex-col overflow-y-auto">
      <header className="p-3">
        <button type="button" className="btn" onClick={done}>
          <ArrowLeft size={16} /> {t('auth.continueWithout')}
        </button>
      </header>
      <main className="flex flex-1 items-center justify-center p-6">
        <div className="w-full max-w-sm">
          <div className="mb-6 flex flex-col items-center gap-3 text-center">
            <img src="logo.png" alt="Voxa" className="h-16 w-16" />
            <h1 className="text-2xl font-semibold tracking-tight">{t('auth.title')}</h1>
            <p className="text-sm text-slate-400">{t('auth.why')}</p>
          </div>
          <StoreLoginButton
            onSignedIn={async () => {
              await useAuthStore.getState().checkSession();
              done();
            }}
          />
          <form onSubmit={submit} className="mt-4 flex flex-col gap-3">
            {/* Named also once typed in, when the placeholder is gone. */}
            <input className="field" placeholder={t('auth.username')} aria-label={t('auth.username')} value={username} onChange={(e) => setUsername(e.target.value)} autoCapitalize="none" autoCorrect="off" autoComplete="username" required />
            <input className="field" type="password" placeholder={t('auth.password')} aria-label={t('auth.password')} value={password} onChange={(e) => setPassword(e.target.value)} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} required />
            {error && <p className="text-sm text-red-400">{error}</p>}
            <button type="submit" className="btn-primary justify-center" disabled={busy}>
              {mode === 'login' ? t('auth.login') : t('auth.signup')}
            </button>
          </form>
          <button type="button" className="mt-5 w-full text-center text-sm text-slate-400 hover:text-accent" onClick={() => setMode(mode === 'login' ? 'signup' : 'login')}>
            {mode === 'login' ? t('auth.needAccount') : t('auth.haveAccount')}
          </button>
        </div>
      </main>
    </div>
  );
}

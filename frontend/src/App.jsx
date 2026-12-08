import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import useAuthStore from './store/authStore';
import useIncoming from './store/incomingStore';
import { startSyncLoop } from './lib/sync';
import { Overlays, Spinner } from './components/ui';
import ImportFlow from './components/ImportFlow';
import RequiredUpdateGate from './components/RequiredUpdateGate';
import ToothAiDialog from './components/ToothAiDialog';
import Library from './pages/Library';
import Login from './pages/Login';
import SettingsPage from './pages/SettingsPage';
import { isAndroid } from './lib/platform';

// The viewer brings in the 3D engine; the library does not need it.
const Viewer = lazy(() => import('./viewer/Viewer'));

// A file opened with the app from outside: go to the library, which imports it.
function IncomingFiles() {
  const waiting = useIncoming((s) => s.files.length + s.failed);
  const { pathname } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    if (waiting && pathname !== '/') navigate('/');
  }, [waiting, pathname, navigate]);
  return null;
}

// Android's back button goes back a screen, and leaves the app from the library.
function BackButton() {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    const app = isAndroid() ? window.Capacitor.Plugins?.App : null;
    if (!app) return undefined;
    const listener = app.addListener('backButton', () => {
      if (document.querySelector('[role=dialog]')) {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      } else if (pathname === '/') app.exitApp();
      else navigate('/');
    });
    return () => {
      Promise.resolve(listener).then((l) => l.remove());
    };
  }, [pathname, navigate]);
  return null;
}

export default function App() {
  const checkSession = useAuthStore((s) => s.checkSession);
  const user = useAuthStore((s) => s.user);

  useEffect(() => {
    checkSession({ startup: true });
  }, [checkSession]);

  // Only the cases the person chose to upload are synced.
  useEffect(() => (user?.id ? startSyncLoop(user.id) : undefined), [user?.id]);

  return (
    <>
      <Suspense
        fallback={
          <div className="flex h-full items-center justify-center">
            <Spinner />
          </div>
        }
      >
        <Routes>
          <Route path="/" element={<Library />} />
          <Route path="/case/:id" element={<Viewer />} />
          <Route path="/settings" element={<SettingsPage />} />
          <Route path="/login" element={<Login />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
      <ImportFlow />
      <ToothAiDialog />
      <IncomingFiles />
      <BackButton />
      <Overlays />
      {/* A minimum version set in Quarc Store only concerns people using the Quarc server. */}
      {user && <RequiredUpdateGate packageName="com.quarc.voxa" />}
    </>
  );
}

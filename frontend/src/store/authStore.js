import { create } from 'zustand';
import { apiUrl } from '../lib/apiUrl';
import { getPlatform } from '../lib/platform';
import { syncFromStore, watchStoreSession } from '../lib/storeSso';

// The shared Quarc login (quarc-auth), same shape as every Quarc app's auth store
// so the Quarc Store SSO kit works with it. Signing in is optional in Voxa: it is
// only needed to upload cases and see them on other devices. Everything else works
// with no account, and the installed apps then talk to no Quarc server at all.
const KEY = 'quarc_user';

const cached = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || 'null');
  } catch {
    return null;
  }
};

const useAuthStore = create((set, get) => ({
  user: cached(),
  loading: true,

  async login(username, password) {
    const res = await fetch(apiUrl('/api/auth/login'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ username, password }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw Object.assign(new Error(err.error || 'Login failed'), { status: res.status });
    }
    const user = await res.json();
    localStorage.setItem(KEY, JSON.stringify(user));
    set({ user, loading: false });
    return user;
  },

  async logout() {
    await fetch(apiUrl('/api/auth/logout'), { method: 'POST', credentials: 'include' }).catch(() => {});
    localStorage.removeItem(KEY);
    set({ user: null, loading: false });
  },

  async checkSession({ startup = false } = {}) {
    // On Android and Windows, Quarc Store (if installed) is the primary login source.
    const store = await syncFromStore();
    // Opening an installed app that nobody ever signed in to (here or in Quarc Store)
    // sends nothing anywhere. The web version is the server's own page, so it asks.
    if (startup && getPlatform() !== 'web' && !get().user && store.state !== 'signed_in') {
      set({ loading: false });
      return;
    }
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 5000);
      const res = await fetch(apiUrl('/api/auth/me'), { credentials: 'include', signal: controller.signal });
      clearTimeout(timeout);
      if (res.ok) {
        const user = await res.json();
        localStorage.setItem(KEY, JSON.stringify(user));
        set({ user, loading: false });
      } else if (res.status === 401 || res.status === 403) {
        localStorage.removeItem(KEY);
        set({ user: null, loading: false });
      } else {
        set({ loading: false });
      }
    } catch {
      // Offline: keep the last known user, the app works without the server.
      set({ user: get().user, loading: false });
    }
  },
}));

// Signing in/out in Quarc Store applies as soon as the user switches back here.
watchStoreSession(() => useAuthStore.getState().checkSession());

export default useAuthStore;

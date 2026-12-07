// macOS only. The Mac app's page is served from tauri://localhost, and WebKit
// refuses to keep a login cookie from another site for such a page. So requests
// to the Quarc server go through the app's native HTTP client instead, which
// keeps its own cookie jar. Windows, Android and the web use the normal fetch.
import { API_BASE } from './apiUrl';
import { isMacDesktop } from './platform';

export async function installServerFetch() {
  if (!isMacDesktop() || !API_BASE) return;
  const { fetch: nativeFetch } = await import('@tauri-apps/plugin-http');
  const host = new URL(API_BASE).hostname;
  const browserFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = typeof input === 'string' ? input : input?.url;
    let target;
    try {
      target = new URL(url, window.location.href);
    } catch {
      return browserFetch(input, init);
    }
    if (target.protocol !== 'https:' || target.hostname !== host) return browserFetch(input, init);
    const { credentials, ...rest } = init || {};
    return nativeFetch(target.href, rest);
  };
}

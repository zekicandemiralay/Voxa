// The Windows, Mac and Android apps carry their own copy of this page, so they
// need the server's address baked in at build time (VITE_API_URL). The web
// version is served by the server itself and uses relative paths.
export const API_BASE = import.meta.env.VITE_API_URL || '';

export function apiUrl(path) {
  return `${API_BASE}${path}`;
}

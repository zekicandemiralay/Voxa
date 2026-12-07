// Which web pages may talk to this server. The login cookie travels with
// cross-site requests (the installed apps need that), so without this any
// website the person visits could ask for their patients' records.
//
// Allowed: no Origin at all (not a browser page), the server's own page, the
// installed apps, and anything listed in ALLOWED_ORIGINS (comma separated).
const APPS = [
  'https://localhost', // Android (Capacitor)
  'capacitor://localhost',
  'http://tauri.localhost', // Windows
  'https://tauri.localhost',
  'tauri://localhost', // macOS
];

function allowedOrigin(origin, host) {
  if (APPS.includes(origin)) return true;
  const extra = (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (extra.includes(origin)) return true;
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

function originGuard(req, res, next) {
  const origin = req.headers.origin;
  if (!origin) return next();
  if (!allowedOrigin(origin, req.headers.host)) return res.status(403).json({ error: 'origin not allowed' });
  res.set('Access-Control-Allow-Origin', origin);
  res.set('Access-Control-Allow-Credentials', 'true');
  res.vary('Origin');
  if (req.method === 'OPTIONS') {
    res.set('Access-Control-Allow-Methods', 'GET,PUT,POST,DELETE');
    res.set('Access-Control-Allow-Headers', 'Content-Type');
    res.set('Access-Control-Max-Age', '600');
    return res.status(204).end();
  }
  return next();
}

module.exports = { originGuard, allowedOrigin };

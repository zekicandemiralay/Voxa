// Serves the built frontend for the end-to-end tests. /api goes to a Voxa backend
// when one is given; signing in is faked the way quarc-auth does it.
import http from 'node:http';
import { createHmac, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const DIST = fileURLToPath(new URL('../frontend/dist/', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.wasm': 'application/wasm', '.bcmap': 'application/octet-stream', '.ttf': 'font/ttf', '.pfb': 'application/octet-stream' };

export function token(secret, userId, username) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ id: userId, username, role: 'user', sid: randomUUID(), iat: now, exp: now + 86400 })}`;
  return `${body}.${createHmac('sha256', secret).update(body).digest('base64url')}`;
}

const userFrom = (req) => {
  const found = /(?:^|;\s*)token=([^;]+)/.exec(req.headers.cookie || '');
  if (!found) return null;
  try {
    return JSON.parse(Buffer.from(found[1].split('.')[1], 'base64url').toString());
  } catch {
    return null;
  }
};

export function startServer({ port, api, secret = 'e2e-secret', log = [] }) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body, headers = {}) => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith('/api/')) log.push(`${req.method} ${url.pathname}`);

    if (url.pathname === '/api/auth/me') {
      const user = userFrom(req);
      return user ? send(200, { id: user.id, username: user.username, role: 'user' }) : send(401, { error: 'Not authenticated' });
    }
    if (url.pathname === '/api/auth/login' && req.method === 'POST') {
      let raw = '';
      req.on('data', (chunk) => (raw += chunk));
      req.on('end', () => {
        const { username, password } = JSON.parse(raw || '{}');
        if (password !== 'dogru') return send(401, { error: 'wrong' });
        const id = username === 'ikinci' ? 'user-2' : 'user-1';
        send(200, { id, username, role: 'user' }, { 'set-cookie': `token=${token(secret, id, username)}; Path=/; HttpOnly` });
      });
      return undefined;
    }
    if (url.pathname === '/api/auth/logout') return send(200, { ok: true }, { 'set-cookie': 'token=; Path=/; Max-Age=0' });
    if (url.pathname.startsWith('/api/')) {
      if (!api) return send(404, { error: 'no backend' });
      const upstream = http.request(new URL(req.url, api), { method: req.method, headers: req.headers }, (from) => {
        res.writeHead(from.statusCode, from.headers);
        from.pipe(res);
      });
      upstream.on('error', () => send(502, { error: 'backend down' }));
      req.pipe(upstream);
      return undefined;
    }

    let file = normalize(join(DIST, decodeURIComponent(url.pathname)));
    if (!file.startsWith(normalize(DIST))) return send(403, {});
    if (!existsSync(file) || statSync(file).isDirectory()) file = join(DIST, 'index.html');
    res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
    return createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, log, url: `http://localhost:${port}/`, close: () => server.close() })));
}

if (process.argv[1]?.endsWith('server.mjs')) {
  startServer({ port: Number(process.env.PORT || 5190), api: process.env.API }).then((s) => console.log(s.url));
}

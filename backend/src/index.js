const express = require('express');
const cookieParser = require('cookie-parser');
const { getDb } = require('./db');
const { requireAuth } = require('./middleware/auth');
const { originGuard } = require('./middleware/origin');
const casesRoutes = require('./routes/cases');
const filesRoutes = require('./routes/files');
const { collectGarbage } = require('./services/fileStore');

function createApp() {
  // No fallback secret: with a guessable one anyone could sign themselves in.
  if (!process.env.JWT_SECRET) throw new Error('JWT_SECRET is not set (use the same value as quarc-auth)');
  const app = express();
  app.disable('x-powered-by');
  app.use(originGuard);
  app.use((_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => res.json({ ok: true, service: 'voxa-backend' }));
  // A long series has a long file list.
  app.use('/api/cases', requireAuth, express.json({ limit: '20mb' }), casesRoutes);
  app.use('/api/files', requireAuth, express.json({ limit: '2mb' }), filesRoutes);

  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'request too large' });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'invalid JSON' });
    console.error(err);
    return res.status(500).json({ error: 'internal error' });
  });
  return app;
}

module.exports = { createApp };

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3012;
  const app = createApp();
  const tidy = () => {
    try {
      collectGarbage(getDb());
    } catch (err) {
      console.error(err);
    }
  };
  tidy();
  setInterval(tidy, 6 * 3600 * 1000).unref();
  app.listen(PORT, () => console.log(`Voxa backend listening on :${PORT}`));
}

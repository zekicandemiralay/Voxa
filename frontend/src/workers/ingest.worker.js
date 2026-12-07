// Unpacking and reading headers off the main thread.
import { installEngines } from './engines';
import { ingest, summarize } from '../core/ingest';

installEngines();

self.onmessage = async ({ data }) => {
  const { inputs, password, name } = data;
  try {
    let last = 0;
    const result = await ingest(inputs, {
      password,
      onProgress: (progress) => {
        const now = Date.now();
        if (now - last > 80 || progress.done === progress.total) {
          last = now;
          self.postMessage({ type: 'progress', progress });
        }
      },
    });
    const summary = await summarize(result.entries, name);
    self.postMessage({ type: 'done', ...result, summary });
  } catch (err) {
    self.postMessage({ type: 'error', code: err.code || 'failed', message: String(err.message || err) });
  }
};

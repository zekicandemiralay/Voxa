// Uploads and downloads that keep running while the person does something else.
import { create } from 'zustand';
import { downloadCase, uploadCase } from '../lib/sync';
import { toast } from '../components/ui';
import i18n from '../i18n';

const useTransfers = create(() => ({ byId: {} }));

const set = (id, value) =>
  useTransfers.setState((s) => {
    const byId = { ...s.byId };
    if (value) byId[id] = value;
    else delete byId[id];
    return { byId };
  });

async function run(id, kind, job) {
  if (useTransfers.getState().byId[id]) return;
  const controller = new AbortController();
  set(id, { kind, done: 0, total: 0, cancel: () => controller.abort() });
  let last = 0;
  try {
    await job({
      signal: controller.signal,
      onProgress: (p) => {
        const now = Date.now();
        if (now - last < 100 && p.done < p.total) return;
        last = now;
        set(id, { ...useTransfers.getState().byId[id], ...p });
      },
    });
    toast(i18n.t(kind === 'upload' ? 'sync.uploaded' : 'sync.downloaded'));
  } catch (err) {
    if (err.name !== 'AbortError') toast(i18n.t(`sync.error.${err.code || 'request'}`, { defaultValue: i18n.t('sync.error.request') }), { error: true });
  } finally {
    set(id, null);
  }
}

export const startUpload = (id, userId) => run(id, 'upload', (options) => uploadCase(id, userId, options));
export const startDownload = (id) => run(id, 'download', (options) => downloadCase(id, options));

export default useTransfers;

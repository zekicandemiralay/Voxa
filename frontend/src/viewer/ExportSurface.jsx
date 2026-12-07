// Turning the scan into an STL surface (for 3D printing or CAD).
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import useViewer from './viewerStore';
import { Modal, Progress, toast } from '../components/ui';
import { presetsFor3d, rendering } from './presets3d';
import { runSurface } from '../lib/tasks';
import { writeStl } from '../core/stl';
import { safeName, saveBlob } from '../lib/saveFile';
import { isTouchDevice } from '../lib/platform';

export default function ExportSurface({ onClose }) {
  const { t } = useTranslation();
  const volume = useViewer((s) => s.volume);
  const stats = useViewer((s) => s.stats);
  const title = useViewer((s) => s.record.title);
  const current = useViewer((s) => s.render);
  const surfaces = presetsFor3d(volume.meta).filter((id) => id !== 'mip' && id !== 'volume');
  const voxels = volume.dims.reduce((a, b) => a * b, 1);
  const [preset, setPreset] = useState(surfaces.includes(current.preset) ? current.preset : surfaces[0]);
  const [factor, setFactor] = useState(voxels > (isTouchDevice() ? 20e6 : 60e6) ? 2 : 1);
  const [progress, setProgress] = useState(null);
  const abort = useRef(null);

  const close = () => {
    abort.current?.abort();
    onClose();
  };

  const start = async () => {
    abort.current = new AbortController();
    setProgress({ done: 0, total: 1 });
    try {
      const shift = preset === current.preset ? current.shift : 0;
      const { iso } = rendering(volume.meta, stats, { preset, shift });
      const positions = await runSurface(volume, iso, factor, { signal: abort.current.signal, onProgress: setProgress });
      if (!positions.length) {
        toast(t('export.empty'), { error: true });
        setProgress(null);
        return;
      }
      await saveBlob(new Blob([writeStl(positions)], { type: 'model/stl' }), `${safeName(title)}-${preset}.stl`);
      onClose();
    } catch (err) {
      if (err.name === 'AbortError') return;
      console.error(err);
      toast(t(/too-many/.test(err.message) ? 'export.tooBig' : 'viewer.saveFailed'), { error: true });
      setProgress(null);
    }
  };

  return (
    <Modal open onClose={close} title={t('export.surface')}>
      <div className="space-y-4 p-5 text-sm">
        <p className="text-slate-400">{t('export.surfaceHint')}</p>
        <label className="block">
          <span className="mb-1 block text-slate-300">{t('viewer.render')}</span>
          <select className="field" value={preset} onChange={(e) => setPreset(e.target.value)} disabled={!!progress}>
            {surfaces.map((id) => (
              <option key={id} value={id}>
                {t(`viewer.preset3d.${id}`)}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="mb-1 block text-slate-300">{t('export.detail')}</span>
          <select className="field" value={factor} onChange={(e) => setFactor(Number(e.target.value))} disabled={!!progress}>
            <option value={1}>{t('export.full')}</option>
            <option value={2}>{t('export.half')}</option>
            <option value={3}>{t('export.third')}</option>
          </select>
        </label>
        {progress ? (
          <Progress label={t('export.working')} done={progress.done} total={progress.total} />
        ) : (
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={close}>
              {t('common.cancel')}
            </button>
            <button type="button" className="btn-primary" onClick={start}>
              {t('export.save')}
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}

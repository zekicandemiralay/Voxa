// Decoding and stacking a volume off the main thread, plus its histogram.
import { installEngines } from './engines';
import { loadVolume } from '../core/dicom/series';
import { analyse } from '../core/window';
import { isosurface } from '../core/mesh';
import { Volume } from '../core/volume';

installEngines();

const parts = (v) => ({ dims: v.dims, spacing: v.spacing, origin: v.origin, axes: v.axes, data: v.data, meta: v.meta });

self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'load') {
      const { series, blobs } = data;
      let last = 0;
      const volume = await loadVolume(
        series,
        async (key) => new Uint8Array(await blobs.get(key).arrayBuffer()),
        (done, total) => {
          const now = Date.now();
          if (now - last > 80 || done === total) {
            last = now;
            self.postMessage({ type: 'progress', done, total });
          }
        }
      );
      const stats = analyse(volume);
      self.postMessage({ type: 'done', volume: parts(volume), stats }, [volume.data.buffer]);
    } else if (data.type === 'surface') {
      // Surface export: the volume is copied in (the viewer keeps using its own).
      let volume = new Volume(data.volume);
      if (data.downsample > 1) volume = volume.downsample(data.downsample);
      const positions = isosurface(volume, data.iso, {
        onProgress: (done, total) => done % 10 === 0 && self.postMessage({ type: 'progress', done, total }),
      });
      self.postMessage({ type: 'done', positions }, [positions.buffer]);
    }
  } catch (err) {
    self.postMessage({ type: 'error', code: err.code || (err instanceof RangeError ? 'memory' : 'failed'), message: String(err.message || err), detail: err.detail });
  }
};

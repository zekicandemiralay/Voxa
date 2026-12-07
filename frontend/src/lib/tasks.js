// Running the workers as promises.
import IngestWorker from '../workers/ingest.worker.js?worker';
import VolumeWorker from '../workers/volume.worker.js?worker';
import { Volume } from '../core/volume';

function run(Worker, message, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const worker = new Worker();
    const stop = () => {
      worker.terminate();
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      stop();
      reject(new DOMException('Aborted', 'AbortError'));
    };
    if (signal?.aborted) return abort();
    signal?.addEventListener('abort', abort);
    worker.onmessage = ({ data }) => {
      if (data.type === 'progress') {
        onProgress?.(data.progress || data);
        return;
      }
      stop();
      if (data.type === 'done') resolve(data);
      else reject(Object.assign(new Error(data.message), { code: data.code, detail: data.detail }));
    };
    worker.onerror = (event) => {
      stop();
      reject(Object.assign(new Error(event.message || 'worker failed'), { code: 'memory' }));
    };
    worker.postMessage(message);
  });
}

export const runIngest = (inputs, { password, name, ...options } = {}) => run(IngestWorker, { inputs, password, name }, options);

export async function runLoadVolume(series, blobs, options) {
  const { volume, stats } = await run(VolumeWorker, { type: 'load', series, blobs }, options);
  return { volume: new Volume(volume), stats };
}

export async function runSurface(volume, iso, downsample, options) {
  const { dims, spacing, origin, axes, data, meta } = volume;
  const { positions } = await run(VolumeWorker, { type: 'surface', volume: { dims, spacing, origin, axes, data, meta }, iso, downsample }, options);
  return positions;
}

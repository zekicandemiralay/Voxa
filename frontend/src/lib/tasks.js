// Running the workers as promises.
import IngestWorker from '../workers/ingest.worker.js?worker';
import VolumeWorker from '../workers/volume.worker.js?worker';
import { Volume } from '../core/volume';
import { workingFactor } from '../core/jaws';
import { cropVolume } from '../core/autofit';
import { fitBox, worthFitting } from '../core/toothEdges';

function run(Worker, message, { onProgress, signal, transfer = [] } = {}) {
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
    worker.postMessage(message, transfer);
  });
}

export const runIngest = (inputs, { password, name, ...options } = {}) => run(IngestWorker, { inputs, password, name }, options);

export async function runLoadVolume(series, blobs, options) {
  const { volume, stats } = await run(VolumeWorker, { type: 'load', series, blobs }, options);
  return { volume: new Volume(volume), stats };
}

/** The positions are copied: the viewer keeps drawing its own. */
export async function runTeeth(positions, { jaw, flip }, options) {
  const { found } = await run(VolumeWorker, { type: 'teeth', positions, jaw, flip }, options);
  return found;
}

const parts = ({ dims, spacing, origin, axes, data, meta }) => ({ dims, spacing, origin, axes, data, meta });

/**
 * One surface per tooth, from the network's answer ({ answer, dims }) or from grids
 * made from it before ({ parts }). grid = { start, step } of core/toothAi.js regionImage.
 * With `least` (the smallest fall in density that counts as an edge) each tooth also
 * comes back fitted to the CT's edges, where the CT is fine enough (core/toothEdges.js).
 */
export async function runToothSurfaces(volume, { grid, answer, dims, parts: known, least }, options) {
  const geometry = { dims: volume.dims, spacing: volume.spacing, origin: volume.origin, axes: volume.axes };
  // A copy of the part around the teeth, handed over rather than copied twice.
  const ct = least > 0 && worthFitting(volume) ? parts(cropVolume(volume, fitBox(volume, grid, answer ? dims : null, known))) : null;
  const result = await run(VolumeWorker, { type: 'toothAi', volume: geometry, grid, answer, dims, parts: known, ct, least }, { ...options, transfer: ct ? [ct.data.buffer] : [] });
  return { parts: result.parts, surfaces: result.surfaces, fitted: result.fitted };
}

/** `only` = { separation, parts } keeps just those parts of a separated scan. */
export async function runSurface(volume, iso, downsample, { only, ...options } = {}) {
  const { positions } = await run(VolumeWorker, { type: 'surface', volume: parts(volume), iso, downsample, only }, options);
  return positions;
}

/**
 * Places a surface scan on a CT (core/autofit.js). `volume` is a copy of the part with
 * the teeth, made for this call: its values are handed over, not copied again.
 */
export async function runAutoFit(volume, request, options) {
  const { fit } = await run(VolumeWorker, { type: 'autofit', volume: parts(volume), ...request }, { ...options, transfer: [volume.data.buffer] });
  return fit;
}

/** scans = [{ path, positions, matrix, flip }] against teeth = [{ fdi, positions }]. */
export async function runCompare(scans, teeth, options) {
  const { results } = await run(VolumeWorker, { type: 'compare', scans, teeth }, options);
  return results;
}

/** The scan is shrunk before it is sent: a full cone-beam scan is too large to copy. */
export async function runJaws(volume, levels, options) {
  const small = volume.downsample(workingFactor(volume));
  const { separation } = await run(VolumeWorker, { type: 'jaws', volume: parts(small), levels }, options);
  return separation;
}

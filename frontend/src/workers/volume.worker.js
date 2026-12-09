// The heavy work, off the main thread: decoding and stacking a volume, turning it
// into a surface, separating the jaws, finding the teeth on a scan, placing a scan
// on a CT, and drawing and comparing the teeth the optional tooth finder found.
import { installEngines } from './engines';
import { loadVolume } from '../core/dicom/series';
import { analyse } from '../core/window';
import { isosurface } from '../core/mesh';
import { findToothRegions } from '../core/teeth';
import { onlyParts, separateJaws } from '../core/jaws';
import { decodeTeeth, smoothSurface, toothSurface } from '../core/toothAi';
import { fitToEdges, otherParts } from '../core/toothEdges';
import { Volume } from '../core/volume';
import { autoFit } from '../core/autofit';
import { compareScan } from '../core/compare';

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
      if (data.only) volume = onlyParts(volume, data.only.separation, data.only.parts);
      const positions = isosurface(volume, data.iso, {
        onProgress: (done, total) => done % 10 === 0 && self.postMessage({ type: 'progress', done, total }),
      });
      self.postMessage({ type: 'done', positions }, [positions.buffer]);
    } else if (data.type === 'jaws') {
      const separation = separateJaws(new Volume(data.volume), data.levels, {
        onProgress: (done, total) => self.postMessage({ type: 'progress', done, total }),
      });
      self.postMessage({ type: 'done', separation }, [separation.labels.buffer]);
    } else if (data.type === 'toothAi') {
      // The geometry of the whole scan, and (when it is finer than the network's grid)
      // the values of the part around the teeth.
      const volume = new Volume({ ...data.volume, data: new Uint8Array(0) });
      const ct = data.ct ? new Volume(data.ct) : null;
      const parts = data.parts || decodeTeeth(data.answer, data.dims);
      const others = ct && otherParts(parts, data.grid, volume);
      const fitted = [];
      const surfaces = parts.map((part, n) => {
        const positions = smoothSurface(toothSurface(part, data.grid, volume));
        // Crowns, bridges and implants stay as the network drew them: metal blurs the CT.
        fitted[n] = ct && part.kind === 'tooth' && positions.length ? fitToEdges(positions, ct, { least: data.least, blocked: others(n) }).positions : null;
        self.postMessage({ type: 'progress', done: n + 1, total: parts.length });
        return positions;
      });
      self.postMessage({ type: 'done', parts, surfaces, fitted }, [...surfaces, ...fitted.filter(Boolean)].map((s) => s.buffer));
    } else if (data.type === 'teeth') {
      const found = findToothRegions(data.positions, { jaw: data.jaw, flip: data.flip });
      self.postMessage({ type: 'done', found }, [found.region.buffer]);
    } else if (data.type === 'autofit') {
      const { positions, flip, levels, teeth, separation } = data;
      const volume = new Volume(data.volume);
      const attempt = (jaws) => {
        const scans = jaws.map((jaw) => ({ jaw, found: findToothRegions(positions, { jaw, flip }) }));
        return autoFit({ volume, positions, scans, levels, teeth, separation });
      };
      let fit;
      try {
        fit = attempt(data.jaws);
      } catch (err) {
        // A file name can be wrong about the jaw.
        if (err.code !== 'no-fit' || !data.otherwise) throw err;
        fit = attempt([data.otherwise]);
      }
      self.postMessage({ type: 'done', fit });
    } else if (data.type === 'compare') {
      const results = data.scans.map(({ path, positions, matrix, flip }, n) => {
        // The numbering does not matter here, only where the crowns are.
        const found = findToothRegions(positions, { jaw: 'upper', flip });
        const result = { path, ...compareScan({ positions, region: found.region, matrix, teeth: data.teeth, up: found.up }) };
        self.postMessage({ type: 'progress', done: n + 1, total: data.scans.length });
        return result;
      });
      self.postMessage({ type: 'done', results }, results.map((r) => r.colors.buffer));
    }
  } catch (err) {
    self.postMessage({ type: 'error', code: err.code || (err instanceof RangeError ? 'memory' : 'failed'), message: String(err.message || err), detail: err.detail });
  }
};

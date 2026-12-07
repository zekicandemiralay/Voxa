// Running the jaw separation for the CT on screen, and how its result is drawn.
import useViewer from './viewerStore';
import { jawLevels } from './presets3d';
import { runJaws } from '../lib/tasks';
import { LABEL } from '../core/jaws';

export const JAW_COLORS = { upper: '#6ea8ff', lower: '#f2a25c', teeth: '#fbf8ea' };

export const JAW_PARTS = {
  upper: [LABEL.upper, LABEL.upperTooth],
  lower: [LABEL.lower, LABEL.lowerTooth],
};

/** What the renderer is told: for each label whether it shows, and its colour. */
export function drawnParts(show, colors) {
  return {
    // in the order of LABEL: neither, upper, lower, upper tooth, lower tooth
    shown: [show.other, show.upper, show.lower, show.upper, show.lower],
    colors: colors === 'detailed' ? [null, JAW_COLORS.upper, JAW_COLORS.lower, JAW_COLORS.teeth, JAW_COLORS.teeth] : null,
  };
}

let running = null;

export function stopSeparation() {
  running?.abort();
  running = null;
}

export function separate() {
  const { volume, stats, seriesId, render } = useViewer.getState();
  if (!volume) return;
  stopSeparation();
  const controller = new AbortController();
  running = controller;
  const update = (jaws) => {
    if (!controller.signal.aborted && useViewer.getState().seriesId === seriesId) useViewer.getState().set({ jaws: { seriesId, ...jaws } });
  };
  update({ status: 'busy', done: 0, total: 6 });
  // The jaws show on a bone surface; skin or X-ray looks would hide the point of it.
  if (!['bone', 'teeth'].includes(render.preset)) useViewer.getState().set({ render: { ...render, preset: 'bone', shift: 0 } });
  // A moment for the progress bar to appear before the scan is shrunk.
  setTimeout(() => {
    if (controller.signal.aborted) return;
    runJaws(volume, jawLevels(volume.meta, stats), { signal: controller.signal, onProgress: (p) => update({ status: 'busy', done: p.done, total: p.total }) }).then(
      (result) => update({ status: 'done', result }),
      (err) => {
        if (err.name === 'AbortError') return;
        console.error(err);
        update({ status: 'failed', code: err.code || 'failed' });
      }
    );
  }, 60);
}

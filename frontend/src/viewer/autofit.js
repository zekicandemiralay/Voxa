// Gathering what auto fit needs from the CT and the scan on screen (core/autofit.js
// does the work, in a worker).
import useViewer from './viewerStore';
import { jawLevels, thresholds } from './presets3d';
import { runAutoFit, runJaws } from '../lib/tasks';
import { cropVolume } from '../core/autofit';
import { toothRegion } from '../core/toothAi';
import { JAWS, guessJaw } from '../core/teeth';

const pause = () => new Promise((resolve) => setTimeout(resolve, 40)); // let the screen repaint

export async function autoPlace(path, { signal }) {
  const { volume, stats, seriesId, meshes, teeth, jaws, toothAi } = useViewer.getState();
  const positions = meshes[path]?.positions;
  const levels = jawLevels(volume.meta, stats);

  // The jaws tell where each row of teeth is; auto fit manages without them too.
  let separation = jaws?.seriesId === seriesId ? jaws.result : null;
  if (!separation) {
    try {
      separation = await runJaws(volume, levels, { signal });
    } catch (err) {
      if (err.name === 'AbortError') throw err;
    }
  }
  await pause();
  signal.throwIfAborted();
  const crop = cropVolume(volume, toothRegion(volume, { separation, enamel: levels.enamel }));

  const chosen = JAWS.includes(teeth[path]?.jaw) ? teeth[path].jaw : null;
  const jaw = chosen || guessJaw(path);
  const drawn = toothAi?.seriesId === seriesId ? toothAi.list?.filter((item) => item.kind === 'tooth') : null;
  const t = thresholds(volume.meta, stats);
  return runAutoFit(
    crop,
    {
      positions,
      flip: !!teeth[path]?.flip,
      jaws: jaw ? [jaw] : JAWS,
      otherwise: jaw && !chosen ? JAWS.find((other) => other !== jaw) : null,
      levels: { teeth: t.teeth, soft: t.skin, enamel: levels.enamel },
      teeth: drawn?.length ? drawn.map(({ fdi, positions: surface }) => ({ fdi, positions: surface })) : null,
      separation,
    },
    { signal }
  );
}

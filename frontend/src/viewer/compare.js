// Holding the placed surface scans against the teeth the optional tooth finder drew
// (core/compare.js does the work, in a worker). Nothing of this is saved.
import useViewer from './viewerStore';
import { meshFiles } from './meshes';
import { runCompare } from '../lib/tasks';

/** The scans placed on the CT, and a key that changes when any placing does. */
export function placedScans(state) {
  const paths = meshFiles(state.record)
    .map((file) => file.path)
    .filter((path) => state.transforms[path]?.matrix);
  return { paths, key: paths.map((path) => `${path}:${state.transforms[path].matrix.join(',')}`).join('|') };
}

/** The comparison that still matches what is on screen, or null. */
export function currentCompare(state) {
  const compare = state.compare;
  if (!compare || compare.seriesId !== state.seriesId || state.toothAi?.list !== compare.list) return null;
  return compare.key === placedScans(state).key ? compare : null;
}

let running = null;

export function stopCompare() {
  running?.abort();
  running = null;
  useViewer.getState().set({ compare: null });
}

export async function compareWithTeeth() {
  const state = useViewer.getState();
  const list = state.toothAi?.list;
  const { paths, key } = placedScans(state);
  if (!list || !paths.length) return;
  running?.abort();
  const controller = new AbortController();
  running = controller;
  const mine = { seriesId: state.seriesId, key, list, token: controller };
  state.set({ compare: { ...mine, status: 'busy' } });
  const update = (patch) => {
    if (!controller.signal.aborted && useViewer.getState().compare?.token === controller) useViewer.getState().set({ compare: { ...mine, ...patch } });
  };
  try {
    const scans = paths
      .filter((path) => state.meshes[path]?.positions)
      .map((path) => ({ path, positions: state.meshes[path].positions, matrix: state.transforms[path].matrix, flip: !!state.teeth[path]?.flip }));
    const teeth = list.filter((item) => item.kind === 'tooth').map(({ fdi, positions }) => ({ fdi, positions }));
    const results = (await runCompare(scans, teeth, { signal: controller.signal })).filter((result) => result.all);
    if (!results.length) throw Object.assign(new Error('nothing to compare'), { code: 'nothing' });
    // With the bite closed one jaw hides the other's biting side: one at a time.
    results.sort((a, b) => (a.jaw === b.jaw ? 0 : a.jaw === 'upper' ? -1 : 1));
    update({ status: 'done', results, shown: results[0].path });
  } catch (err) {
    if (err.name === 'AbortError') return;
    if (err.code !== 'nothing') console.error(err);
    update({ status: 'failed', code: err.code || 'failed' });
  }
}

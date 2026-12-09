// Running the optional tooth finder on the CT on screen, and what the views draw of
// it: scan → the region with the teeth → the network (in the app) → one surface each.
import useViewer from './viewerStore';
import { jawLevels, thresholds } from './presets3d';
import { toothColor } from './dental';
import { runJaws, runToothSurfaces } from '../lib/tasks';
import { teethBridge } from '../lib/teethAi';
import { forgetTeeth, saveTeeth, savedTeeth } from '../lib/toothCache';
import { safeName, saveBlob } from '../lib/saveFile';
import { regionImage, toothRegion } from '../core/toothAi';
import { writeStl } from '../core/stl';

export const RESTORATION_COLORS = { bridge: '#b9a58c', crown: '#e5e7eb', implant: '#8ea2b8' };

let job = null; // the work under way: { controller, running (inside the network) }
let engine = Promise.resolve(); // settles when the network has really stopped

/** Stops whatever is being worked out (not a download of the model). */
export function stopToothAi() {
  if (!job) return;
  const { controller, running } = job;
  job = null;
  controller.abort();
  if (running) teethBridge()?.cancel();
  const state = useViewer.getState();
  if (state.toothAi?.status === 'busy') state.set({ toothAi: null });
}

/**
 * Where a tooth's number is written: on its crown, a little in from the biting end, so
 * that the numbers of closed jaws do not land on top of each other.
 */
function labelPoint(part, positions) {
  let level = null;
  if (part.kind === 'tooth') {
    let low = Infinity;
    let high = -Infinity;
    for (let i = 2; i < positions.length; i += 3) {
      low = Math.min(low, positions[i]);
      high = Math.max(high, positions[i]);
    }
    const inward = Math.min(4, (high - low) / 2);
    level = part.fdi < 30 ? low + inward : high - inward; // upper teeth bite downwards
  }
  const sum = [0, 0, 0];
  let count = 0;
  for (let i = 0; i < positions.length; i += 3) {
    if (level !== null && Math.abs(positions[i + 2] - level) > 1) continue;
    for (let a = 0; a < 3; a++) sum[a] += positions[i + a];
    count++;
  }
  return sum.map((v) => v / Math.max(1, count));
}

// `positions` is the surface in use: fitted to the CT's edges, or the network's own.
const surfaceOf = (item, edges) => (edges && item.fitted) || item.network;

const describe = ({ parts, surfaces, fitted }) =>
  parts
    .map((part, n) => ({
      key: part.kind === 'tooth' ? String(part.fdi) : part.kind,
      kind: part.kind,
      fdi: part.fdi,
      mm3: part.mm3,
      color: part.kind === 'tooth' ? toothColor(part.fdi) : RESTORATION_COLORS[part.kind],
      network: surfaces[n],
      fitted: fitted?.[n] || null,
      label: labelPoint(part, surfaces[n]),
    }))
    .filter((item) => item.network.length)
    .map((item) => ({ ...item, positions: surfaceOf(item, useViewer.getState().toothAiEdges) }));

/** Switches between the surfaces fitted to the CT's edges and the network's own. */
export function setToothEdges(on) {
  const { toothAi, set } = useViewer.getState();
  const list = toothAi?.list?.map((item) => ({ ...item, positions: surfaceOf(item, on) }));
  set({ toothAiEdges: on, ...(list ? { toothAi: { ...toothAi, list } } : {}) });
}

// A fall in density smaller than this is not taken for the edge of a tooth.
function leastFall() {
  const { volume, stats } = useViewer.getState();
  const { teeth, skin } = thresholds(volume.meta, stats);
  return 0.2 * (teeth - skin);
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 40)); // let the screen repaint

/** Starts a piece of work that ends if another scan is put on screen or the case is closed. */
async function work(task) {
  if (job) return;
  const { seriesId } = useViewer.getState();
  const mine = { controller: new AbortController(), running: false };
  job = mine;
  const leave = useViewer.subscribe((s) => s.seriesId !== seriesId && stopToothAi());
  const update = (toothAi) => job === mine && useViewer.getState().set({ toothAi: toothAi && { seriesId, ...toothAi } });
  const check = () => mine.controller.signal.throwIfAborted();
  try {
    await task({ job: mine, signal: mine.controller.signal, update, check });
  } catch (err) {
    if (err.name === 'AbortError' || err.code === 'cancelled') update(null);
    else {
      console.error(err);
      update({ status: 'failed', code: err.code || 'failed' });
    }
  } finally {
    leave();
    if (job === mine) job = null;
  }
}

export function findTeethInCt() {
  const bridge = teethBridge();
  const { volume, stats, seriesId, record, jaws } = useViewer.getState();
  if (!bridge || !volume) return Promise.resolve();
  return work(async ({ job: mine, signal, update, check }) => {
    update({ status: 'busy', phase: 'prepare' });
    await pause();
    const levels = jawLevels(volume.meta, stats);
    // The jaws tell where the teeth are; without them the densest material does.
    let separation = jaws?.seriesId === seriesId ? jaws.result : null;
    if (!separation) {
      try {
        separation = await runJaws(volume, levels, { signal });
      } catch (err) {
        if (err.name === 'AbortError') throw err;
      }
    }
    check();
    await pause();
    const region = toothRegion(volume, { separation, enamel: levels.enamel });
    const { image, dims, start, step } = regionImage(volume, region);
    check();

    update({ status: 'busy', phase: 'run', done: 0, total: 0 });
    // A run that was stopped goes on to the end of the block it was in: wait for that.
    await engine;
    check();
    mine.running = true;
    const running = bridge.run(image, dims, ({ done, total }) => update({ status: 'busy', phase: 'run', done, total }));
    engine = running.then(
      () => {},
      () => {}
    );
    const answer = await running;
    mine.running = false;
    check();

    update({ status: 'busy', phase: 'draw', done: 0, total: 0 });
    const grid = { start, step };
    const drawn = await runToothSurfaces(volume, { grid, answer, dims, least: leastFall() }, { signal, onProgress: (p) => update({ status: 'busy', phase: 'draw', done: p.done, total: p.total }) });
    const { parts } = drawn;
    if (!parts.length) throw Object.assign(new Error('nothing found'), { code: 'no-teeth' });
    await saveTeeth(record.id, seriesId, volume, { grid, parts }).catch((err) => console.error(err));
    check();
    useViewer.getState().set({ toothAiHidden: {}, toothAiView: 'teeth' });
    update({ status: 'done', list: describe(drawn) });
  });
}

/** What was found before in the scan on screen, if anything. It is not shown until asked for. */
export async function showSavedTeeth() {
  const { volume, seriesId, record, toothAi } = useViewer.getState();
  if (!volume || !record || toothAi?.seriesId === seriesId) return;
  const saved = await savedTeeth(record.id, seriesId, volume).catch((err) => console.error(err));
  if (!saved || useViewer.getState().seriesId !== seriesId) return;
  await work(async ({ signal, update }) => {
    const drawn = await runToothSurfaces(volume, { ...saved, least: leastFall() }, { signal });
    useViewer.getState().set({ toothAiHidden: {}, toothAiView: 'scan' });
    update({ status: 'done', list: describe(drawn) });
  });
}

export async function discardTeeth() {
  const { record, seriesId } = useViewer.getState();
  useViewer.getState().set({ toothAi: null, toothAiHidden: {} });
  await forgetTeeth(record.id, seriesId).catch((err) => console.error(err));
}

/** The teeth that are drawn right now, or an empty list. */
export function shownTeeth(state) {
  const found = state.toothAi?.seriesId === state.seriesId ? state.toothAi?.list : null;
  if (!found || state.toothAiView === 'scan') return [];
  return found.filter((item) => !state.toothAiHidden[item.key]);
}

// In the saved file each triangle says what it belongs to: a tooth's number, or these.
const MARK = { bridge: 1, crown: 2, implant: 3 };

export async function saveTeethStl() {
  const state = useViewer.getState();
  const items = (state.toothAi?.list || []).filter((item) => !state.toothAiHidden[item.key]);
  if (!items.length) return null;
  const positions = new Float32Array(items.reduce((n, item) => n + item.positions.length, 0));
  const marks = new Uint16Array(positions.length / 9);
  let at = 0;
  for (const item of items) {
    positions.set(item.positions, at);
    marks.fill(item.kind === 'tooth' ? item.fdi : MARK[item.kind], at / 9, (at + item.positions.length) / 9);
    at += item.positions.length;
  }
  const name = items.length === 1 ? `tooth-${items[0].key}` : 'teeth';
  const fitted = items.some((item) => item.fitted && item.positions === item.fitted);
  const title = `Voxa teeth, ${fitted ? 'edges fitted to the CT' : 'as the model drew them'}`;
  return saveBlob(new Blob([writeStl(positions, null, { marks, title })], { type: 'model/stl' }), `${safeName(state.record.title)}-${name}.stl`);
}

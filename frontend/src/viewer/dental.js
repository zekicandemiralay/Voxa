// The teeth of the surface scans in the open case: finding them, what the person
// has corrected, and how they are coloured.
import { useEffect, useMemo, useRef } from 'react';
import useViewer from './viewerStore';
import { runTeeth } from '../lib/tasks';
import { JAWS, jawFiles, toothWidth } from '../core/teeth';
import { ARCH_ORDER, automaticEnds, sameEnds, shiftNumbers, stepTooth } from '../core/bolton';
import { add, cross, dot, normalize, scale, sub } from '../core/vec';

export const GUM_COLOR = '#c99b94';

// By place in the arch, so neighbours always differ and opposite teeth match.
const PALETTE = ['#8e6cff', '#2dd4bf', '#f97316', '#38bdf8', '#facc15', '#ec4899', '#4ade80', '#ef4444', '#3b82f6', '#a3e635', '#d946ef', '#fb923c', '#22d3ee', '#fde047', '#10b981', '#a78bfa'];

export function toothColor(fdi) {
  const jaw = fdi < 30 ? 'upper' : 'lower';
  return PALETTE[ARCH_ORDER[jaw].indexOf(Number(fdi))] || GUM_COLOR;
}

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** Per-corner colours (RGB bytes) from per-corner tooth numbers (0 = gum). */
export function toothColorArray(numbers) {
  const table = new Map();
  const out = new Uint8Array(numbers.length * 3);
  for (let c = 0; c < numbers.length; c++) {
    let color = table.get(numbers[c]);
    if (!color) {
      color = rgb(numbers[c] ? toothColor(numbers[c]) : GUM_COLOR);
      table.set(numbers[c], color);
    }
    out[c * 3] = color[0];
    out[c * 3 + 1] = color[1];
    out[c * 3 + 2] = color[2];
  }
  return out;
}

/** { upper: path|null, lower: path|null } for the case's STL files. */
export function useJawFiles(models) {
  const teeth = useViewer((s) => s.teeth);
  return useMemo(() => jawFiles(models.map((m) => m.path), teeth), [models, teeth]);
}

const analysisKey = (jaw, setting) => `${jaw}:${!!setting?.flip}`;

/**
 * What is known about one jaw: the analysis, the teeth as they stand, and their widths.
 * `placed` leaves out an end that is still being dragged (`draft`); `teeth` has it.
 * `proposed` has, under each tooth's present number, the ends the program found there.
 */
export function jawState(jaw, path, found, setting, draft) {
  if (!path) return { path: null, status: 'none', found: null, placed: {}, teeth: {}, widths: {}, proposed: {}, manual: false };
  // Only an analysis made for this jaw, this way up, counts.
  const entry = found[path]?.key === analysisKey(jaw, setting) ? found[path] : null;
  const result = entry?.status === 'done' ? entry.found : null;
  const manual = !!setting?.points;
  const placed = result ? setting?.points || result.teeth : {};
  const teeth = result && draft?.path === path ? { ...placed, [draft.fdi]: draft.points } : placed;
  const widths = {};
  for (const [fdi, points] of Object.entries(teeth)) widths[fdi] = toothWidth(points, result.up);
  const proposed = {};
  for (const [fdi, points] of Object.entries(placed)) proposed[fdi] = automaticEnds(points, result.teeth);
  return { path, status: entry?.status || 'busy', found: result, placed, teeth, widths, proposed, manual };
}

/** Both jaws at once. */
export function useDentition(models) {
  const jaws = useJawFiles(models);
  const found = useViewer((s) => s.teethFound);
  const settings = useViewer((s) => s.teeth);
  const draft = useViewer((s) => s.toothDraft);
  return useMemo(
    () => Object.fromEntries(JAWS.map((jaw) => [jaw, jawState(jaw, jaws[jaw], found, settings[jaws[jaw]], draft)])),
    [jaws, found, settings, draft]
  );
}

/** Looks for teeth in every scan that is a jaw, once its file is loaded. */
export function useToothFinding(models) {
  const jaws = useJawFiles(models);
  const meshes = useViewer((s) => s.meshes);
  const settings = useViewer((s) => s.teeth);
  const running = useRef(new Map()); // path -> AbortController

  useEffect(() => {
    for (const jaw of JAWS) {
      const path = jaws[jaw];
      const positions = path && meshes[path]?.positions;
      if (!positions) continue;
      const flip = !!settings[path]?.flip;
      const key = analysisKey(jaw, settings[path]);
      if (useViewer.getState().teethFound[path]?.key === key) continue;
      running.current.get(path)?.abort();
      const controller = new AbortController();
      running.current.set(path, controller);
      useViewer.getState().setTeethFound(path, { key, status: 'busy' });
      runTeeth(positions, { jaw, flip }, { signal: controller.signal }).then(
        (found) => !controller.signal.aborted && useViewer.getState().setTeethFound(path, { key, status: 'done', found }),
        (err) => {
          if (err.name === 'AbortError') return;
          console.error(err);
          useViewer.getState().setTeethFound(path, { key, status: 'failed' });
        }
      );
    }
  }, [jaws, meshes, settings]);

  // Leaving the view stops unfinished work, so that coming back starts it again.
  useEffect(() => {
    const tasks = running.current;
    return () => {
      for (const [path, controller] of tasks) {
        controller.abort();
        if (useViewer.getState().teethFound[path]?.status === 'busy') useViewer.getState().setTeethFound(path, null);
      }
      tasks.clear();
      useViewer.getState().set({ toothSelected: null, toothPick: null, toothDraft: null, look: null });
    };
  }, []);
}

const middle = ([a, b]) => scale(add(a, b), 0.5);
const average = (points) => scale(points.reduce(add, [0, 0, 0]), 1 / points.length);

/** From the biting side, front teeth at the top of the screen. */
export function occlusalView(jaw) {
  const from = jaw.found.up;
  const flat = (v) => sub(v, scale(from, dot(v, from)));
  const entries = Object.entries(jaw.teeth);
  let up = null;
  const front = entries.filter(([fdi]) => fdi % 10 <= 2);
  if (front.length && entries.length > front.length) {
    const towards = flat(sub(average(front.map(([, p]) => middle(p))), average(entries.map(([, p]) => middle(p)))));
    if (Math.hypot(...towards) > 1) up = normalize(towards);
  }
  up ||= normalize(cross(Math.abs(from[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0], from));
  return { from, up, at: Date.now() };
}

const CLOSE_UP = 11; // mm from the middle of a tooth to the nearer edge of the screen

/** The biting side of a jaw, close up on one tooth where that is marked. */
export function toothView(jaw, fdi) {
  const view = occlusalView(jaw);
  const points = jaw.teeth[fdi];
  return points ? { ...view, focus: { point: middle(points), half: CLOSE_UP } } : view;
}

/** Selects a tooth and shows it. */
export function focusTooth(jaw, fdi) {
  useViewer.getState().set({ toothSelected: { path: jaw.path, fdi }, toothPick: null, toothDraft: null, look: toothView(jaw, fdi) });
}

/** The next or previous marked tooth of either jaw. */
export function goToTooth(dentition, delta, from = useViewer.getState().toothSelected?.fdi) {
  const jawOf = (fdi) => dentition[fdi < 30 ? 'upper' : 'lower'];
  const fdi = stepTooth((n) => !!jawOf(n).teeth[n], from, delta);
  if (fdi) focusTooth(jawOf(fdi), fdi);
}

/** Done with the selected tooth: everything comes back into view. */
export function closeTooth() {
  useViewer.getState().set({ toothSelected: null, toothPick: null, toothDraft: null, look: { fit: true, at: Date.now() } });
}

/** Gives one tooth its two ends, keeping all the others as they are now. */
export function placeTooth(jawName, jaw, fdi, points) {
  const teeth = { ...jaw.teeth };
  if (points) teeth[fdi] = points.map((p) => p.map((c) => Math.round(c * 1000) / 1000));
  else delete teeth[fdi];
  const state = useViewer.getState();
  const before = state.teeth[jaw.path]?.points ?? null;
  // Put back to exactly what the program found, the jaw counts as automatic again.
  const own = jaw.found.teeth;
  const untouched = Object.keys(teeth).length === Object.keys(own).length && Object.entries(teeth).every(([n, ends]) => sameEnds(ends, own[n]));
  const after = untouched ? null : teeth;
  state.setTeeth(jaw.path, { jaw: jawName, points: after });
  state.set({ toothUndo: { path: jaw.path, fdi, before, after } });
}

export const hiddenKey = (path, fdi) => `${path}|${fdi}`;

/** Takes a tooth out of the picture, or brings it back. Its measurement stays. */
export function toggleHidden(path, fdi) {
  const next = { ...useViewer.getState().toothHidden };
  const key = hiddenKey(path, fdi);
  if (next[key]) delete next[key];
  else next[key] = true;
  useViewer.getState().set({ toothHidden: next });
}

/**
 * After something that is not a tooth was removed: the teeth behind move up into its
 * number. Null when there is nothing to move.
 */
export const closedGap = (teeth, fdi) => (!teeth[fdi] && teeth[fdi + 1] ? shiftNumbers(teeth, fdi + 1, -1) : null);

export function closeGap(jawName, jaw, fdi) {
  const after = closedGap(jaw.teeth, fdi);
  if (!after) return;
  const state = useViewer.getState();
  const before = state.teeth[jaw.path]?.points ?? null;
  state.setTeeth(jaw.path, { jaw: jawName, points: after });
  // Hidden teeth are known by their numbers, which have just changed.
  state.set({ toothHidden: {}, toothUndo: { path: jaw.path, fdi, before, after } });
}

/** Takes back the last change to one tooth, if nothing else has changed that jaw since. */
export function undoTooth() {
  const { toothUndo: undo, teeth, setTeeth, set } = useViewer.getState();
  if (!undo || (teeth[undo.path]?.points ?? null) !== undo.after) return;
  setTeeth(undo.path, { points: undo.before });
  set({ toothUndo: null });
}

/** An end follows the pointer; nothing is saved until it is let go. */
export function dragTooth(path, fdi, points) {
  useViewer.getState().set({ toothDraft: { path, fdi, points } });
}

export function dropTooth(jawName, jaw, fdi, keep) {
  const draft = useViewer.getState().toothDraft;
  useViewer.getState().set({ toothDraft: null });
  if (keep && draft?.path === jaw.path && draft.fdi === fdi) placeTooth(jawName, jaw, fdi, draft.points);
}

/** The person says which file is a jaw. Picking the other jaw's file swaps the two. */
export function chooseJawFile(jaws, name, path) {
  const state = useViewer.getState();
  const other = name === 'upper' ? 'lower' : 'upper';
  const previous = jaws[name];
  if (previous === (path || null)) return;
  const fresh = (jaw) => ({ jaw, flip: false, points: null });
  if (previous) state.setTeeth(previous, fresh(path && jaws[other] === path ? other : 'none'));
  if (path) state.setTeeth(path, fresh(name));
  state.set({ toothSelected: null, toothPick: null, toothUndo: null });
}

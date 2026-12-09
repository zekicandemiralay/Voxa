// Everything about the case that is on screen.
import { create } from 'zustand';
import { patchState } from '../lib/cases';
import { newId } from '../lib/id';
import { defaultWindow, presetsFor } from '../core/window';

const initial = () => ({
  record: null,
  item: null, // { type: 'volume' | 'stack' | 'model' | 'doc' | 'info', id }
  layout: 'quad', // volume layouts: quad | axial | coronal | sagittal | 3d | pano
  tool: 'navigate',

  volume: null,
  stats: null,
  seriesId: null,
  loading: null,
  error: null,

  cross: [0, 0, 0], // voxel position shared by the three planes
  window: { center: 0, width: 1 },
  preset: 'file',
  invert: false,
  slab: 0, // thickness in mm, 0 = single slice
  slabMode: 'mean',
  showCross: true,
  resetCount: 0, // bumping it resets zoom and pan everywhere
  hover: null, // the pane under the mouse, for keyboard shortcuts

  // 2D series keep their own settings, so switching back to the volume changes nothing there
  frame: 0,
  playing: false,
  stackWindow: { center: 0, width: 1 },
  stackInvert: false,
  windowFor: null, // series the stack window belongs to

  meshes: {}, // path -> { positions, color, opacity, visible }
  render: { preset: 'bone', shift: 0, clip: [[0, 1], [0, 1], [0, 1]] },
  // The jaws of the CT on screen, once asked for. Not saved: it is worked out again.
  jaws: null, // { seriesId, status: 'busy' | 'done' | 'failed', done?, total?, code?, result? }
  jawShow: { upper: true, lower: true, other: true },
  jawColors: 'detailed', // 'standard' | 'detailed'
  leftPanel: null, // which panel is open over the 3D view: 'jaws' | 'toothAi'

  // Teeth found in the CT on screen by the optional tooth finder (viewer/toothAi.js).
  toothAi: null, // { seriesId, status: 'busy' | 'done' | 'failed', phase?, done?, total?, code?, list? }
  toothAiView: 'teeth', // 'teeth' (alone) | 'both' (over the scan) | 'scan' (not drawn)
  toothAiHidden: {}, // key -> true
  toothAiNumbers: true,
  toothAiEdges: true, // surfaces fitted to the CT's edges rather than the network's own
  toothAiThrough: false, // with the scan: teeth always in front of it (true) or hidden behind what is nearer (false)
  compare: null, // placed scans held against those teeth (viewer/compare.js)

  annotations: [],
  arch: null,
  transforms: {},
  teeth: {}, // path -> { jaw, flip, points, u }: what the person changed in the tooth analysis

  // Teeth on surface scans. None of this is saved: it is worked out again from the files.
  teethFound: {}, // path -> { key, status: 'busy' | 'done' | 'failed', found? }
  toothColors: 'standard', // 'standard' | 'detailed'
  toothSelected: null, // { path, fdi }
  toothPick: null, // { path, fdi, first } while the two ends of a tooth are being tapped
  toothDraft: null, // { path, fdi, points } while an end is being dragged
  toothUndo: null, // { path, fdi, before, after }: the last change to one tooth
  toothHidden: {}, // `path|fdi` -> true: teeth taken out of the picture for the moment
  look: null, // { from, up, focus?, at } or { fit, at }: a request to the 3D view
});

const useViewer = create((set, get) => ({
  ...initial(),

  open(record) {
    set({
      ...initial(),
      record,
      annotations: record.state?.annotations || [],
      arch: record.state?.arch || null,
      transforms: record.state?.transforms || {},
      teeth: record.state?.teeth || {},
    });
  },

  close() {
    set(initial());
  },

  set(patch) {
    set(patch);
  },

  setVolume(seriesId, volume, stats) {
    const window = defaultWindow(volume.meta, stats);
    const presets = presetsFor(volume.meta, stats);
    set({
      seriesId,
      volume,
      stats,
      loading: null,
      error: null,
      cross: volume.dims.map((n) => Math.floor(n / 2)),
      window,
      preset: presets.find((p) => p.center === window.center && p.width === window.width)?.id || 'auto',
      invert: !!volume.meta.invert,
      slab: 0,
      jaws: null,
      toothAi: null,
      toothAiHidden: {},
      toothAiView: 'teeth',
      compare: null,
    });
  },

  applyPreset(id) {
    const { volume, stats } = get();
    const preset = presetsFor(volume.meta, stats).find((p) => p.id === id);
    if (preset) set({ preset: id, window: { center: preset.center, width: preset.width } });
  },

  dragWindow(dx, dy) {
    const { window, stats } = get();
    const range = stats ? Math.max(1, stats.p995 - stats.p1) : Math.max(1, window.width);
    const step = range / 500;
    set({ preset: 'custom', window: { center: window.center + dy * step, width: Math.max(step, window.width + dx * step) } });
  },

  dragStackWindow(dx, dy) {
    const { stackWindow } = get();
    const step = Math.max(0.002, stackWindow.width / 500);
    set({ stackWindow: { center: stackWindow.center + dy * step, width: Math.max(step, stackWindow.width + dx * step) } });
  },

  stepSlice(plane, delta) {
    const { volume, cross } = get();
    if (!volume) return;
    const axis = plane === 'axial' ? 2 : plane === 'coronal' ? 1 : 0;
    const next = [...cross];
    next[axis] = Math.min(volume.dims[axis] - 1, Math.max(0, Math.round(next[axis]) + delta));
    set({ cross: next });
  },

  setSlice(plane, index) {
    const { cross } = get();
    const next = [...cross];
    next[plane === 'axial' ? 2 : plane === 'coronal' ? 1 : 0] = index;
    set({ cross: next });
  },

  // ---- things that are saved with the case -----------------------------------

  save(patch) {
    const { record } = get();
    if (record) patchState(record.id, patch).catch((err) => console.error(err));
  },

  addAnnotation(annotation) {
    const item = { ...annotation, id: newId(), u: Date.now() };
    set({ annotations: [...get().annotations, item] });
    get().save({ annotations: [item] });
    return item;
  },

  removeAnnotation(id) {
    const item = get().annotations.find((a) => a.id === id);
    if (!item) return;
    const tombstone = { id, del: true, u: Date.now() };
    set({ annotations: get().annotations.map((a) => (a.id === id ? tombstone : a)) });
    get().save({ annotations: [tombstone] });
  },

  clearAnnotations(filter) {
    const now = Date.now();
    const gone = get().annotations.filter((a) => !a.del && filter(a)).map((a) => ({ id: a.id, del: true, u: now }));
    if (!gone.length) return;
    const ids = new Set(gone.map((g) => g.id));
    set({ annotations: get().annotations.map((a) => (ids.has(a.id) ? gone.find((g) => g.id === a.id) : a)) });
    get().save({ annotations: gone });
  },

  setArch(points, slice, series) {
    const arch = { points, slice, series, u: Date.now() };
    set({ arch });
    get().save({ arch });
  },

  setTransform(path, matrix) {
    const entry = { matrix, u: Date.now() };
    set({ transforms: { ...get().transforms, [path]: entry } });
    get().save({ transforms: { [path]: entry } });
  },

  setTeeth(path, patch) {
    const before = get().teeth[path] || {};
    // Later than what it replaces, even if that came from a device whose clock is ahead.
    const entry = { jaw: before.jaw ?? null, flip: !!before.flip, points: before.points ?? null, ...patch, u: Math.max(Date.now(), (before.u || 0) + 1) };
    set({ teeth: { ...get().teeth, [path]: entry } });
    get().save({ teeth: { [path]: entry } });
  },

  setTeethFound(path, value) {
    const next = { ...get().teethFound };
    if (value) next[path] = value;
    else delete next[path];
    set({ teethFound: next });
  },

  setMesh(path, patch) {
    const meshes = get().meshes;
    set({ meshes: { ...meshes, [path]: { ...meshes[path], ...patch } } });
  },
}));

export default useViewer;

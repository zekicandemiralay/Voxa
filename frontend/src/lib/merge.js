// Merging what two devices did to the same case. The server runs the same rules
// (backend/src/services/merge.js — keep the two in step).
//
// state = {
//   annotations: [{ id, u, del?, ... }],     newest edit of each item wins; deletions are tombstones
//   arch:        { points, slice, series, u } | undefined,
//   transforms:  { [meshPath]: { matrix, u } },
//   teeth:       { [meshPath]: { jaw, flip, points, u } } | undefined,   corrections for the Bolton analysis
// }

export const emptyState = () => ({ annotations: [], transforms: {} });

const newer = (a, b) => (!a ? b : !b ? a : (b.u || 0) > (a.u || 0) ? b : a);

// The newest entry for every file name in either of the two.
function newestByKey(a, b) {
  const out = {};
  for (const key of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) out[key] = newer(a?.[key], b?.[key]);
  return out;
}

export function mergeState(a, b) {
  const left = a || {};
  const right = b || {};
  const byId = new Map();
  for (const item of [...(left.annotations || []), ...(right.annotations || [])]) {
    if (!item?.id) continue;
    byId.set(item.id, newer(byId.get(item.id), item));
  }
  const transforms = newestByKey(left.transforms, right.transforms);
  const out = {
    annotations: [...byId.values()].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)),
    transforms,
  };
  const arch = newer(left.arch, right.arch);
  if (arch) out.arch = arch;
  const teeth = newestByKey(left.teeth, right.teeth);
  if (Object.keys(teeth).length) out.teeth = teeth;
  return out;
}

// Files are only ever added to a case, never taken out or replaced, so two lists of them
// simply combine: a device that has not heard of a file cannot make the others lose it.
export function mergeFiles(a, b) {
  const out = [...(a || [])];
  const have = new Set(out.map((f) => f.path));
  for (const file of b || []) if (!have.has(file.path)) out.push(file);
  return out;
}

/** The summary of a case, counted again after it has gained files. */
export const withFiles = (summary, files) => ({
  ...summary,
  meshes: files.filter((f) => f.kind === 'stl').map(({ path, triangles }) => ({ path, ...(triangles ? { triangles } : {}) })),
  files: files.length,
  bytes: files.reduce((sum, f) => sum + f.size, 0),
});

export const liveAnnotations = (state) => (state?.annotations || []).filter((a) => !a.del);

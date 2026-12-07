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

export const liveAnnotations = (state) => (state?.annotations || []).filter((a) => !a.del);

// Merging what two devices did to the same case. The server runs the same rules
// (backend/src/services/merge.js — keep the two in step).
//
// state = {
//   annotations: [{ id, u, del?, ... }],     newest edit of each item wins; deletions are tombstones
//   arch:        { points, slice, series, u } | undefined,
//   transforms:  { [meshPath]: { matrix, u } },
// }

export const emptyState = () => ({ annotations: [], transforms: {} });

const newer = (a, b) => (!a ? b : !b ? a : (b.u || 0) > (a.u || 0) ? b : a);

export function mergeState(a, b) {
  const left = a || {};
  const right = b || {};
  const byId = new Map();
  for (const item of [...(left.annotations || []), ...(right.annotations || [])]) {
    if (!item?.id) continue;
    byId.set(item.id, newer(byId.get(item.id), item));
  }
  const transforms = {};
  for (const key of new Set([...Object.keys(left.transforms || {}), ...Object.keys(right.transforms || {})])) {
    transforms[key] = newer(left.transforms?.[key], right.transforms?.[key]);
  }
  const out = {
    annotations: [...byId.values()].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0)),
    transforms,
  };
  const arch = newer(left.arch, right.arch);
  if (arch) out.arch = arch;
  return out;
}

export const liveAnnotations = (state) => (state?.annotations || []).filter((a) => !a.del);

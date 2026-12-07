// The same rules as frontend/src/lib/merge.js — keep the two in step
// (test/api.test.js compares them).
const emptyState = () => ({ annotations: [], transforms: {} });

const newer = (a, b) => (!a ? b : !b ? a : (b.u || 0) > (a.u || 0) ? b : a);

function mergeState(a, b) {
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

module.exports = { emptyState, mergeState };

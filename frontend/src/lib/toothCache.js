// The teeth found in a CT, kept on this device so that opening the case again does
// not run the network again. Never uploaded or synced, and deleted with the case.
import { db } from './db';
import { isTemporary } from './cases';

// Raise this when what is stored changes meaning.
const VERSION = 1;

export async function savedTeeth(caseId, seriesId, volume) {
  if (isTemporary(caseId)) return null;
  const row = await db.toothAi.get([caseId, seriesId]);
  if (!row || row.version !== VERSION || row.dims.join() !== volume.dims.join()) return null;
  return { grid: row.grid, parts: row.parts };
}

/** grid: { start, step }; parts: the grids of core/toothAi.js decodeTeeth. */
export async function saveTeeth(caseId, seriesId, volume, { grid, parts }) {
  // A case that is only being looked at leaves nothing behind.
  if (isTemporary(caseId)) return;
  await db.transaction('rw', db.cases, db.toothAi, async () => {
    if (!(await db.cases.get(caseId))) return; // deleted meanwhile
    await db.toothAi.put({ caseId, seriesId, version: VERSION, dims: volume.dims, grid, parts });
  });
}

export const forgetTeeth = (caseId, seriesId) => db.toothAi.delete([caseId, seriesId]);

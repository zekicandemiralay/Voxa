// The cases kept on this device (IndexedDB). File contents live apart from the
// case records so that listing the library never touches them.
import Dexie from 'dexie';

export const db = new Dexie('voxa');

db.version(1).stores({
  cases: 'id, ownerId, updatedAt',
  files: '[caseId+path], caseId',
  // Deletions of synced cases made while offline, still to be sent.
  pending: 'id',
});

// The teeth the optional tooth finder found in a CT (lib/toothCache.js). Only here.
db.version(2).stores({
  toothAi: '[caseId+seriesId], caseId',
});

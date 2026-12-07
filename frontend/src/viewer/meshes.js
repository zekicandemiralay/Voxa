// Loading the STL files of the open case when something needs them.
import { useEffect } from 'react';
import useViewer from './viewerStore';
import { getBytes } from '../lib/cases';
import { parseStl } from '../core/stl';
import { MESH_COLORS } from './draw';

const loading = new Set();

export const meshFiles = (record) => (record?.manifest || []).filter((f) => f.kind === 'stl');

export async function ensureMesh(path) {
  const { record, meshes } = useViewer.getState();
  if (!record || meshes[path]) return;
  const key = `${record.id}|${path}`;
  if (loading.has(key)) return;
  loading.add(key);
  const index = Math.max(0, meshFiles(record).findIndex((f) => f.path === path));
  const color = index === 0 ? '#e7dfd0' : MESH_COLORS[(index - 1) % MESH_COLORS.length];
  // The first scan looks like ivory in 3D, but its outline has to stand out on white teeth.
  const base = { color, lineColor: index === 0 ? '#fb923c' : color, opacity: 1, visible: true };
  try {
    const { positions } = parseStl(await getBytes(record.id, path));
    if (useViewer.getState().record?.id === record.id) useViewer.getState().setMesh(path, { ...base, positions });
  } catch (err) {
    console.error(err);
    if (useViewer.getState().record?.id === record.id) useViewer.getState().setMesh(path, { ...base, positions: null, failed: true });
  } finally {
    loading.delete(key);
  }
}

export function useMeshes(paths) {
  const key = paths.join('\n');
  const recordId = useViewer((s) => s.record?.id);
  useEffect(() => {
    for (const path of key ? key.split('\n') : []) ensureMesh(path);
  }, [key, recordId]);
}

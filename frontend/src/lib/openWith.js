// "Open with Voxa": files handed to the app from outside end up as [{ path, blob }]
// in the incoming store, and the library imports them like picked ones.
//
//   Android  OpenWithPlugin.java copies what a file manager / mail app / the share
//            sheet handed over into the app's cache and tells us.
//   Desktop  the Rust side puts the paths of the files the app was started with in
//            window.__voxaOpenFiles and fires 'voxa-open-files'.
import useIncoming from '../store/incomingStore';
import { isAndroid } from './platform';

const baseName = (path) => String(path).split(/[\\/]/).pop() || 'file';

const androidPlugin = () => (isAndroid() ? window.Capacitor.Plugins?.OpenWith ?? null : null);

async function pullAndroid() {
  const plugin = androidPlugin();
  if (!plugin) return;
  let waiting;
  try {
    waiting = await plugin.takePending();
  } catch {
    return;
  }
  const entries = waiting?.files || [];
  const files = [];
  let failed = waiting?.failed || 0;
  for (const entry of entries) {
    try {
      const res = await fetch(window.Capacitor.convertFileSrc(entry.path));
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      files.push({ path: entry.name || 'file', blob: await res.blob() });
    } catch {
      failed++;
    }
  }
  if (entries.length) Promise.resolve(plugin.discard({ paths: entries.map((e) => e.path) })).catch(() => {});
  useIncoming.getState().push(files, failed);
}

async function pullTauri() {
  const paths = window.__voxaOpenFiles;
  window.__voxaOpenFiles = [];
  if (!paths?.length) return;
  const read = window.__TAURI__?.fs?.readFile;
  const files = [];
  let failed = 0;
  for (const path of paths) {
    try {
      if (!read) throw new Error('no file access');
      files.push({ path: baseName(path), blob: new Blob([await read(path)]) });
    } catch {
      failed++;
    }
  }
  useIncoming.getState().push(files, failed);
}

let started = false;

export function startOpenWith() {
  if (started) return;
  started = true;
  const android = androidPlugin();
  if (android) {
    android.addListener('incoming', pullAndroid);
    pullAndroid();
  }
  window.addEventListener('voxa-open-files', pullTauri);
  pullTauri();
}

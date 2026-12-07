// Getting a generated file (screenshot, STL, an original) out of the app:
//   Android   write to the app's cache, then the system share sheet
//   Desktop   a native "Save as" dialog
//   Browser   an ordinary download
// Resolves to 'saved' | 'shared' | 'downloaded' | 'cancelled'.
import { isAndroid, isDesktop } from './platform';

const CHUNK = 3 * 256 * 1024; // a multiple of 3, so base64 pieces join cleanly

function base64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

export const safeName = (name) => String(name).replace(/[\\/:*?"<>|]+/g, '_').trim() || 'voxa';

export async function saveBlob(blob, filename) {
  const name = safeName(filename);
  const plugins = window.Capacitor?.Plugins;
  if (isAndroid() && plugins?.Filesystem && plugins?.Share) {
    // Sent over the native bridge in pieces: one huge string runs out of memory.
    const path = `export/${name}`;
    const { uri } = await plugins.Filesystem.writeFile({ path, data: await base64(blob.slice(0, CHUNK)), directory: 'CACHE', recursive: true });
    for (let at = CHUNK; at < blob.size; at += CHUNK) {
      await plugins.Filesystem.appendFile({ path, data: await base64(blob.slice(at, at + CHUNK)), directory: 'CACHE' });
    }
    try {
      await plugins.Share.share({ title: name, url: uri, dialogTitle: name });
    } catch (err) {
      if (/cancel/i.test(String(err?.message))) return 'cancelled';
      throw err;
    }
    return 'shared';
  }
  const tauri = window.__TAURI__;
  if (isDesktop() && tauri?.dialog?.save && tauri?.fs?.writeFile) {
    const extension = name.includes('.') ? name.split('.').pop() : '';
    const path = await tauri.dialog.save({
      defaultPath: name,
      filters: extension ? [{ name: extension.toUpperCase(), extensions: [extension] }] : [],
    });
    if (!path) return 'cancelled';
    await tauri.fs.writeFile(path, new Uint8Array(await blob.arrayBuffer()));
    return 'saved';
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 15000);
  return 'downloaded';
}

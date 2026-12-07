// Getting files into the app: file picker, folder picker, drag and drop.
// Every route ends as [{ path, blob }].
import { isAndroid } from './platform';

const fromFile = (file) => ({ path: file.webkitRelativePath || file.name, blob: file });

function openDialog({ folder }) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    if (folder) input.webkitdirectory = true;
    input.style.display = 'none';
    // No "accept" filter: DICOM files often have no extension, and Android greys out unknown types.
    input.onchange = () => {
      resolve([...input.files].map(fromFile));
      input.remove();
    };
    input.oncancel = () => {
      resolve([]);
      input.remove();
    };
    document.body.appendChild(input);
    input.click();
  });
}

export const pickFiles = () => openDialog({ folder: false });

const folderPlugin = () => (isAndroid() ? window.Capacitor.Plugins?.FolderPicker ?? null : null);

export const canPickFolder = () => !isAndroid() || !!folderPlugin();

export async function pickFolder({ onReading } = {}) {
  const plugin = folderPlugin();
  if (!plugin) return openDialog({ folder: true });
  // Android's web view cannot pick folders; the native side copies the folder into the app's cache,
  // which takes a while for a large series.
  const listener = onReading ? await plugin.addListener?.('reading', onReading) : null;
  let files;
  try {
    ({ files = [] } = await plugin.pick());
  } finally {
    listener?.remove?.();
  }
  const out = [];
  try {
    for (const file of files) {
      const res = await fetch(window.Capacitor.convertFileSrc(file.path));
      out.push({ path: file.name, blob: await res.blob() });
    }
  } finally {
    await plugin.clear().catch(() => {});
  }
  return out;
}

function readEntry(entry, prefix, out) {
  if (entry.isFile) {
    return new Promise((resolve, reject) =>
      entry.file((file) => {
        out.push({ path: prefix + file.name, blob: file });
        resolve();
      }, reject)
    );
  }
  const reader = entry.createReader();
  return new Promise((resolve, reject) => {
    const children = [];
    // readEntries hands out a folder in batches; an empty batch means done.
    const next = () =>
      reader.readEntries(async (batch) => {
        if (batch.length) {
          children.push(...batch);
          next();
          return;
        }
        try {
          for (const child of children) await readEntry(child, `${prefix}${entry.name}/`, out);
          resolve();
        } catch (err) {
          reject(err);
        }
      }, reject);
    next();
  });
}

/** Files and whole folders dropped onto the window. Call synchronously from the drop handler. */
export function fromDrop(dataTransfer) {
  const entries = [...(dataTransfer.items || [])].map((item) => item.webkitGetAsEntry?.()).filter(Boolean);
  const files = [...dataTransfer.files];
  return (async () => {
    if (!entries.length) return files.map(fromFile);
    const out = [];
    for (const entry of entries) await readEntry(entry, '', out);
    return out;
  })();
}

/** A name for the case taken from what was picked. */
export function nameOf(inputs) {
  if (!inputs.length) return '';
  const first = inputs[0].path;
  if (first.includes('/')) return first.split('/')[0];
  return inputs.length === 1 ? first : '';
}

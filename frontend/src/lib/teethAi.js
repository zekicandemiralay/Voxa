// The optional tooth finder of the desktop apps: a bridge to the commands in
// desktop/src-tauri/src/teeth.rs. Nothing is fetched until install() is called.
// On the web and on Android there is none. The end-to-end test puts its own
// stand-in at window.__voxaTeethBridge.

const failure = (err) => Object.assign(new Error(err?.detail || String(err?.message || err)), { code: err?.code || 'failed' });

function tauriBridge({ core, event }) {
  const call = (name, args, options) =>
    core.invoke(name, args, options).catch((err) => {
      throw failure(err);
    });
  const watched = async (onProgress, work) => {
    const stop = onProgress ? await event.listen('teeth-progress', (e) => onProgress(e.payload)) : null;
    try {
      return await work();
    } finally {
      stop?.();
    }
  };
  return {
    /** { supported, installed, installedBytes, downloadBytes, memoryBytes, freeBytes, cores, busy } */
    status: () => call('teeth_status'),
    /** onProgress({ phase: 'download' | 'unpack', done, total }) in bytes */
    install: (onProgress) => watched(onProgress, () => call('teeth_install')),
    cancel: () => call('teeth_cancel'),
    remove: () => call('teeth_remove'),
    /** See core/toothAi.js for what goes in and comes out. onProgress({ done, total }) in blocks. */
    run: (image, dims, onProgress) =>
      watched(onProgress, async () => {
        const body = new Uint8Array(image.buffer, image.byteOffset, image.byteLength);
        return new Uint8Array(await call('teeth_run', body, { headers: { 'x-dims': dims.join(',') } }));
      }),
  };
}

export function teethBridge() {
  if (globalThis.window?.__voxaTeethBridge) return window.__voxaTeethBridge;
  const tauri = globalThis.window?.__TAURI__;
  return tauri?.core ? tauriBridge(tauri) : null;
}

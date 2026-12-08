// Whether the optional tooth finder is on this computer, and downloading or removing
// it. Apart from the viewer: a download goes on if the person leaves the case.
import { create } from 'zustand';
import { teethBridge } from '../lib/teethAi';

const useToothAi = create((set, get) => ({
  info: null, // what the app said about itself and the computer; null before asking
  download: null, // { phase, done, total } while it is coming
  error: null, // why the last download or removal did not work
  dialog: false, // the explanation shown before anything is downloaded

  async refresh() {
    const bridge = teethBridge();
    if (!bridge) return null;
    try {
      const info = await bridge.status();
      set({ info });
      return info;
    } catch (err) {
      console.error(err);
      return null;
    }
  },

  open() {
    set({ dialog: true, error: null });
    get().refresh();
  },

  close() {
    set({ dialog: false });
  },

  async install() {
    const bridge = teethBridge();
    if (!bridge || get().download) return;
    set({ download: { phase: 'download', done: 0, total: get().info?.downloadBytes || 0 }, error: null });
    try {
      await bridge.install((progress) => get().download && set({ download: progress }));
      set({ download: null });
    } catch (err) {
      if (err.code !== 'cancelled') console.error(err);
      set({ download: null, error: err.code === 'cancelled' ? null : err.code });
    }
    await get().refresh();
  },

  cancel() {
    teethBridge()?.cancel();
  },

  async remove() {
    const bridge = teethBridge();
    if (!bridge) return;
    set({ error: null });
    try {
      await bridge.remove();
    } catch (err) {
      console.error(err);
      set({ error: err.code });
    }
    await get().refresh();
  },
}));

export default useToothAi;

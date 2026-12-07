// Files opened with the app from outside, waiting for the library to import them.
import { create } from 'zustand';

const useIncoming = create((set, get) => ({
  files: [],
  failed: 0,
  push(files, failed = 0) {
    if (files.length || failed) set({ files: [...get().files, ...files], failed: get().failed + failed });
  },
  take() {
    const { files, failed } = get();
    set({ files: [], failed: 0 });
    return { files, failed };
  },
}));

export default useIncoming;

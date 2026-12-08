import { create } from 'zustand';
import i18n from '../i18n';

const KEY = 'voxa_settings';

const DEFAULTS = {
  language: 'tr',
  quality3d: 'auto', // 'auto' | 'low' | 'high'
  hidePatient: false,
  smoothing: true, // interpolate pixels when zoomed
  toothHintSeen: false, // whether the optional tooth finder has been offered
};

function load() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') };
  } catch {
    return { ...DEFAULTS };
  }
}

const useSettings = create((set, get) => ({
  ...load(),
  update(patch) {
    set(patch);
    const { update, ...values } = get();
    localStorage.setItem(KEY, JSON.stringify(values));
    if (patch.language) {
      i18n.changeLanguage(patch.language);
      document.documentElement.lang = patch.language;
    }
  },
}));

export default useSettings;

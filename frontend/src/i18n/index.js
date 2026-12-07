import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import tr from './tr.json';
import en from './en.json';

// Turkish is the main language; English is a choice in Settings.
let saved = 'tr';
try {
  saved = JSON.parse(localStorage.getItem('voxa_settings') || '{}').language || 'tr';
} catch {
  /* first run */
}

i18n.use(initReactI18next).init({
  resources: { tr: { translation: tr }, en: { translation: en } },
  lng: saved,
  fallbackLng: 'tr',
  interpolation: { escapeValue: false },
});

if (typeof document !== 'undefined') document.documentElement.lang = saved;

export default i18n;

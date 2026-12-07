// Where the app is running.
export const isAndroid = () => !!globalThis.window?.Capacitor?.isNativePlatform?.();
export const isDesktop = () => !!globalThis.window?.__TAURI__;
export const isMacDesktop = () => isDesktop() && /Mac/i.test(navigator.userAgent);
export const getPlatform = () => (isAndroid() ? 'android' : isDesktop() ? 'desktop' : 'web');

/** A phone or tablet: smaller memory budget and finger-sized controls. */
export const isTouchDevice = () => isAndroid() || !!globalThis.window?.matchMedia?.('(pointer: coarse)').matches;

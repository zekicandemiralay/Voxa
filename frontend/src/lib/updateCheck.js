// In-app update checking against this repo's GitHub releases, like the other Quarc
// apps. On Android, updates go through Quarc Store when it is installed.
import { updateViaStore, compareVersions } from './storeSso';
import { getPlatform } from './platform';

const REPO = 'zekicandemiralay/Voxa';

export async function currentVersion() {
  try {
    if (getPlatform() === 'android') return (await window.Capacitor.Plugins.App.getInfo()).version;
    if (getPlatform() === 'desktop') return await window.__TAURI__.app.getVersion();
  } catch {
    /* native API unavailable */
  }
  return null;
}

function assetFor(release, platform) {
  const assets = release.assets || [];
  const find = (test) => assets.find((a) => test(a.name))?.browser_download_url;
  if (platform === 'android') return find((n) => n.endsWith('.apk'));
  if (platform === 'desktop') {
    if (/Mac/i.test(navigator.userAgent)) return release.html_url; // two processor builds: let the person pick
    return find((n) => n.endsWith('x64-setup.exe')) || release.html_url;
  }
  return release.html_url;
}

/** @returns {Promise<{current, latest, newer: boolean, url}>} */
export async function checkForUpdate() {
  const platform = getPlatform();
  const current = await currentVersion();
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`);
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  const release = await res.json();
  const latest = String(release.tag_name || '').replace(/^v/, '');
  return { current, latest, newer: !!current && compareVersions(latest, current) > 0, url: assetFor(release, platform) };
}

export function installUpdate({ url, latest }) {
  if (getPlatform() === 'android') {
    updateViaStore().then((viaStore) => {
      if (!viaStore) window.Capacitor.Plugins.Updater?.downloadUpdate({ url, version: latest });
    });
  } else if (getPlatform() === 'desktop') {
    window.__TAURI__.shell.open(url);
  } else {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}

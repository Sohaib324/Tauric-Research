// Auto-update check: the CI publishes version.json next to RIT.apk on the rit-apk branch.
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';

export const UPDATE_BASE = 'https://raw.githubusercontent.com/Sohaib324/Tauric-Research/rit-apk';
export const APK_URL = 'https://github.com/Sohaib324/Tauric-Research/raw/rit-apk/RIT.apk';

export async function checkForUpdate() {
  if (!Capacitor.isNativePlatform()) return null;
  const info = await CapApp.getInfo();
  const current = Number(info.build || 0);
  const res = await fetch(`${UPDATE_BASE}/version.json?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) return null;
  const v = await res.json();
  if (!(Number(v.versionCode) > current)) return null;
  return { versionCode: Number(v.versionCode), versionName: v.versionName, notes: v.notes || '', url: v.url || APK_URL, current: info.version };
}

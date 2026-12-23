import { useSyncExternalStore } from 'react';

// How this computer looks and prints. Kept in this browser, so a dark counter or a narrow printer doesn't change the others.
const KEY = 'multirays-settings';
const DEFAULTS = { theme: 'auto', autoPrint: false, paper: '80' };
const listeners = new Set();
let settings = read();

function read() {
  try {
    return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY)) };
  } catch {
    return DEFAULTS;
  }
}

/** Puts the settings on the page, where styles.css reads them. */
function apply() {
  document.documentElement.dataset.theme = settings.theme;
  document.documentElement.dataset.paper = settings.paper;
  listeners.forEach(listener => listener());
}

export function saveSettings(changes) {
  settings = { ...settings, ...changes };
  localStorage.setItem(KEY, JSON.stringify(settings));
  apply();
}

export const getSettings = () => settings;

export const useSettings = () => useSyncExternalStore(listener => {
  listeners.add(listener);
  return () => listeners.delete(listener);
}, getSettings);

// Changed in another tab
window.addEventListener('storage', e => {
  if (e.key !== KEY && e.key !== null) return;
  settings = read();
  apply();
});
apply();

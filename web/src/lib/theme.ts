import { signal, effect } from '@preact/signals';

export type Theme = 'light' | 'dark' | 'system';

const STORAGE_KEY = 'cce_theme';

function getSystemTheme(): 'light' | 'dark' {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function loadTheme(): Theme {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  return 'system';
}

export const themePreference = signal<Theme>(loadTheme());

export const resolvedTheme = signal<'light' | 'dark'>(
  themePreference.value === 'system' ? getSystemTheme() : themePreference.value
);

export function setTheme(t: Theme) {
  themePreference.value = t;
  localStorage.setItem(STORAGE_KEY, t);
  apply();
}

function apply() {
  const resolved = themePreference.value === 'system' ? getSystemTheme() : themePreference.value;
  resolvedTheme.value = resolved;
  document.documentElement.classList.toggle('dark', resolved === 'dark');
}

apply();

window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
  if (themePreference.value === 'system') apply();
});

import { signal } from '@preact/signals';
import { api } from './api';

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

// ── White-label branding ──────────────────────────────────────────────
// Branding is stored server-side under runtime-config category "branding"
// (keys company_name, logo_url, primary_color, accent_color). The server
// reads require an authenticated session, so the values are mirrored into
// localStorage and applied synchronously at module load. That avoids a
// flash of the default brand before /api/config/branding resolves and lets
// the brand render on screens that exist before login. refreshBrand() pulls
// the authoritative values once a session is available.

export interface Brand {
  companyName: string | null;
  logoUrl: string | null;
  primaryColor: string | null;
  accentColor: string | null;
}

// Defaults match index.css: --color-primary (indigo 500) and the accent
// hue used by charts/inputs (--color-info, cyan 500). When a brand field is
// unset we fall back to these exact values so the UI matches today's look.
export const DEFAULT_PRIMARY = '#6366f1';
export const DEFAULT_ACCENT = '#06b6d4';
export const DEFAULT_COMPANY_NAME = 'ClaudeClaw';

const BRAND_KEYS = {
  companyName: 'cce_brand_company_name',
  logoUrl: 'cce_brand_logo_url',
  primaryColor: 'cce_brand_primary_color',
  accentColor: 'cce_brand_accent_color',
} as const;

// Accept #rgb / #rrggbb only. A bad value (e.g. a stray paste) must never be
// written into a CSS variable, or it could break the whole palette.
const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function isHexColor(v: string | null | undefined): v is string {
  return typeof v === 'string' && HEX_RE.test(v.trim());
}

function loadCachedBrand(): Brand {
  const read = (k: string) => {
    const v = localStorage.getItem(k);
    return v && v.trim() ? v : null;
  };
  return {
    companyName: read(BRAND_KEYS.companyName),
    logoUrl: read(BRAND_KEYS.logoUrl),
    primaryColor: read(BRAND_KEYS.primaryColor),
    accentColor: read(BRAND_KEYS.accentColor),
  };
}

export const brand = signal<Brand>(loadCachedBrand());

// Expand a 3-digit hex (#abc) to 6 digits so the rgba() math below is simple.
function expandHex(hex: string): string {
  const h = hex.trim();
  if (h.length === 4) {
    return `#${h[1]}${h[1]}${h[2]}${h[2]}${h[3]}${h[3]}`;
  }
  return h;
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const h = expandHex(hex);
  return {
    r: parseInt(h.slice(1, 3), 16),
    g: parseInt(h.slice(3, 5), 16),
    b: parseInt(h.slice(5, 7), 16),
  };
}

// Nudge a hex toward black (factor < 1) or white (factor > 1) so we can derive
// the primary-hover (darker) and primary-light (lighter) shades the design
// tokens expect from a single brand color.
function shade(hex: string, factor: number): string {
  const { r, g, b } = hexToRgb(hex);
  const adj = (c: number) =>
    factor <= 1
      ? Math.round(c * factor)
      : Math.round(c + (255 - c) * (factor - 1));
  const clamp = (c: number) => Math.max(0, Math.min(255, adj(c)));
  const toHex = (c: number) => clamp(c).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

function rgba(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

// Write the brand colors into the semantic CSS variables. Unset/invalid
// fields fall back to the documented defaults, so removing a brand color
// restores the stock palette. Both :root (light) and .dark inherit these
// because they are set on documentElement and only override per-mode tokens
// that we are not touching here.
export function applyBrand() {
  const root = document.documentElement;
  const primary = isHexColor(brand.value.primaryColor) ? brand.value.primaryColor.trim() : DEFAULT_PRIMARY;
  const accent = isHexColor(brand.value.accentColor) ? brand.value.accentColor.trim() : DEFAULT_ACCENT;

  root.style.setProperty('--color-primary', primary);
  root.style.setProperty('--color-primary-hover', shade(primary, 0.82));
  root.style.setProperty('--color-primary-light', shade(primary, 1.25));
  root.style.setProperty('--color-primary-glow', rgba(primary, 0.15));
  // Many components already reference var(--color-accent) (charts, focus
  // rings via the `accent` Tailwind token). Define it from the brand accent
  // and keep --color-info aligned so the cyan-keyed UI stays consistent.
  root.style.setProperty('--color-accent', accent);
  root.style.setProperty('--color-info', accent);
}

applyBrand();

// Persist + apply a partial brand update. Empty string clears a field back to
// the default. Called by Settings after a successful config write so the live
// UI reflects the change without a reload.
export function setBrand(patch: Partial<Brand>) {
  const next: Brand = { ...brand.value, ...patch };
  brand.value = next;
  const write = (k: string, v: string | null) => {
    if (v && v.trim()) localStorage.setItem(k, v.trim());
    else localStorage.removeItem(k);
  };
  write(BRAND_KEYS.companyName, next.companyName);
  write(BRAND_KEYS.logoUrl, next.logoUrl);
  write(BRAND_KEYS.primaryColor, next.primaryColor);
  write(BRAND_KEYS.accentColor, next.accentColor);
  applyBrand();
}

// Pull the authoritative branding from runtime-config and sync the cache.
// Safe to call on any authenticated screen; returns the resolved Brand.
export async function refreshBrand(signal?: AbortSignal): Promise<Brand> {
  const res = await api.config.list('branding', signal);
  const v = res.values ?? {};
  const norm = (s: string | undefined) => (s && s.trim() ? s : null);
  setBrand({
    companyName: norm(v.company_name),
    logoUrl: norm(v.logo_url),
    primaryColor: norm(v.primary_color),
    accentColor: norm(v.accent_color),
  });
  return brand.value;
}

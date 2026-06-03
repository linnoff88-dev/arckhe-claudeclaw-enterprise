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
  // The brand shades are derived per active theme (see applyBrand), so a
  // light/dark switch has to re-run the derivation for the new mode.
  applyBrand();
}

// apply() now derives brand shades via applyBrand(), which reads the `brand`
// signal declared further down. Defer the initial call until after that signal
// exists (see the apply() invocation below the brand declaration) to avoid a
// temporal-dead-zone access. The `dark` class is still toggled synchronously at
// module load, before the app mounts, so there is no flash of the wrong theme.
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

// Write the brand colors into the semantic CSS variables.
//
// These variables are set inline on documentElement, which is also where the
// `dark` class lives. Inline styles beat any selector, so an inline value here
// overrides BOTH the :root (light) and .dark blocks in index.css. That is the
// trap dark mode fell into: index.css deliberately uses a *lighter* primary in
// dark (#818cf8) than in light (#6366f1) so it reads on the near-black bg, and
// it inverts the hover/light shade direction. Writing a light-derived value
// inline clobbered that and killed dark contrast.
//
// Two rules keep both modes legible:
//  1. Unset/invalid field -> fall back to the stock default. For the primary
//     family the property is REMOVED so the cascade resolves to the per-mode
//     index.css default (:root for light, .dark for dark). Those tokens are
//     defined in BOTH blocks, so clearing the inline override restores the
//     exact stock palette in whichever mode is active. Accent is the exception
//     (see below).
//  2. A set brand color is shaded toward the active theme: in dark we lift the
//     primary toward white and invert the hover/light derivation, mirroring how
//     index.css tunes the stock indigo per mode, so a brand primary stays
//     legible on the dark surface instead of sinking into it.
export function applyBrand() {
  const root = document.documentElement;
  const isDark = resolvedTheme.value === 'dark';

  const primary = isHexColor(brand.value.primaryColor) ? brand.value.primaryColor.trim() : null;
  const accent = isHexColor(brand.value.accentColor) ? brand.value.accentColor.trim() : null;

  // Unset -> clear the inline override and let :root / .dark in index.css win.
  // Set -> derive the per-mode shades. In light the base sits as-is and hover
  // goes darker / light goes lighter (matches the stock :root ramp). In dark we
  // lift the base toward white first, then hover goes lighter and the light
  // shade lighter still, matching the inverted .dark ramp.
  if (primary === null) {
    root.style.removeProperty('--color-primary');
    root.style.removeProperty('--color-primary-hover');
    root.style.removeProperty('--color-primary-light');
    root.style.removeProperty('--color-primary-glow');
  } else {
    const base = isDark ? shade(primary, 1.18) : primary;
    root.style.setProperty('--color-primary', base);
    root.style.setProperty('--color-primary-hover', shade(base, isDark ? 1.12 : 0.82));
    root.style.setProperty('--color-primary-light', shade(base, isDark ? 1.28 : 1.25));
    // Glow is a translucent tint; the same brand rgb works in both modes and
    // index.css already bumps the alpha for dark via its own token, but since
    // we override inline we set a slightly stronger alpha in dark to match.
    root.style.setProperty('--color-primary-glow', rgba(primary, isDark ? 0.2 : 0.15));
  }

  // Many components reference var(--color-accent) (charts via BarChart/Sparkline)
  // and var(--color-info) (cyan-keyed UI). Keep them aligned. Accent is a
  // saturated hue that reads on both surfaces, so a single value works in light
  // and dark, mirroring index.css, which keeps --color-info identical across
  // :root and .dark (it never re-tunes it for dark).
  //
  // Unlike the primary family, --color-accent is NOT declared in index.css at
  // all, so there is no cascade to fall back to: removing the inline override
  // would leave var(--color-accent) unresolved and break the charts in BOTH
  // modes. So when unset we explicitly write the documented DEFAULT_ACCENT
  // (which equals index.css's :root --color-info, #06b6d4) rather than clearing
  // it. The --color-info token IS declared in :root and inherited by .dark, so writing the
  // same default keeps the two tokens aligned and matches the stock value in
  // both modes.
  if (accent === null) {
    root.style.setProperty('--color-accent', DEFAULT_ACCENT);
    root.style.setProperty('--color-info', DEFAULT_ACCENT);
  } else {
    root.style.setProperty('--color-accent', accent);
    root.style.setProperty('--color-info', accent);
  }
}

// Initial run: the `brand` signal now exists, so apply() can derive brand
// shades for the active theme and toggle the `dark` class in one pass.
apply();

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

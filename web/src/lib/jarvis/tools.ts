/**
 * Jarvis browser tool registry + shared signals (Phase 0).
 *
 * The allowed routes come from the GET /api/jarvis/manifest RESPONSE — the
 * server `route-manifest.ts` is the authority. We do NOT derive routes from
 * NAV_ITEMS and keep no client ROUTES_BY_ROLE copy (Reference Contracts C).
 *
 * All three browser tools (navigate, read_view, highlight) are dispatched from
 * the relay's `tool_call` events through the single envelope. `read_view`
 * returns ONLY an allow-listed page summary — never a blanket #main-content
 * scrape (H2). The signals are shared with the /jarvis console now and with the
 * floating widget in Phase 1.
 */

import { signal } from '@preact/signals';

export type JarvisSessionState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'error'
  | 'disabled';

export interface JarvisTurn {
  id: string;
  role: 'user' | 'jarvis';
  text: string;
  ts: number;
}
export interface JarvisNavEvent {
  route: string;
  label: string;
  ts: number;
}
export interface JarvisManifestRoute {
  route: string;
  label: string;
  section: string;
}
export interface JarvisManifestResource {
  resource: string;
  description: string;
  acceptedParams: string[];
  minRole: string;
}
export interface JarvisManifest {
  role: string;
  generatedAt: string;
  routes: JarvisManifestRoute[];
  resources: JarvisManifestResource[];
  jarvisEnabled: boolean;
  voiceEnabled: boolean;
}

// ── Shared signals ──────────────────────────────────────────────────
export const jarvisState = signal<JarvisSessionState>('idle');
export const jarvisCaption = signal<string>('');
export const jarvisTurns = signal<JarvisTurn[]>([]);
export const jarvisNavChip = signal<JarvisNavEvent | null>(null);
export const jarvisNavHistory = signal<JarvisNavEvent[]>([]);
export const jarvisHighlight = signal<string | null>(null);
export const jarvisManifest = signal<JarvisManifest | null>(null);
export const jarvisEnabled = signal<boolean>(true);
// Voice-specific (Phase 1).
export const jarvisVoiceEnabled = signal<boolean>(true);
export const jarvisPushToTalk = signal<boolean>(localStorage.getItem('cce_jarvis_ptm') === 'true');
export const jarvisMicPermission = signal<'unknown' | 'granted' | 'denied' | 'unavailable'>('unknown');

// Draggable widget position (viewport px, top-left of the widget). null → use the
// default bottom-left CSS anchor. Persisted so a moved orb stays put across reloads.
const WIDGET_POS_KEY = 'cce_jarvis_widget_pos';
function loadWidgetPos(): { x: number; y: number } | null {
  try {
    const raw = localStorage.getItem(WIDGET_POS_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { x?: unknown; y?: unknown };
    return typeof p.x === 'number' && typeof p.y === 'number' ? { x: p.x, y: p.y } : null;
  } catch {
    return null;
  }
}
export const jarvisWidgetPos = signal<{ x: number; y: number } | null>(loadWidgetPos());
/** Persist the dragged position (called on drag end, not on every move). */
export function saveWidgetPos(pos: { x: number; y: number }): void {
  jarvisWidgetPos.value = pos;
  try {
    localStorage.setItem(WIDGET_POS_KEY, JSON.stringify(pos));
  } catch {
    /* storage unavailable — keep the in-memory position */
  }
}

// ── Navigation binding (wouter setLocation, registered by the page) ──
let navigateFn: ((route: string) => void) | null = null;
export function registerNavigate(fn: (route: string) => void): void {
  navigateFn = fn;
}

function uid(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// ── Manifest ────────────────────────────────────────────────────────
import { getToken } from '../api';

export async function loadJarvisManifest(): Promise<JarvisManifest | null> {
  try {
    const res = await fetch('/api/jarvis/manifest', {
      headers: { Authorization: `Bearer ${getToken()}` },
    });
    if (!res.ok) {
      jarvisEnabled.value = false;
      jarvisManifest.value = null;
      return null;
    }
    const m = (await res.json()) as JarvisManifest;
    jarvisManifest.value = m;
    jarvisEnabled.value = m.jarvisEnabled;
    return m;
  } catch {
    jarvisEnabled.value = false;
    jarvisManifest.value = null;
    return null;
  }
}

function routeAllowed(route: string): boolean {
  const m = jarvisManifest.value;
  if (!m) return false;
  const path = route.split('?')[0].replace(/\/+$/, '') || '/';
  if (path.split('/').includes('..')) return false; // mirror the server traversal guard
  return m.routes.some(
    (r) => path === r.route || (r.route !== '/' && path.startsWith(r.route + '/')),
  );
}

/**
 * Allow-listed page summary (H2). Prefers a page-provided getJarvisSummary()
 * hook, else [data-jarvis-readable] elements, never a blanket #main-content
 * scrape. Settings/token routes and [data-jarvis-private] subtrees are excluded.
 */
export function readView(): string {
  const w = window as unknown as { getJarvisSummary?: () => string };
  if (typeof w.getJarvisSummary === 'function') {
    try {
      return String(w.getJarvisSummary()).slice(0, 2000);
    } catch {
      /* fall through */
    }
  }
  if (/\/(settings|tokens)\b/i.test(location.pathname)) return '';
  const nodes = Array.from(document.querySelectorAll('[data-jarvis-readable]')).filter(
    (n) => !n.closest('[data-jarvis-private]'),
  );
  return nodes
    .map((n) => (n as HTMLElement).innerText.trim())
    .filter(Boolean)
    .join(' • ')
    .slice(0, 2000);
}

export interface ToolCallResult {
  ok: boolean;
  result?: unknown;
}

/** Execute a relay-initiated browser tool. */
export function dispatchToolCall(toolName: string, input: Record<string, unknown>): ToolCallResult {
  switch (toolName) {
    case 'navigate': {
      const route = String(input.route ?? '');
      if (!routeAllowed(route)) return { ok: false, result: { error: 'ROUTE_FORBIDDEN', route } };
      navigateFn?.(route);
      const label = jarvisManifest.value?.routes.find((r) => r.route === route)?.label ?? route;
      const ev: JarvisNavEvent = { route, label, ts: Date.now() };
      jarvisNavChip.value = ev;
      jarvisNavHistory.value = [ev, ...jarvisNavHistory.value].slice(0, 25);
      return { ok: true, result: { route } };
    }
    case 'highlight': {
      jarvisHighlight.value = String(input.target ?? '');
      return { ok: true };
    }
    case 'read_view': {
      return { ok: true, result: { summary: readView() } };
    }
    default:
      return { ok: false, result: { error: 'UNKNOWN_TOOL', tool: toolName } };
  }
}

export function pushTurn(role: 'user' | 'jarvis', text: string): void {
  jarvisTurns.value = [...jarvisTurns.value, { id: uid(), role, text, ts: Date.now() }];
}

// ── Streaming assistant turns (text path) ───────────────────────────
// The text relay streams partial assistant transcripts (final:false) and a final
// one (final:true). Render the streamed text IN PLACE as one growing bubble
// rather than appending a turn per delta. `streamingId` tracks the live bubble; a
// final (or an explicit reset on a new turn / error) closes it so the next reply
// starts fresh.
let streamingId: string | null = null;

/** Clear any in-flight streamed bubble. Call at the start of a turn or on error. */
export function resetJarvisStream(): void {
  streamingId = null;
}

/** Upsert the live assistant bubble with `text`; when `final`, commit and close it. */
export function streamJarvisTurn(text: string, final: boolean): void {
  if (!text && !streamingId) return;
  const turns = jarvisTurns.value;
  if (streamingId) {
    jarvisTurns.value = turns.map((t) => (t.id === streamingId ? { ...t, text } : t));
  } else {
    const id = uid();
    streamingId = id;
    jarvisTurns.value = [...turns, { id, role: 'jarvis', text, ts: Date.now() }];
  }
  if (final) streamingId = null;
}

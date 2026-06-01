/**
 * Floating Jarvis widget (Phase 1): the glowing mic orb + live caption strip +
 * "now showing" nav chip + highlight reticle. Lives on every route (mounted in
 * AppShell beside ToastContainer). The orb's CSS layers + the canvas dot-ring
 * track the audio-reactive glow vars; nothing here re-renders per audio frame.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import { Mic, MicOff, Loader2, Volume2 } from 'lucide-preact';
import {
  jarvisState,
  jarvisCaption,
  jarvisNavChip,
  jarvisHighlight,
  jarvisEnabled,
  jarvisVoiceEnabled,
  jarvisPushToTalk,
  jarvisMicPermission,
  jarvisWidgetPos,
  saveWidgetPos,
  registerNavigate,
  loadJarvisManifest,
} from '../lib/jarvis/tools';
import { VoiceClient } from '../lib/jarvis/voiceClient';
import { glowDriveRef } from '../lib/jarvis/glowEngine';
import { drawHud } from '../lib/jarvis/hudRender';
import type { JarvisSessionState } from '../lib/jarvis/tools';
import '../lib/jarvis/jarvis.css';

// Drag tuning: a press must travel this far before it counts as a drag (so a
// tap still toggles the mic), and the orb is ~76px when clamping to the viewport.
const DRAG_THRESHOLD = 6;
const ORB_SIZE = 76;

export function JarvisWidget(): preact.JSX.Element | null {
  const [, setLocation] = useLocation();
  const clientRef = useRef<VoiceClient | null>(null);
  // Active drag gesture (null when not dragging). suppressClickRef swallows the
  // click that fires at the end of a drag so a reposition never toggles the mic.
  const dragRef = useRef<{ id: number; sx: number; sy: number; bx: number; by: number; moved: boolean } | null>(null);
  const suppressClickRef = useRef(false);

  useEffect(() => {
    registerNavigate(setLocation);
    void loadJarvisManifest();
    clientRef.current = new VoiceClient();
    return () => clientRef.current?.disconnect();
  }, []);

  const state = jarvisState.value;
  const enabled = jarvisEnabled.value;
  const caption = jarvisCaption.value;
  const navChip = jarvisNavChip.value;
  const perm = jarvisMicPermission.value;
  useNavChipDismiss(navChip?.ts);

  // Apply the engine's state class to <html> for the idle breathing baseline.
  useEffect(() => {
    const root = document.documentElement;
    if (!root.className.includes('jarvis-')) root.classList.add('jarvis-idle');
  }, []);

  if (!enabled) return null;

  function onMicClick() {
    const c = clientRef.current;
    if (!c) return;
    if (state === 'idle' || state === 'error' || state === 'disabled') {
      c.requestMic();
    } else if (state === 'speaking') {
      c.bargein();
    } else {
      c.disconnect();
    }
  }

  const icon =
    state === 'connecting' || state === 'thinking' ? (
      <Loader2 class="w-[18px] h-[18px] animate-spin" />
    ) : state === 'speaking' ? (
      <Volume2 class="w-[18px] h-[18px]" />
    ) : state === 'error' ? (
      <MicOff class="w-[18px] h-[18px]" />
    ) : (
      <Mic class="w-[18px] h-[18px]" />
    );

  const ptt = jarvisPushToTalk.value;
  const voiceOff = jarvisVoiceEnabled.value === false;
  const pos = jarvisWidgetPos.value;

  // ── Drag-to-move (coexists with click-to-talk and push-to-talk) ──────
  function onOrbPointerDown(e: PointerEvent) {
    const btn = e.currentTarget as HTMLElement;
    btn.setPointerCapture?.(e.pointerId);
    const widget = btn.closest('[data-testid="jarvis-widget"]') as HTMLElement | null;
    const r = widget?.getBoundingClientRect();
    dragRef.current = { id: e.pointerId, sx: e.clientX, sy: e.clientY, bx: r?.left ?? 0, by: r?.top ?? 0, moved: false };
    if (ptt) clientRef.current?.requestMic(); // a tap-hold is push-to-talk; a drag cancels it below
  }
  function onOrbPointerMove(e: PointerEvent) {
    const d = dragRef.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (!d.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    if (!d.moved) {
      d.moved = true;
      if (ptt) clientRef.current?.releaseMic(); // press became a drag → not a PTT hold
    }
    const x = Math.max(4, Math.min(window.innerWidth - ORB_SIZE - 4, d.bx + dx));
    const y = Math.max(4, Math.min(window.innerHeight - ORB_SIZE - 4, d.by + dy));
    jarvisWidgetPos.value = { x, y }; // live move; persisted on pointer-up
  }
  function onOrbPointerUp() {
    const d = dragRef.current;
    dragRef.current = null;
    if (d?.moved) {
      suppressClickRef.current = true;
      if (jarvisWidgetPos.value) saveWidgetPos(jarvisWidgetPos.value);
    } else if (ptt) {
      clientRef.current?.releaseMic(); // genuine PTT tap release
    }
  }
  function onOrbPointerCancel() {
    const d = dragRef.current;
    dragRef.current = null;
    if (ptt && !d?.moved) clientRef.current?.releaseMic();
  }
  function onOrbClick() {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      return; // this click ends a drag, not a tap
    }
    if (!ptt) onMicClick();
  }

  return (
    <div
      data-testid="jarvis-widget"
      // Default anchor: content area, clear of the fixed left sidebar and the
      // bottom-right toasts. Once dragged, an inline left/top overrides it.
      class="fixed bottom-5 left-5 lg:left-[calc(var(--sidebar-width)_+_1.5rem)] z-[60] flex flex-col items-start gap-3 pointer-events-none [&_button]:pointer-events-auto"
      style={pos ? { left: `${pos.x}px`, top: `${pos.y}px`, right: 'auto', bottom: 'auto' } : undefined}
    >
      {caption && (
        <div data-testid="caption" class="jarvis-caption max-w-xs text-body-sm" role="status" aria-live="polite">
          <span class="font-mono text-[11px] uppercase tracking-wide opacity-70">{state === 'listening' ? 'YOU' : 'JARVIS'}</span>
          <div>{caption}</div>
        </div>
      )}

      <div class="relative">
        <OrbCanvas state={state} />
        <button
          data-testid="mic-button"
          type="button"
          class="jarvis-orb"
          // touch-action:none so a drag on touch devices moves the orb instead of
          // scrolling the page. Pointer capture (set on down) keeps move/up firing
          // on THIS button even if the finger drifts off, and releasing on cancel/
          // lost-capture means a drag-away never leaves push-to-talk mic on.
          style={{ touchAction: 'none' }}
          aria-label={`Jarvis (${state})`}
          onClick={onOrbClick}
          onPointerDown={onOrbPointerDown}
          onPointerMove={onOrbPointerMove}
          onPointerUp={onOrbPointerUp}
          onPointerCancel={onOrbPointerCancel}
          onLostPointerCapture={onOrbPointerCancel}
        >
          {icon}
        </button>
      </div>

      {perm === 'denied' && (
        <div class="jarvis-caption text-caption max-w-xs">Microphone blocked. Allow it in your browser, or use the /jarvis text box.</div>
      )}
      {perm === 'unavailable' && (
        <div class="jarvis-caption text-caption max-w-xs">Microphone needs HTTPS. Use the /jarvis text box instead.</div>
      )}
      {voiceOff && (
        <div class="jarvis-caption text-caption max-w-xs">Voice is disabled right now. Type to Jarvis on the /jarvis tab.</div>
      )}

      {navChip && (
        <div data-testid="navigation-chip" class="jarvis-navchip fixed left-1/2 top-4 -translate-x-1/2 px-4 py-1.5 text-caption flex items-center gap-2">
          <Volume2 class="w-3.5 h-3.5" />
          Now showing {navChip.label}
        </div>
      )}

      <HighlightOverlay />
    </div>
  );
}

/** Auto-dismiss the nav chip 4s after it changes (keyed by its timestamp). */
function useNavChipDismiss(ts: number | undefined) {
  useEffect(() => {
    if (ts === undefined) return;
    const t = setTimeout(() => {
      if (jarvisNavChip.value?.ts === ts) jarvisNavChip.value = null;
    }, 4000);
    return () => clearTimeout(t);
  }, [ts]);
}

/** The arc-reactor HUD ring — a leaf that reads glowDriveRef each frame (no
 *  signals) and renders the cinematic Jarvis HUD via drawHud. `state` drives the
 *  accent colour + spin; it's read through a ref so the rAF loop never restarts. */
function OrbCanvas({ state }: { state: JarvisSessionState }): preact.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<JarvisSessionState>(state);
  stateRef.current = state;
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const size = 132;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    let raf = 0;
    const draw = (ts: number) => {
      drawHud(ctx, ts, glowDriveRef, stateRef.current, size);
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} class="jarvis-orb-canvas" aria-hidden="true" style={{ width: 132, height: 132 }} />;
}

/** Draws a reticle around the element the voice referenced; tracks scroll/resize. */
function HighlightOverlay(): preact.JSX.Element | null {
  const target = jarvisHighlight.value;
  const [rect, setRect] = useState<DOMRect | null>(null);
  useEffect(() => {
    if (!target) {
      setRect(null);
      return;
    }
    const find = () => {
      let el: Element | null = null;
      try {
        el = document.querySelector(target) ?? document.querySelector(`[data-testid="${target}"]`);
      } catch {
        el = null;
      }
      setRect(el ? el.getBoundingClientRect() : null);
    };
    find();
    const t = setTimeout(() => (jarvisHighlight.value = null), 4000);
    window.addEventListener('scroll', find, true);
    window.addEventListener('resize', find);
    return () => {
      clearTimeout(t);
      window.removeEventListener('scroll', find, true);
      window.removeEventListener('resize', find);
    };
  }, [target]);
  if (!rect) return null;
  return (
    <div
      class="jarvis-highlight-ring"
      aria-hidden="true"
      style={{ left: rect.left - 6, top: rect.top - 6, width: rect.width + 12, height: rect.height + 12 }}
    />
  );
}

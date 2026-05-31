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
  registerNavigate,
  loadJarvisManifest,
} from '../lib/jarvis/tools';
import { VoiceClient } from '../lib/jarvis/voiceClient';
import { glowDriveRef } from '../lib/jarvis/glowEngine';
import '../lib/jarvis/jarvis.css';

export function JarvisWidget(): preact.JSX.Element | null {
  const [, setLocation] = useLocation();
  const clientRef = useRef<VoiceClient | null>(null);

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

  return (
    <div
      data-testid="jarvis-widget"
      // Sits in the content area, clear of the fixed left sidebar (which it used
      // to overlap and block) and the bottom-right toasts. On mobile the desktop
      // sidebar is hidden, so bottom-left is fine.
      class="fixed bottom-5 left-5 lg:left-[calc(var(--sidebar-width)_+_1.5rem)] z-[60] flex flex-col items-start gap-3 pointer-events-none [&_button]:pointer-events-auto"
    >
      {caption && (
        <div data-testid="caption" class="jarvis-caption max-w-xs text-body-sm" role="status" aria-live="polite">
          <span class="font-mono text-[11px] uppercase tracking-wide opacity-70">{state === 'listening' ? 'YOU' : 'JARVIS'}</span>
          <div>{caption}</div>
        </div>
      )}

      <div class="relative">
        <OrbCanvas />
        <button
          data-testid="mic-button"
          type="button"
          class="jarvis-orb"
          aria-label={`Jarvis (${state})`}
          onClick={ptt ? undefined : onMicClick}
          // Capture the pointer so release/cancel always fire on THIS button even
          // if the finger drifts off it; stop capture on up, cancel, AND lost
          // capture so a drag-away or gesture cancellation never leaves the mic on.
          onPointerDown={
            ptt
              ? (e) => {
                  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
                  clientRef.current?.requestMic();
                }
              : undefined
          }
          onPointerUp={ptt ? () => clientRef.current?.releaseMic() : undefined}
          onPointerCancel={ptt ? () => clientRef.current?.releaseMic() : undefined}
          onLostPointerCapture={ptt ? () => clientRef.current?.releaseMic() : undefined}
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

/** The canvas dot-ring — a leaf that reads glowDriveRef each frame, no signals. */
function OrbCanvas(): preact.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const size = 76;
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    const cx = size / 2;
    const cy = size / 2;
    const DOTS = 36;
    let raf = 0;
    let angle = 0;
    const draw = () => {
      ctx.clearRect(0, 0, size, size);
      const level = glowDriveRef.level;
      angle += 0.01 + level * 0.05;
      const baseR = 26;
      for (let i = 0; i < DOTS; i++) {
        const a = angle + (i / DOTS) * Math.PI * 2;
        const band = glowDriveRef.bands[i % 5] || 0;
        const r = baseR + band * 8 + level * 4;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * (r * 0.62); // tilt → faux 3D
        const alpha = 0.25 + level * 0.6 + band * 0.4;
        ctx.beginPath();
        ctx.arc(x, y, 1.4 + level * 1.2, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(127,233,255,${Math.min(1, alpha)})`;
        ctx.fill();
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} class="jarvis-orb-canvas" aria-hidden="true" style={{ width: 76, height: 76 }} />;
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

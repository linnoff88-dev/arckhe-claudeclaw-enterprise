/**
 * Jarvis — the immersive voice experience. A large arc-reactor orb owns the
 * page; click it to open the live session (WebSocket handshake) and talk. Your
 * voice and Jarvis's voice both drive the orb's audio-reactive HUD, with the
 * AI rendered more pronounced so it's obvious who's speaking. Typing still works
 * as a fallback. The orb shares ONE VoiceClient with the floating widget, so a
 * session started here continues seamlessly if Jarvis navigates you elsewhere.
 */

import { useEffect, useRef, useState } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import { Mic, MicOff, Loader2, Volume2 } from 'lucide-preact';
import {
  jarvisState,
  jarvisCaption,
  jarvisTurns,
  jarvisEnabled,
  jarvisVoiceEnabled,
  jarvisPushToTalk,
  jarvisMicPermission,
  registerNavigate,
  loadJarvisManifest,
  type JarvisSessionState,
} from '../lib/jarvis/tools';
import { getVoiceClient, type VoiceClient } from '../lib/jarvis/voiceClient';
import { runJarvisTextTurn } from '../lib/jarvis/textClient';
import { OrbCanvas } from '../components/OrbCanvas';
import '../lib/jarvis/jarvis.css';

const STATUS: Record<JarvisSessionState, string> = {
  idle: 'Tap to talk',
  connecting: 'Connecting',
  listening: 'Listening',
  thinking: 'Thinking',
  speaking: 'Jarvis speaking',
  error: 'Connection lost',
  disabled: 'Disabled',
};

export function Jarvis() {
  const [, setLocation] = useLocation();
  const clientRef = useRef<VoiceClient | null>(null);
  const [input, setInput] = useState('');

  useEffect(() => {
    registerNavigate(setLocation);
    void loadJarvisManifest();
    clientRef.current = getVoiceClient();
    const root = document.documentElement;
    if (!root.className.includes('jarvis-')) root.classList.add('jarvis-idle');
    // No disconnect on unmount: the shared client keeps the session alive so it
    // hands off to the floating widget if Jarvis navigates you off this page.
  }, []);

  const state = jarvisState.value;
  const caption = jarvisCaption.value;
  const enabled = jarvisEnabled.value;
  const voiceEnabled = jarvisVoiceEnabled.value !== false;
  const perm = jarvisMicPermission.value;
  const turns = jarvisTurns.value;
  const ptt = jarvisPushToTalk.value;

  const icon =
    state === 'connecting' || state === 'thinking' ? (
      <Loader2 class="animate-spin" />
    ) : state === 'speaking' ? (
      <Volume2 />
    ) : state === 'error' ? (
      <MicOff />
    ) : (
      <Mic />
    );

  function onOrb() {
    const c = clientRef.current;
    if (!c || !enabled) return;
    if (state === 'idle' || state === 'error' || state === 'disabled') c.requestMic();
    else if (state === 'speaking') c.bargein();
    else c.disconnect();
  }

  async function submitText(e: Event) {
    e.preventDefault();
    const t = input.trim();
    if (!t || state === 'thinking') return;
    setInput('');
    await runJarvisTextTurn(t);
  }

  const who = state === 'listening' ? 'YOU' : state === 'speaking' ? 'JARVIS' : '';
  const hint = !enabled
    ? 'Jarvis is disabled for your token. An administrator controls this from Kill Switches.'
    : state === 'idle'
      ? 'Click the orb and ask me anything. I can look around and move the dashboard for you.'
      : state === 'listening'
        ? 'Listening — go ahead.'
        : '';

  return (
    <div data-testid="jarvis-console" class="jarvis-stage">
      <div class="jarvis-hero">
        <button
          class="jarvis-hero-orb"
          data-testid="mic-button"
          type="button"
          aria-label={`Jarvis (${state})`}
          onClick={ptt ? undefined : onOrb}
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
        >
          <OrbCanvas state={state} size={420} />
          <span class="jarvis-orb">{icon}</span>
        </button>

        <div class="jarvis-hero-status" data-testid="jarvis-state">
          <span class="dot" />
          {STATUS[state]}
          {who ? ` · ${who}` : ''}
        </div>

        <div class="jarvis-hero-caption" data-testid="jarvis-caption" aria-live="polite">
          {caption || <span class="jarvis-hero-hint">{hint}</span>}
        </div>

        {perm === 'denied' && <div class="jarvis-hero-hint">Microphone blocked. Allow it in your browser, or type below.</div>}
        {!voiceEnabled && <div class="jarvis-hero-hint">Voice is off right now. You can still type to Jarvis below.</div>}

        {turns.length > 0 && (
          <div class="jarvis-hero-log" role="log" aria-live="polite">
            {turns.slice(-4).map((t) => (
              <div key={t.id}>
                <span class={t.role === 'user' ? 'who-you' : 'who-jarvis'}>{t.role === 'user' ? 'You' : 'Jarvis'}</span> {t.text}
              </div>
            ))}
          </div>
        )}
      </div>

      <div class="jarvis-hero-foot">
        <form onSubmit={submitText} class="flex gap-2 w-full max-w-md">
          <input
            data-testid="jarvis-input"
            value={input}
            onInput={(e) => setInput((e.target as HTMLInputElement).value)}
            placeholder="…or type to Jarvis"
            disabled={!enabled}
            class="flex-1 rounded-lg px-4 py-2 text-body-sm focus:outline-none focus:ring-2"
            style={{ background: 'rgba(5,20,33,0.6)', border: '1px solid rgba(43,210,255,0.25)', color: 'var(--jarvis-text)' }}
          />
          <button
            data-testid="jarvis-send"
            type="submit"
            disabled={!enabled || !input.trim() || state === 'thinking'}
            class="px-4 py-2 rounded-lg text-body-sm font-medium disabled:opacity-40"
            style={{ background: 'rgba(43,210,255,0.18)', border: '1px solid rgba(43,210,255,0.35)', color: 'var(--jarvis-text-mono)' }}
          >
            Send
          </button>
        </form>
        <label class="flex items-center gap-2 text-body-sm cursor-pointer whitespace-nowrap" style={{ color: '#8fb6c8' }}>
          <input
            type="checkbox"
            checked={ptt}
            onChange={(e) => {
              const on = (e.target as HTMLInputElement).checked;
              jarvisPushToTalk.value = on;
              localStorage.setItem('cce_jarvis_ptm', String(on));
            }}
          />
          Push-to-talk
        </label>
      </div>
    </div>
  );
}

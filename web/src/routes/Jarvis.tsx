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
  jarvisNavHistory,
  jarvisEnabled,
  jarvisVoiceEnabled,
  jarvisPushToTalk,
  jarvisMicPermission,
  jarvisManifest,
  jarvisTextModel,
  setJarvisTextModel,
  registerNavigate,
  loadJarvisManifest,
  type JarvisSessionState,
} from '../lib/jarvis/tools';
import { Select } from '../components/Select';
import { getVoiceClient, type VoiceClient } from '../lib/jarvis/voiceClient';
import { runJarvisTextTurn } from '../lib/jarvis/textClient';
import { OrbCanvas } from '../components/OrbCanvas';
import { JarvisSpotlight, JarvisCardLayer } from '../components/JarvisHud';
import { Toggle } from '../components/Toggle';
import { Navigation } from 'lucide-preact';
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

// Starter prompts so a first-time user knows what Jarvis can answer. Clicking one
// runs it through the SAME text path as the input box (runJarvisTextTurn), so a
// pill is just a pre-filled question, not a separate code path.
// Three starters keep the foot airy; everything else is one question away.
const EXAMPLE_PROMPTS = [
  'Give me a tour of the dashboard',
  "What's my spend today?",
  'Which agents are unhealthy?',
];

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

  // Single send path for both the input form and the example pills, so a pill
  // submits exactly like typing the question and pressing Send.
  async function sendPrompt(text: string) {
    const t = text.trim();
    if (!t || !enabled || state === 'thinking') return;
    setInput('');
    await runJarvisTextTurn(t);
  }

  async function submitText(e: Event) {
    e.preventDefault();
    await sendPrompt(input);
  }

  const who = state === 'listening' ? 'YOU' : state === 'speaking' ? 'JARVIS' : '';
  // ONE quiet line when idle — it carries the read-only promise too, so the
  // header doesn't need a subtitle or a disclaimer pill stacked above the orb.
  const hint = !enabled
    ? 'Jarvis is disabled for your token. An administrator controls this from Kill Switches.'
    : state === 'idle'
      ? 'Tap the orb or type below. I can look around and move the dashboard — read-only, I never change anything.'
      : state === 'listening'
        ? 'Listening — go ahead.'
        : '';

  return (
    <div data-testid="jarvis-console" class="jarvis-stage">
      <div class="jarvis-hero">
        <header class="jarvis-hero-head">
          <h1 class="jarvis-hero-title" data-testid="jarvis-title" data-tour="jarvis-title">Jarvis</h1>
        </header>

        <button
          class="jarvis-hero-orb"
          data-testid="mic-button"
          data-tour="jarvis-orb"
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

        <Transcript />
      </div>

      <div class="jarvis-hero-foot">
        <div class="jarvis-hero-pills" data-testid="jarvis-pills" data-tour="jarvis-pills">
          {EXAMPLE_PROMPTS.map((p) => (
            <button
              key={p}
              type="button"
              class="jarvis-hero-pill"
              disabled={!enabled || state === 'thinking'}
              onClick={() => void sendPrompt(p)}
            >
              {p}
            </button>
          ))}
        </div>
        <form onSubmit={submitText} class="flex gap-2 w-full max-w-md">
          <input
            data-testid="jarvis-input"
            data-tour="jarvis-input"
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
        <ModelPicker />
        <Toggle
          size="sm"
          checked={ptt}
          ariaLabel="Push-to-talk"
          onChange={(on) => {
            jarvisPushToTalk.value = on;
            localStorage.setItem('cce_jarvis_ptm', String(on));
          }}
        >
          <span class="text-body-sm whitespace-nowrap" style={{ color: '#8fb6c8' }}>Push-to-talk</span>
        </Toggle>
      </div>

      {/* The floating widget hides on /jarvis, so this page mounts its own HUD
          layers — Jarvis can still spotlight and project cards here. */}
      <JarvisSpotlight />
      <JarvisCardLayer />
    </div>
  );
}

/**
 * Model picker for TYPED turns: the deploy's default Claude model plus the
 * selectable Anthropic family from the manifest. The server re-validates the
 * choice on every turn (an unknown id silently falls back to the default), and
 * voice always runs on Nova Sonic regardless — hence the tooltip.
 */
function ModelPicker(): preact.JSX.Element | null {
  const m = jarvisManifest.value;
  if (!m?.models || m.models.length < 2) return null;
  const defaultName = m.models.find((x) => x.id === m.model)?.name ?? 'Default';
  return (
    <div title="Model for typed Jarvis turns. Voice always uses Nova Sonic." data-testid="jarvis-model-picker" data-tour="jarvis-model-picker">
      <Select
        size="sm"
        value={jarvisTextModel.value}
        onChange={setJarvisTextModel}
        options={[
          { value: '', label: `Model: ${defaultName} (default)` },
          ...m.models.filter((x) => x.id !== m.model).map((x) => ({ value: x.id, label: `Model: ${x.name}` })),
        ]}
      />
    </div>
  );
}

/**
 * The session transcript: spoken/typed turns interleaved (by time) with the
 * navigation moves Jarvis made, so a tour reads back as a story — "You: give me
 * a tour" → [Overview] → "Jarvis: this is mission control…". Scrollable, pinned
 * to the newest entry.
 */
function Transcript(): preact.JSX.Element | null {
  const turns = jarvisTurns.value;
  const navs = jarvisNavHistory.value;
  const ref = useRef<HTMLDivElement | null>(null);
  const entries = [
    ...turns.map((t) => ({ ts: t.ts, key: t.id, kind: 'turn' as const, turn: t })),
    ...navs.map((n) => ({ ts: n.ts, key: `nav-${n.ts}`, kind: 'nav' as const, nav: n })),
  ].sort((a, b) => a.ts - b.ts);
  useEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [entries.length, turns[turns.length - 1]?.text]);
  if (entries.length === 0) return null;
  return (
    <div ref={ref} class="jarvis-transcript" role="log" aria-live="polite" data-testid="jarvis-transcript" data-tour="jarvis-transcript">
      {entries.map((e) =>
        e.kind === 'turn' ? (
          <div key={e.key} class={`jarvis-transcript-row ${e.turn.role === 'user' ? 'from-you' : 'from-jarvis'}`}>
            <span class={e.turn.role === 'user' ? 'who-you' : 'who-jarvis'}>
              {e.turn.role === 'user' ? 'You' : 'Jarvis'}
            </span>{' '}
            {e.turn.text}
          </div>
        ) : (
          <div key={e.key} class="jarvis-transcript-nav">
            <Navigation class="w-3 h-3" />
            {e.nav.label}
          </div>
        ),
      )}
    </div>
  );
}

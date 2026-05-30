/**
 * Jarvis console (Phase 0). A text-only proof of the navigate + query loop:
 * type an intent, the relay's LLM drives navigate/query tool calls over SSE,
 * the dashboard follows along, and every action is on the audit trail.
 *
 * Phase 1 adds the floating mic widget + voice; this console becomes the
 * inspect/govern surface (transcript, action log, kill-switch status).
 */

import { useState, useEffect } from 'preact/hooks';
import { useLocation } from 'wouter-preact';
import {
  jarvisState,
  jarvisCaption,
  jarvisTurns,
  jarvisNavHistory,
  jarvisManifest,
  jarvisEnabled,
  jarvisPushToTalk,
  registerNavigate,
  loadJarvisManifest,
  type JarvisSessionState,
} from '../lib/jarvis/tools';
import { runJarvisTextTurn } from '../lib/jarvis/textClient';

const STATE_LABEL: Record<JarvisSessionState, string> = {
  idle: 'Ready',
  connecting: 'Connecting',
  listening: 'Listening',
  thinking: 'Thinking…',
  speaking: 'Speaking',
  error: 'Error',
  disabled: 'Disabled',
};

function stateClass(s: JarvisSessionState): string {
  if (s === 'error' || s === 'disabled') return 'bg-danger/10 text-danger';
  if (s === 'thinking' || s === 'connecting') return 'bg-warning/10 text-warning';
  return 'bg-success/10 text-success';
}

export function Jarvis() {
  const [, setLocation] = useLocation();
  const [input, setInput] = useState('');

  useEffect(() => {
    registerNavigate(setLocation);
    void loadJarvisManifest();
  }, []);

  const state = jarvisState.value;
  const caption = jarvisCaption.value;
  const turns = jarvisTurns.value;
  const navHistory = jarvisNavHistory.value;
  const manifest = jarvisManifest.value;
  const enabled = jarvisEnabled.value;

  async function submit(e: Event) {
    e.preventDefault();
    const t = input.trim();
    if (!t || state === 'thinking') return;
    setInput('');
    await runJarvisTextTurn(t);
  }

  return (
    <div data-testid="jarvis-console" class="max-w-5xl mx-auto space-y-6">
      <header class="flex items-center justify-between gap-4">
        <div>
          <h1 class="text-display-sm text-primary">Jarvis</h1>
          <p class="text-body-sm text-muted">Read-only co-pilot. It can look and report, and move the dashboard for you. It cannot change anything yet.</p>
        </div>
        <span
          data-testid="jarvis-state"
          class={`text-caption px-3 py-1 rounded-full font-medium ${stateClass(state)}`}
        >
          {STATE_LABEL[state]}
        </span>
      </header>

      {!enabled && (
        <div class="bg-danger/10 border border-danger/30 text-danger rounded-xl p-4 text-body-sm">
          Jarvis is currently disabled for your token. An administrator controls this from the Kill Switches page.
        </div>
      )}

      <form onSubmit={submit} class="flex gap-2">
        <input
          data-testid="jarvis-input"
          value={input}
          onInput={(e) => setInput((e.target as HTMLInputElement).value)}
          placeholder='Try: "go to agents and tell me how they are doing"'
          class="flex-1 bg-surface border border-border rounded-lg px-4 py-2.5 text-body-sm text-primary placeholder:text-muted focus:outline-none focus:ring-2 focus:ring-accent/40"
          disabled={!enabled}
        />
        <button
          data-testid="jarvis-send"
          type="submit"
          disabled={!enabled || state === 'thinking' || !input.trim()}
          class="px-5 py-2.5 rounded-lg bg-accent text-white text-body-sm font-medium disabled:opacity-40"
        >
          Send
        </button>
      </form>

      {caption && (
        <p data-testid="jarvis-caption" class="text-body-sm text-secondary italic" aria-live="polite">
          {caption}
        </p>
      )}

      <section class="bg-surface border border-border rounded-xl p-5 flex items-center justify-between gap-4">
        <div>
          <h2 class="text-heading-sm text-primary">Voice</h2>
          <p class="text-body-sm text-muted">Tap the glowing mic at the bottom-left to talk. Or just type above.</p>
        </div>
        <label class="flex items-center gap-2 text-body-sm text-secondary cursor-pointer">
          <input
            type="checkbox"
            checked={jarvisPushToTalk.value}
            onChange={(e) => {
              const on = (e.target as HTMLInputElement).checked;
              jarvisPushToTalk.value = on;
              localStorage.setItem('cce_jarvis_ptm', String(on));
            }}
          />
          Push-to-talk
        </label>
      </section>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <section class="lg:col-span-2 bg-surface border border-border rounded-xl p-5">
          <h2 class="text-heading-sm text-primary mb-3">Transcript</h2>
          <div data-testid="jarvis-transcript" role="log" aria-live="polite" class="space-y-3 max-h-96 overflow-y-auto">
            {turns.length === 0 && <p class="text-body-sm text-muted">No turns yet. Ask Jarvis something.</p>}
            {turns.map((t) => (
              <div key={t.id} class="text-body-sm">
                <span class={t.role === 'user' ? 'text-accent font-medium' : 'text-primary font-medium'}>
                  {t.role === 'user' ? 'You' : 'Jarvis'}
                </span>
                <span class="text-secondary"> · {t.text}</span>
              </div>
            ))}
          </div>
        </section>

        <section class="bg-surface border border-border rounded-xl p-5">
          <h2 class="text-heading-sm text-primary mb-3">Navigation history</h2>
          <ul data-testid="jarvis-nav-history" class="space-y-2">
            {navHistory.length === 0 && <li class="text-body-sm text-muted">Jarvis hasn't navigated yet.</li>}
            {navHistory.map((n) => (
              <li key={n.ts} class="text-body-sm text-secondary">
                <span class="text-primary">{n.label}</span>
                <span class="text-muted"> · {n.route}</span>
              </li>
            ))}
          </ul>
        </section>
      </div>

      <section class="bg-surface border border-border rounded-xl p-5">
        <div class="flex items-center justify-between mb-3">
          <h2 class="text-heading-sm text-primary">Manifest</h2>
          {manifest && (
            <div class="flex gap-2">
              <span class="text-caption px-2 py-0.5 rounded-full bg-success/10 text-success">role: {manifest.role}</span>
              <span class={`text-caption px-2 py-0.5 rounded-full ${manifest.voiceEnabled ? 'bg-success/10 text-success' : 'bg-surface-hover text-muted'}`}>
                voice {manifest.voiceEnabled ? 'on' : 'off'}
              </span>
            </div>
          )}
        </div>
        {!manifest && <p class="text-body-sm text-muted">Loading manifest…</p>}
        {manifest && (
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <h3 class="text-caption text-muted uppercase mb-2">Routes ({manifest.routes.length})</h3>
              <div class="flex flex-wrap gap-1.5">
                {manifest.routes.map((r) => (
                  <span key={r.route} class="text-caption px-2 py-0.5 rounded bg-surface-hover text-secondary">{r.route}</span>
                ))}
              </div>
            </div>
            <div>
              <h3 class="text-caption text-muted uppercase mb-2">Query resources ({manifest.resources.length})</h3>
              <div class="flex flex-wrap gap-1.5">
                {manifest.resources.map((r) => (
                  <span key={r.resource} class="text-caption px-2 py-0.5 rounded bg-surface-hover text-secondary">
                    {r.resource}
                    {r.minRole !== 'viewer' && <span class="text-warning"> ({r.minRole})</span>}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

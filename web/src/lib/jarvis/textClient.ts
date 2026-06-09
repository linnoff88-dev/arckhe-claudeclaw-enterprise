/**
 * Phase 0 Jarvis text client. POSTs a prompt to the SSE endpoint
 * `POST /api/jarvis/text-turn` and drives the shared signals: assistant
 * `transcript` events become turns + caption, and `tool_call` events are
 * dispatched to the browser tool registry (navigate updates wouter, etc.).
 *
 * Mirrors the streaming-consumption pattern in pages/Chat.tsx (fetch +
 * ReadableStream reader) but parses Hono SSE blocks (`event:`/`data:`).
 * Phase 1 replaces this with the WebSocket voice client; the signals stay.
 */

import { getToken } from '../api';
import {
  jarvisState,
  jarvisCaption,
  jarvisTextModel,
  dispatchToolCall,
  pushTurn,
  streamJarvisTurn,
  resetJarvisStream,
  freshestViewForRoute,
  friendlyJarvisError,
  currentRoute,
} from './tools';

// Multi-turn conversation history for the TEXT path. The SSE turn is one-way, so
// the server cannot keep state between requests; the client owns the transcript
// and replays prior turns each turn instead of rebuilding from scratch. We keep a
// compact role/text list (the model never needs tool-call internals) and append
// the committed assistant reply when the turn closes. Capped so a long session
// can't grow the request unbounded.
interface HistoryTurn {
  role: 'user' | 'assistant';
  text: string;
}
const MAX_HISTORY_TURNS = 16;
let history: HistoryTurn[] = [];
// The route the carried history belongs to. The text path's history is module
// state that would otherwise outlive a page/session context: if the user walks to
// an unrelated page (not a Jarvis-driven navigate) and starts a new question, the
// old thread is stale. We scope history to a page context and reset it when that
// context changes, so it stays bounded AND doesn't bleed across unrelated views.
let historyRoute: string | null = null;

/** Clear the carried conversation (e.g. when the user opens a fresh session or
 *  the page/session context resets). Bounds and scopes the text-path history. */
export function resetJarvisHistory(): void {
  history = [];
  historyRoute = null;
}

// ── Navigation pacing ───────────────────────────────────────────────
// A guided tour arrives as ONE streamed response carrying several navigate
// tool_calls back to back — dispatched raw, the pages flash by in a second.
// Chain same-turn navigations with a minimum dwell so each stop is actually
// seen. The first navigate of a turn fires immediately; voice is naturally
// paced by speech and doesn't go through this path.
const NAV_DWELL_MS = 3500;
let navChain: Promise<void> = Promise.resolve();
let lastNavAt = 0;

function scheduleNavigate(toolName: string, input: Record<string, unknown>): void {
  navChain = navChain.then(async () => {
    const wait = Math.max(0, lastNavAt + NAV_DWELL_MS - Date.now());
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    lastNavAt = Date.now();
    dispatchToolCall(toolName, input);
  });
}

export async function runJarvisTextTurn(text: string): Promise<void> {
  const prompt = text.trim();
  if (!prompt) return;

  resetJarvisStream();
  jarvisState.value = 'thinking';
  jarvisCaption.value = '';
  lastNavAt = 0; // new turn → its first navigate fires immediately
  pushTurn('user', prompt);

  // Snapshot what is on screen NOW so the model is screen-aware on the text path
  // too: read_view can return real content and the system prompt knows the route.
  // freshestViewForRoute prefers the view a PRIOR turn's navigate auto-read into
  // the shared signal once that page mounted (the SSE turn that navigated was
  // one-way, so the new page surfaces here, on the next turn).
  const { route, query } = currentRoute();
  const view = { route, query, summary: freshestViewForRoute(route) };

  // Page-context reset: if the user moved to an unrelated page between turns (not
  // a Jarvis-driven navigate, which keeps the thread coherent), drop the carried
  // thread so history stays bounded and scoped to the current view. This is the
  // real caller for resetJarvisHistory — it fires whenever the context resets.
  const here = route.split('?')[0].replace(/\/+$/, '') || '/';
  if (historyRoute !== null && historyRoute !== here) resetJarvisHistory();
  historyRoute = here;

  // The history to SEND is everything before this user turn.
  const priorHistory = history.slice(-MAX_HISTORY_TURNS);
  let assistantReply = '';

  let res: Response;
  try {
    res = await fetch('/api/jarvis/text-turn', {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text: prompt,
        history: priorHistory,
        view,
        // '' = deploy default; the server validates any explicit choice.
        ...(jarvisTextModel.value ? { model: jarvisTextModel.value } : {}),
      }),
    });
  } catch {
    jarvisState.value = 'error';
    jarvisCaption.value = friendlyJarvisError('connection_failed');
    return;
  }

  if (res.status === 503) {
    jarvisState.value = 'disabled';
    jarvisCaption.value = 'Jarvis is disabled.';
    return;
  }
  if (!res.ok || !res.body) {
    jarvisState.value = 'error';
    jarvisCaption.value = 'Request failed.';
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  // The final assistant text for THIS turn, accumulated so it can be committed to
  // the carried history once the stream closes cleanly.
  const ctx = { assistantText: '', errored: false };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        handleBlock(block, ctx);
      }
    }
  } catch {
    resetJarvisStream();
    jarvisState.value = 'error';
    ctx.errored = true;
  }

  resetJarvisStream();
  if (jarvisState.value === 'thinking') jarvisState.value = 'idle';

  // Commit this turn to the carried history only if it produced a reply (a failed
  // turn is not recorded, so a retry sees the same prior context). The user prompt
  // is paired with the assistant reply so the next turn replays a coherent thread.
  assistantReply = ctx.assistantText.trim();
  if (!ctx.errored && assistantReply) {
    const turnPair: HistoryTurn[] = [
      { role: 'user', text: prompt },
      { role: 'assistant', text: assistantReply },
    ];
    history = [...history, ...turnPair].slice(-MAX_HISTORY_TURNS);
  }
  // Re-anchor the history scope to where we ENDED this turn. A Jarvis-driven
  // navigate during this turn (the model calling navigate) lands us on a new
  // route, but that thread is coherent ("take me to Cost" → "what's the spend?"),
  // so we keep history and just move the anchor. Only a user manually walking to
  // an unrelated page between turns trips the start-of-turn reset above.
  historyRoute = (currentRoute().route.split('?')[0].replace(/\/+$/, '') || '/');
  // If this turn navigated, the new page auto-reads into the shared view on mount;
  // because the SSE turn is one-way, the NEXT runJarvisTextTurn snapshots that via
  // freshestViewForRoute and so carries the page Jarvis just opened — same-turn is
  // not possible here, so the navigated view is reflected on the next turn.
}

function handleBlock(raw: string, ctx: { assistantText: string; errored: boolean }): void {
  let event = 'message';
  const dataLines: string[] = [];
  for (const line of raw.split('\n')) {
    // Per the SSE spec, multiple data: lines join with '\n' and one leading
    // space after the colon is stripped.
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  const data = dataLines.join('\n');
  if (!data && event === 'message') return;

  switch (event) {
    case 'transcript': {
      try {
        const t = JSON.parse(data) as { text: string; role?: string; final?: boolean };
        if (t.text) {
          jarvisCaption.value = t.text;
          // Partials arrive final:false (cumulative); the closing frame is final:true.
          // A frame with no `final` (any legacy full-text transcript) commits at once.
          streamJarvisTurn(t.text, t.final !== false);
          // Track the latest cumulative assistant text for history. The model may
          // emit multiple committed text blocks across a tool loop; keep the last.
          ctx.assistantText = t.text;
        }
      } catch {
        /* ignore malformed frame */
      }
      break;
    }
    case 'tool_call': {
      try {
        const tc = JSON.parse(data) as { toolUseId: string; toolName: string; input?: Record<string, unknown> };
        // Navigations are paced (a multi-stop tour must dwell on each page);
        // everything else dispatches as it streams.
        if (tc.toolName === 'navigate') scheduleNavigate(tc.toolName, tc.input ?? {});
        else dispatchToolCall(tc.toolName, tc.input ?? {});
      } catch {
        /* ignore malformed frame */
      }
      break;
    }
    case 'error': {
      resetJarvisStream();
      jarvisState.value = 'error';
      // Render plain English while keeping the raw code for support (debug log).
      // The friendly text lands in the caption; the code is what the server sent.
      console.debug('[jarvis] error code:', data);
      jarvisCaption.value = friendlyJarvisError(data);
      ctx.errored = true;
      break;
    }
    case 'done': {
      resetJarvisStream();
      jarvisState.value = data === 'error' ? 'error' : 'idle';
      if (data === 'error') ctx.errored = true;
      break;
    }
    default:
      break;
  }
}

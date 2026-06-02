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
  dispatchToolCall,
  pushTurn,
  streamJarvisTurn,
  resetJarvisStream,
} from './tools';

export async function runJarvisTextTurn(text: string): Promise<void> {
  const prompt = text.trim();
  if (!prompt) return;

  resetJarvisStream();
  jarvisState.value = 'thinking';
  jarvisCaption.value = '';
  pushTurn('user', prompt);

  let res: Response;
  try {
    res = await fetch('/api/jarvis/text-turn', {
      method: 'POST',
      headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: prompt }),
    });
  } catch {
    jarvisState.value = 'error';
    jarvisCaption.value = 'Connection failed.';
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
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buffer.indexOf('\n\n')) !== -1) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        handleBlock(block);
      }
    }
  } catch {
    resetJarvisStream();
    jarvisState.value = 'error';
  }

  resetJarvisStream();
  if (jarvisState.value === 'thinking') jarvisState.value = 'idle';
}

function handleBlock(raw: string): void {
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
        }
      } catch {
        /* ignore malformed frame */
      }
      break;
    }
    case 'tool_call': {
      try {
        const tc = JSON.parse(data) as { toolUseId: string; toolName: string; input?: Record<string, unknown> };
        dispatchToolCall(tc.toolName, tc.input ?? {});
      } catch {
        /* ignore malformed frame */
      }
      break;
    }
    case 'error': {
      resetJarvisStream();
      jarvisState.value = 'error';
      jarvisCaption.value = `Error: ${data}`;
      break;
    }
    case 'done': {
      resetJarvisStream();
      jarvisState.value = data === 'error' ? 'error' : 'idle';
      break;
    }
    default:
      break;
  }
}

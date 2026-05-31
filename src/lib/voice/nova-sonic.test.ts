import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  createNovaSonicSession,
  __setNovaClientForTest,
  type NovaSonicCallbacks,
} from './nova-sonic.js';

const enc = new TextEncoder();
const flush = () => new Promise((r) => setTimeout(r, 15));

/** A controllable async-iterable output stream for the fake Bedrock client. */
function controllableStream() {
  const q: unknown[] = [];
  const waiters: Array<(r: IteratorResult<unknown>) => void> = [];
  let closed = false;
  return {
    push(ev: unknown) {
      const w = waiters.shift();
      if (w) w({ value: ev, done: false });
      else q.push(ev);
    },
    close() {
      closed = true;
      let w;
      while ((w = waiters.shift())) w({ value: undefined, done: true });
    },
    iterable: {
      [Symbol.asyncIterator]() {
        return {
          next: (): Promise<IteratorResult<unknown>> => {
            if (q.length) return Promise.resolve({ value: q.shift(), done: false });
            if (closed) return Promise.resolve({ value: undefined, done: true });
            return new Promise((res) => waiters.push(res));
          },
        };
      },
    },
  };
}

/** A Nova OUTPUT chunk: { chunk: { bytes: utf8(JSON({event:{<type>:payload}})) } }. */
function out(type: string, payload: unknown) {
  return { chunk: { bytes: enc.encode(JSON.stringify({ event: { [type]: payload } })) } };
}

function makeCallbacks(): NovaSonicCallbacks & { calls: Record<string, unknown[]> } {
  const calls: Record<string, unknown[]> = { audio: [], text: [], barge: [], tool: [], err: [], close: [] };
  return {
    calls,
    onAudioOut: (b64) => calls.audio.push(b64),
    onTextTranscript: (t, role) => calls.text.push({ t, role }),
    onBargeIn: () => calls.barge.push(true),
    onToolUse: async (id, name, input) => {
      calls.tool.push({ id, name, input });
      return { ok: true };
    },
    onError: (e) => calls.err.push(e.message),
    onClose: () => calls.close.push(true),
  };
}

describe('nova-sonic wrapper (mock stream)', () => {
  let inputEvents: string[];
  let stream: ReturnType<typeof controllableStream>;

  beforeEach(() => {
    inputEvents = [];
    stream = controllableStream();
    const fakeClient = {
      send: (cmd: { input: { body: AsyncIterable<{ chunk: { bytes: Uint8Array } }> } }) => {
        // Drain the input generator in the background, recording event types.
        void (async () => {
          for await (const chunk of cmd.input.body) {
            const parsed = JSON.parse(new TextDecoder().decode(chunk.chunk.bytes));
            inputEvents.push(Object.keys(parsed.event)[0]);
          }
        })();
        return Promise.resolve({ body: stream.iterable });
      },
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    __setNovaClientForTest(fakeClient as any);
  });
  afterEach(() => __setNovaClientForTest(null));

  it('emits the init event sequence, then audioInput, then the stop sequence', async () => {
    const cb = makeCallbacks();
    const session = createNovaSonicSession(
      { modelId: 'amazon.nova-2-sonic-v1:0', region: 'us-east-1', systemPrompt: 'hi', tools: [] },
      cb,
    );
    session.pushAudio('AAAA');
    await flush();
    stream.close();
    await session.stop();
    await flush();

    expect(inputEvents.slice(0, 2)).toEqual(['sessionStart', 'promptStart']);
    expect(inputEvents).toContain('audioInput');
    expect(inputEvents.slice(-2)).toEqual(['promptEnd', 'sessionEnd']);
    expect(session.isActive).toBe(false);
  });

  it('dispatches audioOutput → onAudioOut and textOutput → onTextTranscript', async () => {
    const cb = makeCallbacks();
    createNovaSonicSession(
      { modelId: 'm', region: 'us-east-1', systemPrompt: 's', tools: [] },
      cb,
    );
    stream.push(out('audioOutput', { content: 'PCM24K', role: 'ASSISTANT' }));
    stream.push(out('textOutput', { content: 'two agents healthy', role: 'ASSISTANT' }));
    await flush();
    expect(cb.calls.audio).toEqual(['PCM24K']);
    expect(cb.calls.text).toContainEqual({ t: 'two agents healthy', role: 'ASSISTANT' });
  });

  it('forwards a barge-in on an interrupted assistant turn', async () => {
    const cb = makeCallbacks();
    createNovaSonicSession({ modelId: 'm', region: 'us-east-1', systemPrompt: 's', tools: [] }, cb);
    stream.push(out('textOutput', { content: '(interrupted)', role: 'ASSISTANT' }));
    await flush();
    expect(cb.calls.barge).toEqual([true]);
  });

  it('drives a tool-use round trip: accumulate → onToolUse → feed result back', async () => {
    const cb = makeCallbacks();
    createNovaSonicSession({ modelId: 'm', region: 'us-east-1', systemPrompt: 's', tools: [] }, cb);
    stream.push(out('toolUse', { toolUseId: 't1', toolName: 'query', content: '{"resource":"agents"}' }));
    stream.push(out('contentEnd', { type: 'TOOL' }));
    await flush();
    expect(cb.calls.tool).toContainEqual({ id: 't1', name: 'query', input: { resource: 'agents' } });
    // The tool result was fed back into the input stream.
    expect(inputEvents).toContain('toolResult');
  });

  it('surfaces a stream error to onError', async () => {
    const cb = makeCallbacks();
    createNovaSonicSession({ modelId: 'm', region: 'us-east-1', systemPrompt: 's', tools: [] }, cb);
    stream.push({ modelStreamErrorException: { message: 'boom' } });
    await flush();
    expect(cb.calls.err.length).toBeGreaterThanOrEqual(1);
  });

  it('calls onClose when the output stream ends', async () => {
    const cb = makeCallbacks();
    const session = createNovaSonicSession({ modelId: 'm', region: 'us-east-1', systemPrompt: 's', tools: [] }, cb);
    stream.close();
    await session.stop();
    await flush();
    expect(cb.calls.close).toEqual([true]);
  });
});

import { useState, useEffect, useRef } from 'preact/hooks';
import { useRoute } from 'wouter-preact';
import { api, getToken } from '../lib/api';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';

interface Agent { id: string; displayName: string; status: string }
interface Message { role: 'user' | 'assistant'; text: string; ts: number }

export function Chat() {
  const [, params] = useRoute('/chat/:agentId');
  const [agents, setAgents] = useState<Agent[]>([]);
  const [agentId, setAgentId] = useState(params?.agentId ?? '');
  const [chatId] = useState(`dashboard:${Date.now()}`);
  const [messages, setMessages] = useState<Message[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.get<{ agents: Agent[] }>('/agents').then((d) => {
      setAgents(d.agents.filter((a) => a.status === 'active'));
      if (!agentId && d.agents.length > 0) setAgentId(d.agents[0].id);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamText]);

  async function send() {
    const text = input.trim();
    if (!text || streaming || !agentId) return;
    setInput('');
    const userMsg: Message = { role: 'user', text, ts: Date.now() / 1000 };
    setMessages((prev) => [...prev, userMsg]);
    setStreaming(true);
    setStreamText('');

    try {
      const token = getToken();
      const res = await fetch('/api/test-turn/stream', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, agentId, chatId }),
      });
      if (!res.ok || !res.body) throw new Error('Stream failed');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let fullText = '';
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6);
            fullText = data;
            setStreamText(data);
          } else if (line.startsWith('event: final')) {
            // next data line has the final JSON
          } else if (line.startsWith('event: done')) {
            break;
          } else if (line.startsWith('event: error')) {
            // next data line has error
          }
        }
      }

      if (fullText) {
        try {
          const parsed = JSON.parse(fullText);
          fullText = parsed.text ?? fullText;
        } catch { /* use raw text */ }
      }
      setMessages((prev) => [...prev, { role: 'assistant', text: fullText, ts: Date.now() / 1000 }]);
    } catch {
      setMessages((prev) => [...prev, { role: 'assistant', text: 'Error: Failed to get response.', ts: Date.now() / 1000 }]);
    }
    setStreamText('');
    setStreaming(false);
  }

  return (
    <div class="flex flex-col h-[calc(100vh-var(--header-height)-3rem)]">
      <div class="flex items-center gap-4 mb-4">
        <h1 class="text-display-sm text-primary font-bold">Chat</h1>
        <select
          value={agentId}
          onChange={(e) => { setAgentId((e.target as HTMLSelectElement).value); setMessages([]); }}
          class="bg-surface border border-border rounded-lg px-3 py-1.5 text-body-sm focus:ring-2 focus:ring-primary/50 outline-none"
        >
          {agents.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
        </select>
      </div>

      <div class="flex-1 overflow-y-auto bg-bg-sunken rounded-xl border border-border p-4 space-y-4">
        {messages.length === 0 && !streaming && (
          <EmptyState
            icon="💬"
            title="Start a conversation"
            description="Send a message to test your agent's behavior."
          />
        )}
        {messages.map((m, i) => (
          <div key={i} class={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div class={`max-w-[75%] rounded-xl px-4 py-3 text-body-sm
              ${m.role === 'user'
                ? 'bg-primary text-inverse rounded-br-sm'
                : 'bg-surface border border-border text-primary rounded-bl-sm'}`}>
              <pre class="whitespace-pre-wrap font-sans break-words">{m.text}</pre>
            </div>
          </div>
        ))}
        {streaming && streamText && (
          <div class="flex justify-start">
            <div class="max-w-[75%] rounded-xl rounded-bl-sm px-4 py-3 bg-surface border border-border text-body-sm">
              <pre class="whitespace-pre-wrap font-sans break-words text-primary">{streamText}</pre>
              <span class="inline-block w-2 h-4 bg-primary/50 animate-pulse ml-0.5" />
            </div>
          </div>
        )}
        {streaming && !streamText && (
          <div class="flex justify-start">
            <div class="rounded-xl rounded-bl-sm px-4 py-3 bg-surface border border-border">
              <div class="flex gap-1">
                <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay: 0ms" />
                <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay: 150ms" />
                <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay: 300ms" />
              </div>
            </div>
          </div>
        )}
        <div ref={messagesEndRef} />
      </div>

      <form
        onSubmit={(e) => { e.preventDefault(); send(); }}
        class="mt-4 flex gap-3"
      >
        <input
          value={input}
          onInput={(e) => setInput((e.target as HTMLInputElement).value)}
          placeholder={`Message ${agents.find((a) => a.id === agentId)?.displayName ?? 'agent'}...`}
          disabled={streaming}
          class="flex-1 bg-surface border border-border rounded-xl px-4 py-3 text-body-sm
            focus:ring-2 focus:ring-primary/50 focus:border-primary outline-none
            placeholder:text-muted disabled:opacity-50 transition-colors"
          autoFocus
        />
        <Button type="submit" loading={streaming} disabled={!input.trim()}>
          Send
        </Button>
      </form>
    </div>
  );
}

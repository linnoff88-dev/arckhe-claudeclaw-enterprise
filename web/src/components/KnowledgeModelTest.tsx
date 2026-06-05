import { useState, useEffect, useRef } from 'preact/hooks';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { getToken, getDashboardUser } from '../lib/api';
import { Button } from './Button';
import { Select } from './Select';

// Mirrors PlaygroundModel from src/lib/bedrock/playground-catalog.ts.
interface Model { id: string; provider: string; name: string }
// One retrieved passage, mirrors the /vectors/answer hits shape.
interface Hit { score: number; text: string; docTitle: string | null; source: string | null; chunkIndex: number }

interface CompareResult {
  status: 'loading' | 'done' | 'error';
  answer?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number | null;
  latencyMs?: number;
  error?: string;
}
interface ChatMsg {
  role: 'user' | 'assistant';
  text: string;
  hits?: Hit[];
  costUsd?: number | null;
  latencyMs?: number;
  error?: boolean;
}

function renderMarkdown(text: string): string {
  return DOMPurify.sanitize(marked.parse(text, { async: false, gfm: true, breaks: true }));
}
function fmtCost(c: number | null | undefined): string {
  if (c === null || c === undefined) return '—';
  if (c === 0) return '$0';
  return c < 0.01 ? `$${c.toFixed(5)}` : `$${c.toFixed(4)}`;
}
function authHeaders(): Record<string, string> {
  const h: Record<string, string> = { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' };
  const who = getDashboardUser();
  if (who) h['X-Dashboard-User'] = who;
  return h;
}
const DEFAULT_PICKS = ['openai.gpt-oss-120b-1:0'];

// Collapsible list of the passages an answer was grounded on.
function ContextDisclosure({ hits, label }: { hits: Hit[]; label?: string }) {
  const [open, setOpen] = useState(false);
  if (!hits || hits.length === 0) {
    return <p class="text-caption text-muted italic">No passages retrieved — the answer was ungrounded.</p>;
  }
  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        class="text-caption text-muted hover:text-primary transition-colors flex items-center gap-1"
      >
        <span class={`inline-block transition-transform ${open ? 'rotate-90' : ''}`}>▸</span>
        {label ?? `Retrieved context (${hits.length} passage${hits.length === 1 ? '' : 's'})`}
      </button>
      {open && (
        <div class="mt-2 space-y-2">
          {hits.map((h, i) => (
            <div key={i} class="bg-bg-sunken border border-border rounded-lg p-2.5">
              <div class="flex items-center justify-between mb-1">
                <span class="text-caption text-secondary font-medium truncate">
                  [{i + 1}] {h.docTitle ?? h.source ?? 'passage'} · chunk {h.chunkIndex}
                </span>
                <span class="text-caption text-muted font-mono shrink-0 ml-2">{(h.score * 100).toFixed(0)}%</span>
              </div>
              <p class="text-caption text-muted line-clamp-3 whitespace-pre-wrap">{h.text}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function KnowledgeModelTest({ scope }: { scope: string }) {
  const [models, setModels] = useState<Model[]>([]);
  const [mode, setMode] = useState<'compare' | 'chat'>('compare');

  // Compare state
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<Record<string, CompareResult>>({});
  const [sharedHits, setSharedHits] = useState<Hit[] | null>(null);

  // Chat state
  const [chatModel, setChatModel] = useState('');
  const [messages, setMessages] = useState<ChatMsg[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const threadEnd = useRef<HTMLDivElement>(null);

  useEffect(() => {
    fetch('/api/playground/models', { headers: authHeaders() })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error('failed'))))
      .then((d: { models: Model[] }) => {
        const list = d.models ?? [];
        setModels(list);
        const pick = new Set<string>();
        const firstClaude = list.find((m) => m.provider === 'Anthropic');
        if (firstClaude) pick.add(firstClaude.id);
        for (const id of DEFAULT_PICKS) if (list.some((m) => m.id === id)) pick.add(id);
        if (pick.size === 0 && list[0]) pick.add(list[0].id);
        setSelected(pick);
        setChatModel(firstClaude?.id ?? list[0]?.id ?? '');
      })
      .catch(() => {});
  }, []);

  // Switching scope invalidates any answers/thread grounded on the old corpus.
  useEffect(() => {
    setResults({});
    setSharedHits(null);
    setMessages([]);
  }, [scope]);

  useEffect(() => { threadEnd.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }

  const providers: string[] = [];
  for (const m of models) if (!providers.includes(m.provider)) providers.push(m.provider);
  const selectedModels = models.filter((m) => selected.has(m.id));

  async function runCompareOne(modelId: string) {
    setResults((prev) => ({ ...prev, [modelId]: { status: 'loading' } }));
    try {
      const res = await fetch('/api/vectors/answer', {
        method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ query: query.trim(), scope, modelId }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data) {
        setResults((prev) => ({ ...prev, [modelId]: { status: 'error', error: String(data?.reason || data?.error || `HTTP ${res.status}`) } }));
        return;
      }
      if (data.ok === false) {
        setResults((prev) => ({ ...prev, [modelId]: { status: 'error', error: `${data.error}: ${data.detail ?? ''}`.trim() } }));
        return;
      }
      if (Array.isArray(data.hits)) setSharedHits(data.hits);
      setResults((prev) => ({
        ...prev,
        [modelId]: { status: 'done', answer: data.answer ?? '', inputTokens: data.inputTokens, outputTokens: data.outputTokens, costUsd: data.costUsd, latencyMs: data.latencyMs },
      }));
    } catch {
      setResults((prev) => ({ ...prev, [modelId]: { status: 'error', error: 'Request failed' } }));
    }
  }

  async function runCompare() {
    const text = query.trim();
    if (!text || running || selected.size === 0) return;
    setRunning(true);
    setSharedHits(null);
    await Promise.all([...selected].map((id) => runCompareOne(id)));
    setRunning(false);
  }

  async function sendChat() {
    const text = chatInput.trim();
    if (!text || chatBusy || !chatModel) return;
    setChatInput('');
    const history = messages.map((m) => ({ role: m.role, text: m.text }));
    setMessages((prev) => [...prev, { role: 'user', text }]);
    setChatBusy(true);
    try {
      const res = await fetch('/api/vectors/answer', {
        method: 'POST', headers: authHeaders(),
        body: JSON.stringify({ query: text, scope, modelId: chatModel, history }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || data.ok === false) {
        const reason = data?.detail || data?.reason || data?.error || `HTTP ${res?.status}`;
        setMessages((prev) => [...prev, { role: 'assistant', text: `Error: ${reason}`, error: true }]);
      } else {
        setMessages((prev) => [...prev, { role: 'assistant', text: data.answer ?? '', hits: data.hits ?? [], costUsd: data.costUsd, latencyMs: data.latencyMs }]);
      }
    } catch {
      setMessages((prev) => [...prev, { role: 'assistant', text: 'Error: request failed', error: true }]);
    }
    setChatBusy(false);
  }

  const modelOptions = models.map((m) => ({ value: m.id, label: `${m.name} · ${m.provider}` }));

  return (
    <div class="bg-surface border border-border rounded-xl p-5">
      <div class="flex items-center justify-between mb-1 flex-wrap gap-2">
        <h2 class="text-heading-sm font-semibold text-primary">Test with a model</h2>
        <div class="flex rounded-lg border border-border overflow-hidden text-caption">
          <button
            type="button"
            onClick={() => setMode('compare')}
            class={`px-3 py-1.5 transition-colors ${mode === 'compare' ? 'bg-primary/15 text-primary font-medium' : 'text-secondary hover:bg-surface-hover'}`}
          >Compare</button>
          <button
            type="button"
            onClick={() => setMode('chat')}
            class={`px-3 py-1.5 transition-colors border-l border-border ${mode === 'chat' ? 'bg-primary/15 text-primary font-medium' : 'text-secondary hover:bg-surface-hover'}`}
          >Chat</button>
        </div>
      </div>
      <p class="text-caption text-muted mb-3">
        See how models answer using the knowledge in <span class="font-medium">{scope === 'default' ? 'Default scope' : scope}</span>. Retrieves the same passages your agents would, then grounds the model on them.
      </p>

      {mode === 'compare' ? (
        <div class="space-y-3">
          <textarea
            value={query}
            onInput={(e) => setQuery((e.target as HTMLTextAreaElement).value)}
            placeholder="Ask a question about your knowledge base… e.g. 'When does the hackathon build start?'"
            rows={2}
            class="w-full bg-bg-sunken border border-border rounded-xl px-4 py-3 text-body-sm focus:ring-2 focus:ring-primary/50 focus:border-primary outline-none placeholder:text-muted resize-y"
          />
          <div class="flex flex-wrap items-center gap-2">
            <span class="text-caption text-muted w-full">Models · {selected.size} selected</span>
            {providers.map((p) => (
              <div key={p} class="flex flex-wrap items-center gap-1.5">
                {models.filter((m) => m.provider === p).map((m) => {
                  const on = selected.has(m.id);
                  return (
                    <button
                      key={m.id} type="button" onClick={() => toggle(m.id)}
                      class={`text-caption rounded-full px-2.5 py-1 border transition-colors ${on ? 'bg-primary/15 border-primary/40 text-primary font-medium' : 'bg-surface border-border text-secondary hover:border-border-strong hover:text-primary'}`}
                    >{m.name}</button>
                  );
                })}
              </div>
            ))}
          </div>
          <Button onClick={runCompare} loading={running} disabled={!query.trim() || selected.size === 0}>
            {running ? 'Asking…' : `Ask ${selected.size} model${selected.size === 1 ? '' : 's'}`}
          </Button>

          {Object.keys(results).length > 0 && (
            <div class="grid grid-cols-1 lg:grid-cols-2 gap-3 pt-1">
              {selectedModels.map((m) => {
                const r = results[m.id];
                if (!r) return null;
                return (
                  <div key={m.id} class="bg-bg-sunken border border-border rounded-xl flex flex-col overflow-hidden">
                    <div class="flex items-center justify-between px-3 py-2 border-b border-border">
                      <span class="text-body-sm font-medium text-primary truncate">{m.name}</span>
                      <span class="text-overline text-muted uppercase tracking-wider shrink-0 ml-2">{m.provider}</span>
                    </div>
                    <div class="p-3 flex-1 min-h-[80px]">
                      {r.status === 'loading' && (
                        <div class="flex gap-1">
                          <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:0ms" />
                          <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:150ms" />
                          <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:300ms" />
                        </div>
                      )}
                      {r.status === 'error' && <p class="text-body-sm text-danger break-words">{r.error}</p>}
                      {r.status === 'done' && (
                        r.answer?.trim()
                          ? <div class="chat-md break-words text-primary text-body-sm" dangerouslySetInnerHTML={{ __html: renderMarkdown(r.answer) }} />
                          : <p class="text-body-sm text-muted italic">No answer returned.</p>
                      )}
                    </div>
                    {r.status === 'done' && (
                      <div class="px-3 py-1.5 border-t border-border flex items-center justify-between text-caption text-muted">
                        <span>{r.inputTokens} in · {r.outputTokens} out</span>
                        <span class="flex items-center gap-3">
                          <span>{r.latencyMs != null ? `${(r.latencyMs / 1000).toFixed(1)}s` : ''}</span>
                          <span class="font-mono text-secondary">{fmtCost(r.costUsd)}</span>
                        </span>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          {sharedHits !== null && (
            <div class="pt-1"><ContextDisclosure hits={sharedHits} /></div>
          )}
        </div>
      ) : (
        <div class="space-y-3">
          <div class="flex items-center gap-2">
            <span class="text-caption text-muted">Model</span>
            <Select value={chatModel} onChange={setChatModel} options={modelOptions} />
            {messages.length > 0 && (
              <button type="button" onClick={() => setMessages([])} class="ml-auto text-caption text-muted hover:text-primary transition-colors">Clear thread</button>
            )}
          </div>
          <div class="bg-bg-sunken border border-border rounded-xl p-3 min-h-[160px] max-h-[440px] overflow-y-auto space-y-3">
            {messages.length === 0 && (
              <p class="text-body-sm text-muted text-center py-8">Ask a question and the model answers using {scope === 'default' ? 'Default scope' : scope}.</p>
            )}
            {messages.map((m, i) => (
              <div key={i} class={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                <div class={`max-w-[85%] rounded-xl px-3.5 py-2.5 text-body-sm ${m.role === 'user' ? 'bg-primary text-inverse rounded-br-sm' : `bg-surface border border-border rounded-bl-sm ${m.error ? 'text-danger' : 'text-primary'}`}`}>
                  {m.role === 'assistant' && !m.error
                    ? <div class="chat-md break-words" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
                    : <pre class="whitespace-pre-wrap font-sans break-words">{m.text}</pre>}
                  {m.role === 'assistant' && !m.error && (
                    <div class="mt-2 pt-2 border-t border-border flex items-center justify-between gap-3">
                      <div class="min-w-0"><ContextDisclosure hits={m.hits ?? []} label={`Grounded on ${m.hits?.length ?? 0} passage${(m.hits?.length ?? 0) === 1 ? '' : 's'}`} /></div>
                      <span class="text-caption text-muted font-mono shrink-0">{fmtCost(m.costUsd)}</span>
                    </div>
                  )}
                </div>
              </div>
            ))}
            {chatBusy && (
              <div class="flex justify-start">
                <div class="rounded-xl rounded-bl-sm px-3.5 py-2.5 bg-surface border border-border">
                  <div class="flex gap-1">
                    <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:0ms" />
                    <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:150ms" />
                    <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:300ms" />
                  </div>
                </div>
              </div>
            )}
            <div ref={threadEnd} />
          </div>
          <form onSubmit={(e) => { e.preventDefault(); sendChat(); }} class="flex gap-2">
            <input
              value={chatInput}
              onInput={(e) => setChatInput((e.target as HTMLInputElement).value)}
              placeholder="Ask the knowledge base…"
              disabled={chatBusy || !chatModel}
              class="flex-1 bg-bg-sunken border border-border rounded-xl px-4 py-2.5 text-body-sm focus:ring-2 focus:ring-primary/50 focus:border-primary outline-none placeholder:text-muted disabled:opacity-50"
            />
            <Button type="submit" loading={chatBusy} disabled={!chatInput.trim()}>Send</Button>
          </form>
        </div>
      )}
    </div>
  );
}

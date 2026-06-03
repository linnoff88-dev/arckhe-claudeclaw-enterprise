import { useState, useEffect, useRef } from 'preact/hooks';
import { useRoute, Link } from 'wouter-preact';
import { marked } from 'marked';
import DOMPurify from 'dompurify';
import { api, getToken } from '../lib/api';
import { Button } from '../components/Button';
import { Toggle } from '../components/Toggle';
import { Select } from '../components/Select';
import { Badge } from '../components/Badge';
import { StatusDot } from '../components/StatusDot';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { EmptyChat, EmptySessions, EmptyUsage } from '../components/Icons';
import { ConfirmDialog } from '../components/Modal';
// Type-to-confirm dialog (distinct from Modal's ConfirmDialog above); used to
// gate discarding an in-progress test conversation when starting a new chat.
import { ConfirmDialog as TypedConfirmDialog } from '../components/ConfirmDialog';
import { InfoTooltip } from '../components/InfoTooltip';
import { toast } from '../components/Toast';
import { formatModelName } from '../lib/format';

// One chatId per test conversation. A pinned id let prior context accumulate
// and trip Bedrock guardrails on later turns; a fresh id per chat keeps the
// server-side history scoped to what's actually on screen. (Mirrors Chat.tsx.)
function freshChatId(): string {
  return `dashboard:${Date.now()}`;
}

interface AgentInfo {
  agentId: string;
  displayName: string;
  description: string;
  model: string;
  status: string;
  // Named vector corpus this agent searches by default (plus the always-shared
  // "shared" scope). Returned by /agents/:id/detail via redactAgent; unset on
  // built-in agents, where it falls back to "default".
  knowledgeScope?: string;
  telegramConnected: boolean;
  telegramBotUsername?: string;
  slackConnected: boolean;
  slackAppId?: string;
  slackBotUsername?: string;
  createdAt: string;
}

type TabKey = 'overview' | 'prompt' | 'chat' | 'sessions' | 'usage' | 'memories' | 'connections' | 'settings';

// Render assistant markdown to sanitized HTML (see Chat.tsx for the rationale).
// Synchronous parse keeps the return type a plain string; DOMPurify guards the
// dangerouslySetInnerHTML sink.
function renderMarkdown(text: string): string {
  const html = marked.parse(text, { async: false, gfm: true, breaks: true });
  return DOMPurify.sanitize(html);
}

export function AgentDetail() {
  const [, params] = useRoute('/agents/:id');
  const agentId = params?.id ?? '';
  const [agent, setAgent] = useState<AgentInfo | null>(null);
  const [tab, setTab] = useState<TabKey>('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  async function refresh() {
    try {
      const data = await api.get<{ agent: AgentInfo }>(`/agents/${agentId}/detail`);
      setAgent(data.agent);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agent');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => { refresh(); }, [agentId]);

  if (loading) {
    return (
      <div>
        <Skeleton height="20px" width="100px" class="mb-4" />
        <Skeleton height="32px" width="200px" class="mb-6" />
        <div class="flex gap-2 mb-6">
          {Array.from({ length: 8 }).map((_, i) => <Skeleton key={i} height="36px" width="80px" />)}
        </div>
        <Skeleton height="200px" />
      </div>
    );
  }

  if (error) {
    return (
      <div>
        <Link href="/agents" class="text-caption text-primary hover:underline mb-4 inline-block">&larr; Back to agents</Link>
        <div class="bg-danger/10 text-danger px-4 py-3 rounded-lg text-body-sm border border-danger/20">{error}</div>
      </div>
    );
  }

  if (!agent) return null;

  const tabs: { key: TabKey; label: string; badge?: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'prompt', label: 'System Prompt' },
    { key: 'chat', label: 'Chat' },
    { key: 'sessions', label: 'Sessions' },
    { key: 'usage', label: 'Usage' },
    { key: 'memories', label: 'Memories' },
    { key: 'connections', label: 'Connections', badge: (agent.telegramConnected || agent.slackConnected) ? '✓' : '' },
    { key: 'settings', label: 'Settings' },
  ];

  return (
    <div>
      <Link href="/agents" class="text-caption text-primary hover:underline mb-4 inline-block">&larr; Back to agents</Link>
      <div class="flex items-center gap-3 mb-6">
        <h1 class="text-display-sm font-bold text-primary">{agent.displayName}</h1>
        <StatusDot status={agent.status === 'active' ? 'active' : 'inactive'} label={agent.status} />
      </div>

      <div class="flex gap-1 mb-6 border-b border-border overflow-x-auto" role="tablist">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            class={`px-4 py-2.5 text-body-sm font-medium border-b-2 transition-colors whitespace-nowrap
              ${tab === t.key ? 'border-primary text-primary' : 'border-transparent text-secondary hover:text-primary'}`}
            role="tab"
            aria-selected={tab === t.key}
          >
            {t.label} {t.badge && <span class="ml-1 text-success">{t.badge}</span>}
          </button>
        ))}
      </div>

      <div class="page-enter" role="tabpanel">
        {tab === 'overview' && <OverviewTab agent={agent} onRefresh={refresh} />}
        {tab === 'prompt' && <SystemPromptTab agentId={agentId} />}
        {tab === 'chat' && <ChatTab agentId={agentId} />}
        {tab === 'sessions' && <SessionsTab agentId={agentId} />}
        {tab === 'usage' && <UsageTab agentId={agentId} />}
        {tab === 'memories' && <MemoriesTab agentId={agentId} />}
        {tab === 'connections' && <ConnectionsTab agent={agent} onRefresh={refresh} />}
        {tab === 'settings' && <SettingsTab agent={agent} onRefresh={refresh} />}
      </div>
    </div>
  );
}

function OverviewTab({ agent, onRefresh }: { agent: AgentInfo; onRefresh: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(agent.displayName);
  const [desc, setDesc] = useState(agent.description);
  const [model, setModel] = useState(agent.model);

  async function save() {
    try {
      await api.patch(`/agents/${agent.agentId}`, { displayName: name, description: desc, model });
      toast('Agent updated', 'success');
      setEditing(false);
      onRefresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  }

  return (
    <div class="bg-surface border border-border rounded-xl p-6 max-w-xl">
      <div class="space-y-4">
        {[
          { label: 'Display Name', value: agent.displayName, editable: true, editValue: name, onEdit: setName, type: 'input' },
          { label: 'Description', value: agent.description || 'No description', editable: true, editValue: desc, onEdit: setDesc, type: 'textarea' },
          { label: 'Model', value: formatModelName(agent.model), editable: true, editValue: model || 'us.anthropic.claude-sonnet-4-6', onEdit: setModel, type: 'select' },
          { label: 'Created', value: agent.createdAt ? new Date(agent.createdAt).toLocaleString() : 'Built-in', editable: false },
        ].map((field) => (
          <div key={field.label}>
            <label class="block text-caption text-muted font-medium mb-1">{field.label}</label>
            {editing && field.editable ? (
              field.type === 'textarea' ? (
                <textarea value={field.editValue} onInput={(e) => field.onEdit!((e.target as HTMLTextAreaElement).value)} rows={2} class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm resize-none outline-none focus:ring-2 focus:ring-primary/50" />
              ) : field.type === 'select' ? (
                <Select
                  value={field.editValue ?? ''}
                  onChange={(v) => field.onEdit!(v)}
                  options={[
                    { value: 'us.anthropic.claude-sonnet-4-6', label: 'Claude Sonnet 4.6' },
                    { value: 'us.anthropic.claude-opus-4-7', label: 'Claude Opus 4.7' },
                    { value: 'us.anthropic.claude-haiku-4-5', label: 'Claude Haiku 4.5' },
                  ]}
                  size="md"
                  class="w-full"
                />
              ) : (
                <input value={field.editValue} onInput={(e) => field.onEdit!((e.target as HTMLInputElement).value)} class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm outline-none focus:ring-2 focus:ring-primary/50" />
              )
            ) : (
              <p class={`text-body-sm ${field.label === 'Model' ? 'font-mono' : ''} text-primary`}>{field.value}</p>
            )}
          </div>
        ))}
        <div class="pt-3 border-t border-border">
          {editing ? (
            <div class="flex gap-2">
              <Button onClick={save}>Save</Button>
              <Button variant="secondary" onClick={() => setEditing(false)}>Cancel</Button>
            </div>
          ) : (
            <Button variant="ghost" onClick={() => setEditing(true)}>Edit</Button>
          )}
        </div>
      </div>
    </div>
  );
}

function SystemPromptTab({ agentId }: { agentId: string }) {
  const [body, setBody] = useState('');
  const [original, setOriginal] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [revisions, setRevisions] = useState<{ revId: string; editedBy: string; createdAt: string; note?: string }[]>([]);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    Promise.all([
      api.get<{ body: string }>(`/agents/${agentId}/file?file=CLAUDE.md`, ac.signal),
      api.get<{ revisions: typeof revisions }>(`/agents/${agentId}/history?limit=10`, ac.signal),
    ]).then(([f, h]) => {
      setBody(f.body);
      setOriginal(f.body);
      setRevisions(h.revisions);
    }).catch(() => {}).finally(() => setLoading(false));
    return () => ac.abort();
  }, [agentId]);

  const dirty = body !== original;

  async function save() {
    setSaving(true);
    try {
      await api.put(`/agents/${agentId}/file`, { filename: 'CLAUDE.md', body });
      setOriginal(body);
      toast('Saved to S3', 'success');
      const h = await api.get<{ revisions: typeof revisions }>(`/agents/${agentId}/history?limit=10`);
      setRevisions(h.revisions);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    }
    setSaving(false);
  }

  if (loading) return <Skeleton height="400px" />;

  return (
    <div class="max-w-4xl">
      <div class="flex items-center justify-between mb-3">
        <div>
          <h3 class="text-heading-sm font-semibold text-primary">System Prompt</h3>
          <p class="text-caption text-muted mt-0.5">
            CLAUDE.md &middot; {body.length.toLocaleString()} chars
            {dirty && <span class="text-warning ml-1">(unsaved)</span>}
          </p>
        </div>
        <div class="flex items-center gap-2">
          <Button variant="ghost" size="sm" onClick={() => setShowHistory(!showHistory)}>
            History ({revisions.length})
          </Button>
          <Button size="sm" onClick={save} loading={saving} disabled={!dirty}>
            Save & Deploy
          </Button>
        </div>
      </div>

      <div class="relative">
        <textarea
          value={body}
          onInput={(e) => setBody((e.target as HTMLTextAreaElement).value)}
          class="w-full min-h-[500px] px-4 py-3 bg-bg-elevated border border-border rounded-xl text-body-sm font-mono leading-relaxed focus:ring-2 focus:ring-primary/50 outline-none resize-y"
          spellcheck={false}
        />
        {dirty && (
          <button
            onClick={() => setBody(original)}
            class="absolute bottom-3 right-3 text-caption text-muted hover:text-secondary px-3 py-1 bg-surface border border-border rounded-lg shadow-sm"
          >
            Discard
          </button>
        )}
      </div>

      {showHistory && revisions.length > 0 && (
        <div class="mt-4 bg-bg-sunken border border-border rounded-xl p-4">
          <h4 class="text-body-sm font-medium text-primary mb-3">Edit History</h4>
          <div class="space-y-2">
            {revisions.map((r) => (
              <div key={r.revId} class="flex items-center justify-between text-caption text-muted py-1.5 border-b border-border last:border-0">
                <div>
                  <span class="font-mono text-muted">{r.revId.slice(0, 8)}</span>
                  <span class="mx-2">&middot;</span>
                  <span>{r.editedBy.replace('dashboard:', '')}</span>
                  {r.note && <span class="text-secondary ml-2">"{r.note}"</span>}
                </div>
                <span class="text-muted">{new Date(r.createdAt).toLocaleString()}</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ChatTab({ agentId }: { agentId: string }) {
  const [messages, setMessages] = useState<{ role: string; text: string }[]>([]);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [streamText, setStreamText] = useState('');
  const [chatId, setChatId] = useState(freshChatId);
  const [newChatOpen, setNewChatOpen] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, streamText]);

  // If the viewed agent changes, never reuse the previous agent's chatId:
  // mint a fresh one and clear the test conversation.
  useEffect(() => {
    setChatId(freshChatId());
    setMessages([]);
    setStreamText('');
  }, [agentId]);

  // Start a brand-new test conversation: fresh chatId + cleared UI.
  function startNewChat() {
    setChatId(freshChatId());
    setMessages([]);
    setStreamText('');
  }

  async function send() {
    const text = input.trim();
    if (!text || streaming) return;
    setInput('');
    setMessages((p) => [...p, { role: 'user', text }]);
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
      let isReply = false;
      let curEvent = 'chunk';
      let curData = '';
      let buffer = '';
      // Flush a complete SSE event. 'reply' = slash-command plain text;
      // 'final' = assistant JSON; 'chunk' = cumulative live text. done/error ignored.
      const flushEvent = () => {
        if (curData === '') return;
        if (curEvent === 'reply') { fullText = curData; isReply = true; setStreamText(curData); }
        else if (curEvent === 'final') { fullText = curData; }
        else if (curEvent === 'chunk') { fullText = curData; setStreamText(curData); }
        curData = '';
      };
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line === '') { flushEvent(); curEvent = 'chunk'; }
          else if (line.startsWith('event: ')) { curEvent = line.slice(7).trim(); }
          else if (line.startsWith('data: ')) { curData = curData === '' ? line.slice(6) : `${curData}\n${line.slice(6)}`; }
        }
      }
      flushEvent();
      if (fullText && !isReply) { try { const p = JSON.parse(fullText); fullText = p.text ?? fullText; } catch { /* raw text */ } }
      setMessages((p) => [...p, { role: 'assistant', text: fullText }]);
    } catch {
      setMessages((p) => [...p, { role: 'assistant', text: 'Error: Failed to get response.' }]);
    }
    setStreamText('');
    setStreaming(false);
  }

  return (
    <div class="flex flex-col h-[60vh]">
      <div class="flex items-center justify-between mb-3">
        <span class="inline-flex items-center gap-1 text-caption text-muted font-mono">
          {chatId}
          <InfoTooltip term="dashboard:" />
        </span>
        <Button
          variant="secondary"
          size="sm"
          disabled={streaming}
          onClick={() => { if (messages.length > 0) setNewChatOpen(true); else startNewChat(); }}
        >
          New chat
        </Button>
      </div>
      <div class="flex-1 overflow-y-auto bg-bg-sunken border border-border rounded-xl p-4 space-y-3">
        {messages.length === 0 && !streaming && (
          <EmptyState icon={<EmptyChat />} title="Test this agent" description={`Send a message to ${agentId}`} />
        )}
        {messages.map((m, i) => (
          <div key={i} class={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div class={`max-w-[75%] rounded-xl px-4 py-3 text-body-sm ${m.role === 'user' ? 'bg-primary text-inverse rounded-br-sm' : 'bg-surface border border-border rounded-bl-sm text-primary'}`}>
              {m.role === 'assistant'
                ? <div class="chat-md break-words" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />
                : <pre class="whitespace-pre-wrap font-sans break-words">{m.text}</pre>}
            </div>
          </div>
        ))}
        {streaming && streamText && (
          <div class="flex justify-start">
            <div class="max-w-[75%] rounded-xl rounded-bl-sm px-4 py-3 bg-surface border border-border text-body-sm text-primary">
              <div class="chat-md break-words" dangerouslySetInnerHTML={{ __html: renderMarkdown(streamText) }} />
              <span class="inline-block w-2 h-4 bg-primary/50 animate-pulse ml-0.5" />
            </div>
          </div>
        )}
        {streaming && !streamText && (
          <div class="flex justify-start">
            <div class="rounded-xl px-4 py-3 bg-surface border border-border">
              <div class="flex gap-1">
                <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:0ms" />
                <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:150ms" />
                <span class="w-2 h-2 bg-muted rounded-full animate-bounce" style="animation-delay:300ms" />
              </div>
            </div>
          </div>
        )}
        <div ref={endRef} />
      </div>
      <form onSubmit={(e) => { e.preventDefault(); send(); }} class="mt-3 flex gap-3">
        <input
          value={input}
          onInput={(e) => setInput((e.target as HTMLInputElement).value)}
          placeholder="Type a message..."
          disabled={streaming}
          class="flex-1 bg-surface border border-border rounded-lg px-4 py-2.5 text-body-sm outline-none focus:ring-2 focus:ring-primary/50 placeholder:text-muted disabled:opacity-50"
          autoFocus
        />
        <Button type="submit" loading={streaming} disabled={!input.trim()}>Send</Button>
      </form>

      <TypedConfirmDialog
        open={newChatOpen}
        title="Start a new chat"
        message="This clears the test conversation on screen and starts a fresh chat session. The current messages won't be recoverable here."
        confirmPhrase="NEW CHAT"
        confirmLabel="Start new chat"
        onConfirm={() => { startNewChat(); setNewChatOpen(false); }}
        onCancel={() => setNewChatOpen(false)}
      />
    </div>
  );
}

function SessionsTab({ agentId }: { agentId: string }) {
  const [sessions, setSessions] = useState<{ chatId: string; updatedAt: number }[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<{ sessions: { agentId: string; chatId: string; updatedAt: number }[] }>('/sessions')
      .then((d) => setSessions(d.sessions.filter((s) => s.agentId === agentId)))
      .catch(() => {}).finally(() => setLoading(false));
  }, [agentId]);

  if (loading) return <div class="space-y-2">{Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} height="40px" />)}</div>;
  if (sessions.length === 0) return <EmptyState icon={<EmptySessions />} title="No sessions" description={`No conversations recorded for ${agentId}.`} />;

  return (
    <div class="bg-surface border border-border rounded-xl overflow-hidden">
      <table class="w-full text-left">
        <thead><tr class="border-b border-border bg-surface-elevated">
          <th class="px-4 py-3 text-overline text-muted uppercase font-semibold">Chat ID</th>
          <th class="px-4 py-3 text-overline text-muted uppercase font-semibold">Last Active</th>
        </tr></thead>
        <tbody class="divide-y divide-border">
          {sessions.map((s) => (
            <tr key={s.chatId} class="hover:bg-surface-hover transition-colors">
              <td class="px-4 py-3 text-body-sm font-mono text-primary">{s.chatId}</td>
              <td class="px-4 py-3 text-body-sm text-secondary">{s.updatedAt ? new Date(s.updatedAt * 1000).toLocaleString() : '--'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function UsageTab({ agentId }: { agentId: string }) {
  const [data, setData] = useState<{ totals: { inputTokens: number; outputTokens: number; costUsd: number; calls: number } } | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<typeof data>(`/usage?agentId=${agentId}&days=7`)
      .then(setData).catch(() => {}).finally(() => setLoading(false));
  }, [agentId]);

  if (loading) return <div class="grid grid-cols-4 gap-4">{Array.from({ length: 4 }).map((_, i) => <Skeleton key={i} height="80px" />)}</div>;
  if (!data) return <EmptyState icon={<EmptyUsage />} title="No usage data" />;

  const t = data.totals;
  return (
    <div class="grid grid-cols-2 lg:grid-cols-4 gap-4">
      {[
        { label: 'Total Cost', value: `$${t.costUsd.toFixed(2)}` },
        { label: 'Input Tokens', value: t.inputTokens.toLocaleString() },
        { label: 'Output Tokens', value: t.outputTokens.toLocaleString() },
        { label: 'API Calls', value: t.calls.toLocaleString() },
      ].map((s) => (
        <div key={s.label} class="bg-surface border border-border rounded-xl p-5">
          <p class="text-caption text-muted uppercase tracking-wider mb-1">{s.label}</p>
          <p class="text-heading-lg font-bold text-primary">{s.value}</p>
        </div>
      ))}
    </div>
  );
}

function MemoriesTab({ agentId }: { agentId: string }) {
  return (
    <div>
      <p class="text-body-sm text-secondary mb-4">View memories for this agent by entering a chat ID.</p>
      <Link href={`/memories`}>
        <Button variant="secondary" size="sm">Open Memories Page</Button>
      </Link>
    </div>
  );
}

function ConnectionsTab({ agent, onRefresh }: { agent: AgentInfo; onRefresh: () => void }) {
  return (
    <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <TelegramConnection agentId={agent.agentId} connected={agent.telegramConnected} botUsername={agent.telegramBotUsername} onRefresh={onRefresh} />
      <SlackConnection agentId={agent.agentId} connected={agent.slackConnected} appId={agent.slackAppId} botUsername={agent.slackBotUsername} onRefresh={onRefresh} />
    </div>
  );
}

function TelegramConnection({ agentId, connected, botUsername, onRefresh }: { agentId: string; connected: boolean; botUsername?: string; onRefresh: () => void }) {
  const [token, setToken] = useState('');
  const [validating, setValidating] = useState(false);
  const [validated, setValidated] = useState<{ username: string } | null>(null);
  const [error, setError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  async function validate() {
    setValidating(true); setError('');
    try {
      const r = await api.post<{ ok: boolean; username?: string; error?: string }>(`/agents/${agentId}/telegram/validate-token`, { token });
      if (r.ok && r.username) setValidated({ username: r.username });
      else setError(r.error ?? 'Invalid');
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed'); }
    setValidating(false);
  }

  async function connect() {
    setConnecting(true);
    try { await api.post(`/agents/${agentId}/telegram/connect`, { token, webhookDomain: window.location.host }); onRefresh(); } catch {}
    setConnecting(false);
  }

  async function disconnect() {
    try { await api.post(`/agents/${agentId}/telegram/disconnect`); onRefresh(); setToken(''); setValidated(null); } catch {}
    setDisconnectOpen(false);
  }

  if (connected) {
    return (
      <div class="bg-surface border border-border rounded-xl p-6">
        <div class="flex items-center gap-3 mb-4">
          <div class="w-10 h-10 bg-blue-500/10 rounded-full flex items-center justify-center">
            <svg class="w-5 h-5 text-blue-500" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6 19.79 19.79 0 0 1-3.07-8.67A2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z" /></svg>
          </div>
          <div>
            <p class="text-body-sm font-semibold text-success">Telegram Connected</p>
            {botUsername && <p class="text-caption text-muted">@{botUsername}</p>}
          </div>
        </div>
        <Button variant="danger" size="sm" onClick={() => setDisconnectOpen(true)}>Disconnect</Button>
        <ConfirmDialog open={disconnectOpen} onClose={() => setDisconnectOpen(false)} onConfirm={disconnect}
          title="Disconnect Telegram" message="Disconnect the Telegram bot? Messages will no longer be processed." confirmLabel="Disconnect" danger />
      </div>
    );
  }

  return (
    <div class="bg-surface border border-border rounded-xl p-6 space-y-4">
      <h3 class="text-heading-sm font-semibold">Connect Telegram Bot</h3>
      <input value={token} onInput={(e) => { setToken((e.target as HTMLInputElement).value); setValidated(null); setError(''); }}
        placeholder="Bot token from @BotFather"
        class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm font-mono outline-none focus:ring-2 focus:ring-primary/50 placeholder:text-muted" />
      {error && <p class="text-caption text-danger">{error}</p>}
      {validated ? (
        <div class="space-y-3">
          <Badge variant="success">Found: @{validated.username}</Badge>
          <Button class="w-full" onClick={connect} loading={connecting}>Connect Bot</Button>
        </div>
      ) : (
        <Button variant="secondary" class="w-full" onClick={validate} loading={validating} disabled={!token}>Validate Token</Button>
      )}
    </div>
  );
}

function SlackConnection({ agentId, connected, appId, botUsername, onRefresh }: { agentId: string; connected: boolean; appId?: string; botUsername?: string; onRefresh: () => void }) {
  const [botToken, setBotToken] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [validating, setValidating] = useState(false);
  const [validated, setValidated] = useState<{ appId: string } | null>(null);
  const [error, setError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [disconnectOpen, setDisconnectOpen] = useState(false);

  async function validate() {
    setValidating(true); setError('');
    try {
      const r = await api.post<{ ok: boolean; appId?: string; error?: string }>(`/agents/${agentId}/slack/validate-token`, { botToken });
      if (r.ok && r.appId) setValidated({ appId: r.appId });
      else setError(r.error ?? 'Invalid');
    } catch (err) { setError(err instanceof Error ? err.message : 'Failed'); }
    setValidating(false);
  }

  async function connect() {
    setConnecting(true);
    try { await api.post(`/agents/${agentId}/slack/connect`, { botToken, signingSecret }); onRefresh(); } catch {}
    setConnecting(false);
  }

  async function disconnect() {
    try { await api.post(`/agents/${agentId}/slack/disconnect`); onRefresh(); setBotToken(''); setSigningSecret(''); setValidated(null); } catch {}
    setDisconnectOpen(false);
  }

  if (connected) {
    return (
      <div class="bg-surface border border-border rounded-xl p-6">
        <div class="flex items-center gap-3 mb-4">
          <div class="w-10 h-10 bg-purple-500/10 rounded-full flex items-center justify-center">
            <svg class="w-5 h-5 text-purple-500" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" /></svg>
          </div>
          <div>
            <p class="text-body-sm font-semibold text-success">Slack Connected</p>
            {botUsername && <p class="text-caption text-muted">{botUsername}</p>}
            {appId && <p class="text-overline text-muted">App: {appId}</p>}
          </div>
        </div>
        <Button variant="danger" size="sm" onClick={() => setDisconnectOpen(true)}>Disconnect</Button>
        <ConfirmDialog open={disconnectOpen} onClose={() => setDisconnectOpen(false)} onConfirm={disconnect}
          title="Disconnect Slack" message="Disconnect the Slack app? Messages will no longer be processed." confirmLabel="Disconnect" danger />
      </div>
    );
  }

  return (
    <div class="bg-surface border border-border rounded-xl p-6 space-y-4">
      <h3 class="text-heading-sm font-semibold">Connect Slack App</h3>
      <input value={botToken} onInput={(e) => { setBotToken((e.target as HTMLInputElement).value); setValidated(null); setError(''); }}
        placeholder="xoxb-..." class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm font-mono outline-none focus:ring-2 focus:ring-primary/50 placeholder:text-muted" />
      <input value={signingSecret} onInput={(e) => setSigningSecret((e.target as HTMLInputElement).value)}
        placeholder="Signing secret" type="password" class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm font-mono outline-none focus:ring-2 focus:ring-primary/50 placeholder:text-muted" />
      {error && <p class="text-caption text-danger">{error}</p>}
      {validated ? (
        <div class="space-y-3">
          <Badge variant="success">Found: {validated.appId}</Badge>
          <Button class="w-full" onClick={connect} loading={connecting} disabled={!signingSecret}>Connect App</Button>
        </div>
      ) : (
        <Button variant="secondary" class="w-full" onClick={validate} loading={validating} disabled={!botToken}>Validate Token</Button>
      )}
    </div>
  );
}

function SettingsTab({ agent, onRefresh }: { agent: AgentInfo; onRefresh: () => void }) {
  const [deactivateOpen, setDeactivateOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  // Knowledge scope: the named vector corpus this agent searches by default
  // (alongside the always-shared "shared" scope). Empty input means "default".
  const [editingScope, setEditingScope] = useState(false);
  const [scope, setScope] = useState(agent.knowledgeScope ?? '');
  const [savingScope, setSavingScope] = useState(false);
  const isBuiltin = ['main', 'ops', 'research'].includes(agent.agentId);
  const effectiveScope = agent.knowledgeScope || 'default';

  async function saveScope() {
    setSavingScope(true);
    try {
      const next = scope.trim() || 'default';
      await api.patch(`/agents/${agent.agentId}`, { knowledgeScope: next });
      toast('Knowledge scope updated', 'success');
      setEditingScope(false);
      onRefresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setSavingScope(false);
  }

  async function handleDeactivate() {
    try {
      if (agent.status === 'active') await api.post(`/agents/${agent.agentId}/deactivate`);
      else await api.post(`/agents/${agent.agentId}/activate`);
      onRefresh();
    } catch {}
    setDeactivateOpen(false);
  }

  async function handleDelete() {
    try {
      await api.del(`/agents/${agent.agentId}`);
      toast('Agent deleted', 'success');
      window.location.href = '/dashboard/agents';
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setDeleteOpen(false);
  }

  return (
    <div class="max-w-xl space-y-6">
      <div class="bg-surface border border-border rounded-xl p-6">
        <h3 class="text-heading-sm font-semibold mb-2">Status</h3>
        <p class="text-body-sm text-secondary mb-4">
          {agent.status === 'active' ? 'This agent is currently processing messages.' : 'This agent is deactivated and will not process messages.'}
        </p>
        <Toggle
          checked={agent.status === 'active'}
          ariaLabel={agent.status === 'active' ? 'Agent active, switch off to deactivate' : 'Agent deactivated, switch on to activate'}
          onChange={() => setDeactivateOpen(true)}
        >
          <span class={`text-body-sm font-medium ${agent.status === 'active' ? 'text-success' : 'text-muted'}`}>
            {agent.status === 'active' ? 'Active' : 'Deactivated'}
          </span>
        </Toggle>
      </div>

      <div class="bg-surface border border-border rounded-xl p-6">
        <h3 class="text-heading-sm font-semibold mb-4">Configuration</h3>
        <div class="space-y-4">
          <div>
            <label class="block text-caption text-muted font-medium mb-1">Model</label>
            <p class="text-body-sm text-primary font-mono">{agent.model || 'Claude Sonnet 4.6 (default)'}</p>
          </div>
          <div>
            <label class="block text-caption text-muted font-medium mb-1">Connected Channels</label>
            <div class="flex gap-2">
              <span class={`text-body-sm ${agent.telegramConnected ? 'text-success' : 'text-muted'}`}>
                {agent.telegramConnected ? 'Telegram connected' : 'Telegram not connected'}
              </span>
              <span class={`text-body-sm ${agent.slackConnected ? 'text-success' : 'text-muted'}`}>
                {agent.slackConnected ? 'Slack connected' : 'Slack not connected'}
              </span>
            </div>
          </div>
          <div>
            <label class="block text-caption text-muted font-medium mb-1">Knowledge Scope</label>
            <p class="text-caption text-muted mb-2">
              The vector corpus this agent searches by default. It always also searches the shared "shared" scope. Leave blank for "default".
            </p>
            {editingScope ? (
              <div class="space-y-2">
                <input
                  value={scope}
                  onInput={(e) => setScope((e.target as HTMLInputElement).value)}
                  placeholder="default"
                  class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm font-mono outline-none focus:ring-2 focus:ring-primary/50 placeholder:text-muted"
                />
                <div class="flex gap-2">
                  <Button size="sm" onClick={saveScope} loading={savingScope}>Save</Button>
                  <Button size="sm" variant="secondary" onClick={() => { setScope(agent.knowledgeScope ?? ''); setEditingScope(false); }}>Cancel</Button>
                </div>
              </div>
            ) : (
              <div class="flex items-center gap-3">
                <p class="text-body-sm text-primary font-mono">{effectiveScope}</p>
                <button onClick={() => setEditingScope(true)} class="text-caption text-primary hover:underline">Edit</button>
              </div>
            )}
          </div>
        </div>
      </div>

      {!isBuiltin && (
        <div class="bg-danger/5 border border-danger/20 rounded-xl p-6">
          <h3 class="text-heading-sm font-semibold text-danger mb-2">Danger Zone</h3>
          <p class="text-body-sm text-secondary mb-4">Permanently delete this agent and all its configuration. This cannot be undone.</p>
          <Button variant="danger" onClick={() => setDeleteOpen(true)}>Delete Agent</Button>
        </div>
      )}

      <ConfirmDialog open={deactivateOpen} onClose={() => setDeactivateOpen(false)} onConfirm={handleDeactivate}
        title={agent.status === 'active' ? 'Deactivate Agent' : 'Activate Agent'}
        message={agent.status === 'active' ? 'Deactivating will stop all message processing for this agent.' : 'Activating will resume message processing for this agent.'}
        confirmLabel={agent.status === 'active' ? 'Deactivate' : 'Activate'} />
      <ConfirmDialog open={deleteOpen} onClose={() => setDeleteOpen(false)} onConfirm={handleDelete}
        title="Delete Agent" message={`Permanently delete "${agent.displayName}"? This removes all configuration and cannot be undone.`}
        confirmLabel="Delete" danger />
    </div>
  );
}

import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { EmptyState } from '../components/EmptyState';
import { Skeleton } from '../components/Skeleton';
import { Badge } from '../components/Badge';

interface Memory {
  agentId: string;
  chatId: string;
  content: string;
  importance?: number;
  createdAt?: string;
}

interface AgentSummary { id: string; displayName: string }

export function Memories() {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentId, setAgentId] = useState('main');
  const [chatId, setChatId] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    api.get<{ agents: AgentSummary[] }>('/agents').then((d) => setAgents(d.agents)).catch(() => {});
  }, []);

  function load() {
    if (!chatId) return;
    setLoading(true);
    api.get<{ memories: Memory[] }>(`/memories?agentId=${agentId}&chatId=${encodeURIComponent(chatId)}`)
      .then((d) => setMemories(d.memories))
      .catch(() => setMemories([]))
      .finally(() => setLoading(false));
  }

  return (
    <div>
      <div class="mb-6">
        <h1 class="text-display-sm text-primary font-bold">Memories</h1>
        <p class="text-body-sm text-secondary mt-1">Agent memory entries by conversation</p>
      </div>

      <div class="flex gap-3 mb-6">
        <select
          value={agentId}
          onChange={(e) => setAgentId((e.target as HTMLSelectElement).value)}
          class="bg-surface border border-border rounded-lg px-3 py-1.5 text-body-sm focus:ring-2 focus:ring-primary/50 outline-none"
        >
          {agents.map((a) => <option key={a.id} value={a.id}>{a.displayName}</option>)}
        </select>
        <input
          value={chatId}
          onInput={(e) => setChatId((e.target as HTMLInputElement).value)}
          placeholder="Enter chat ID..."
          class="flex-1 bg-surface border border-border rounded-lg px-3 py-1.5 text-body-sm focus:ring-2 focus:ring-primary/50 outline-none placeholder:text-muted"
        />
        <button
          onClick={load}
          disabled={!chatId || loading}
          class="px-4 py-1.5 bg-primary text-inverse rounded-lg text-body-sm font-medium hover:bg-primary-hover disabled:opacity-50 transition-colors"
        >
          {loading ? 'Loading...' : 'Search'}
        </button>
      </div>

      {loading ? (
        <div class="space-y-3">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} class="bg-surface border border-border rounded-xl p-5">
              <Skeleton height="14px" width="60%" class="mb-2" />
              <Skeleton height="40px" />
            </div>
          ))}
        </div>
      ) : memories.length > 0 ? (
        <div class="space-y-3">
          {memories.map((m, i) => (
            <div key={i} class="bg-surface border border-border rounded-xl p-5">
              <div class="flex items-center gap-2 mb-2">
                <Badge variant="info">{m.agentId}</Badge>
                {m.importance && <Badge variant="warning">importance: {m.importance}</Badge>}
                {m.createdAt && <span class="text-caption text-muted">{new Date(m.createdAt).toLocaleString()}</span>}
              </div>
              <pre class="text-body-sm text-primary whitespace-pre-wrap font-sans break-words">{m.content}</pre>
            </div>
          ))}
        </div>
      ) : chatId ? (
        <EmptyState icon="🧠" title="No memories found" description="No memories exist for this conversation." />
      ) : (
        <EmptyState icon="🧠" title="Search for memories" description="Enter a chat ID to view agent memory entries." />
      )}
    </div>
  );
}

import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { Badge } from '../components/Badge';

interface Session {
  agentId: string;
  chatId: string;
  updatedAt: number;
  modelOverride: string | null;
}

interface Turn { role: string; text: string; ts: number }

export function Sessions() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [turnsLoading, setTurnsLoading] = useState(false);
  const [filterAgent, setFilterAgent] = useState('');

  useEffect(() => {
    const ac = new AbortController();
    api.get<{ sessions: Session[] }>('/sessions', ac.signal)
      .then((d) => setSessions(d.sessions))
      .catch(() => {})
      .finally(() => setLoading(false));
    return () => ac.abort();
  }, []);

  async function toggleExpand(s: Session) {
    const key = `${s.agentId}:${s.chatId}`;
    if (expandedId === key) {
      setExpandedId(null);
      return;
    }
    setExpandedId(key);
    setTurnsLoading(true);
    try {
      const data = await api.get<{ turns?: Turn[] }>(`/export?agentId=${s.agentId}&chatId=${encodeURIComponent(s.chatId)}`);
      setTurns(data.turns ?? []);
    } catch { setTurns([]); }
    setTurnsLoading(false);
  }

  const uniqueAgents = [...new Set(sessions.map((s) => s.agentId))];
  const filtered = filterAgent ? sessions.filter((s) => s.agentId === filterAgent) : sessions;

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Sessions</h1>
          <p class="text-body-sm text-secondary mt-1">{sessions.length} conversations</p>
        </div>
        <select
          value={filterAgent}
          onChange={(e) => setFilterAgent((e.target as HTMLSelectElement).value)}
          class="bg-surface border border-border rounded-lg px-3 py-1.5 text-body-sm focus:ring-2 focus:ring-primary/50 outline-none"
        >
          <option value="">All agents</option>
          {uniqueAgents.map((a) => <option key={a} value={a}>{a}</option>)}
        </select>
      </div>

      <div class="bg-surface border border-border rounded-xl overflow-hidden">
        <table class="w-full text-left">
          <thead>
            <tr class="border-b border-border bg-surface-elevated">
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Agent</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Chat ID</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Last Active</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Model</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            {loading
              ? Array.from({ length: 5 }).map((_, i) => <SkeletonTableRow key={i} cols={4} />)
              : filtered.map((s) => {
                  const key = `${s.agentId}:${s.chatId}`;
                  const expanded = expandedId === key;
                  return (
                    <>
                      <tr
                        key={key}
                        onClick={() => toggleExpand(s)}
                        class="cursor-pointer hover:bg-surface-hover transition-colors"
                      >
                        <td class="px-4 py-3 text-body-sm font-medium text-primary">{s.agentId}</td>
                        <td class="px-4 py-3 text-body-sm font-mono text-secondary truncate max-w-[200px]">{s.chatId}</td>
                        <td class="px-4 py-3 text-body-sm text-secondary">
                          {s.updatedAt ? new Date(s.updatedAt * 1000).toLocaleString() : '--'}
                        </td>
                        <td class="px-4 py-3">
                          {s.modelOverride
                            ? <Badge variant="info">{s.modelOverride.split('.').pop()}</Badge>
                            : <span class="text-body-sm text-muted">default</span>}
                        </td>
                      </tr>
                      {expanded && (
                        <tr key={`${key}-detail`}>
                          <td colspan={4} class="px-4 py-4 bg-bg-sunken">
                            {turnsLoading ? (
                              <div class="space-y-2">
                                <Skeleton height="40px" />
                                <Skeleton height="40px" />
                              </div>
                            ) : turns.length === 0 ? (
                              <p class="text-body-sm text-muted text-center py-4">No turns recorded</p>
                            ) : (
                              <div class="space-y-3 max-h-96 overflow-y-auto">
                                {turns.map((t, i) => (
                                  <div key={i} class={`flex gap-3 ${t.role === 'user' ? '' : ''}`}>
                                    <Badge variant={t.role === 'user' ? 'info' : 'success'}>{t.role}</Badge>
                                    <pre class="text-body-sm text-primary flex-1 whitespace-pre-wrap font-sans break-words">{t.text}</pre>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </>
                  );
                })}
          </tbody>
        </table>
        {!loading && filtered.length === 0 && (
          <EmptyState icon="📝" title="No sessions" description="Conversations will appear here when agents are used." />
        )}
      </div>
    </div>
  );
}

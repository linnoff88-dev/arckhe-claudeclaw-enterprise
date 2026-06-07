import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { Select } from '../components/Select';
import { EmptyState } from '../components/EmptyState';
import { EmptySessions } from '../components/Icons';
import { Badge } from '../components/Badge';
import { Pagination } from '../components/Pagination';
import { TldrBar } from '../components/TldrBar';
import { formatSessionId, formatRelativeTime, formatDuration, formatModelName } from '../lib/format';

interface Session {
  agentId: string;
  chatId: string;
  updatedAt: number;
  modelOverride: string | null;
  messageCount: number | null;
  firstMessage: string | null;
  createdAt: number | null;
  surface: string | null;
  userId: string | null;
}

interface Turn { role: string; text: string; ts: number }

export function Sessions() {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [loading, setLoading] = useState(true);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [turns, setTurns] = useState<Turn[]>([]);
  const [turnsLoading, setTurnsLoading] = useState(false);
  const [turnsError, setTurnsError] = useState(false);
  const [filterAgent, setFilterAgent] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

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
    setTurnsError(false);
    try {
      // /sessions/transcript returns the real turn ARRAY. (The old /export route
      // returns session.turns as a COUNT, which is why this panel was always empty.)
      const data = await api.get<{ turns?: Turn[] }>(`/sessions/transcript?agentId=${encodeURIComponent(s.agentId)}&chatId=${encodeURIComponent(s.chatId)}`);
      setTurns(data.turns ?? []);
    } catch {
      setTurns([]);
      setTurnsError(true);
    }
    setTurnsLoading(false);
  }

  const uniqueAgents = [...new Set(sessions.map((s) => s.agentId))];
  const filtered = filterAgent ? sessions.filter((s) => s.agentId === filterAgent) : sessions;
  const paginated = filtered.slice(page * pageSize, (page + 1) * pageSize);

  function surfaceBadge(surface: string | null) {
    if (!surface) return null;
    const variant = surface === 'telegram' ? 'info' : surface === 'slack' ? 'warning' : 'default';
    return <Badge variant={variant}>{surface.charAt(0).toUpperCase() + surface.slice(1)}</Badge>;
  }

  return (
    <div>
      <TldrBar
        tab="Sessions"
        ready={!loading}
        data={{
          total: sessions.length,
          agents: uniqueAgents,
          recent: sessions.slice(0, 12).map((s) => ({
            agent: s.agentId,
            surface: s.surface,
            messages: s.messageCount,
            updatedAt: s.updatedAt,
          })),
        }}
      />
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Sessions</h1>
          <p class="text-body-sm text-secondary mt-1">{sessions.length} conversations</p>
        </div>
        <Select
          value={filterAgent}
          onChange={setFilterAgent}
          options={[{ value: '', label: 'All agents' }, ...uniqueAgents.map((a) => ({ value: a, label: a }))]}
        />
      </div>

      <div class="bg-surface border border-border rounded-xl overflow-hidden">
        <table class="w-full text-left">
          <thead>
            <tr class="border-b border-border bg-surface-elevated">
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Preview</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Source</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Agent</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Messages</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Duration</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Last Active</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Model</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            {loading
              ? Array.from({ length: 5 }).map((_, i) => <SkeletonTableRow key={i} cols={7} />)
              : paginated.map((s) => {
                  const key = `${s.agentId}:${s.chatId}`;
                  const expanded = expandedId === key;
                  return (
                    <>
                      <tr
                        key={key}
                        onClick={() => toggleExpand(s)}
                        class="cursor-pointer hover:bg-surface-hover transition-colors"
                      >
                        <td class="px-4 py-3 text-body-sm text-primary truncate max-w-[240px]" title={s.chatId}>
                          {s.firstMessage ? s.firstMessage.slice(0, 80) + (s.firstMessage.length > 80 ? '...' : '') : formatSessionId(s.chatId, s.surface)}
                        </td>
                        <td class="px-4 py-3">{surfaceBadge(s.surface)}</td>
                        <td class="px-4 py-3 text-body-sm font-medium text-primary">{s.agentId}</td>
                        <td class="px-4 py-3 text-body-sm text-secondary">{s.messageCount ?? '--'}</td>
                        <td class="px-4 py-3 text-body-sm text-secondary">
                          {s.createdAt && s.updatedAt ? formatDuration(s.createdAt, s.updatedAt) : '--'}
                        </td>
                        <td class="px-4 py-3 text-body-sm text-secondary">
                          {s.updatedAt ? formatRelativeTime(s.updatedAt) : '--'}
                        </td>
                        <td class="px-4 py-3">
                          {s.modelOverride
                            ? <Badge variant="info">{formatModelName(s.modelOverride)}</Badge>
                            : <span class="text-body-sm text-muted">default</span>}
                        </td>
                      </tr>
                      {expanded && (
                        <tr key={`${key}-detail`}>
                          <td colspan={7} class="px-4 py-4 bg-bg-sunken">
                            {turnsLoading ? (
                              <div class="space-y-2">
                                <Skeleton height="40px" />
                                <Skeleton height="40px" />
                              </div>
                            ) : turnsError ? (
                              <p class="text-body-sm text-danger text-center py-4">Could not load transcript. Try again.</p>
                            ) : turns.length === 0 ? (
                              <p class="text-body-sm text-muted text-center py-4">No turns recorded</p>
                            ) : (
                              <div class="space-y-3 max-h-96 overflow-y-auto">
                                {turns.map((t, i) => (
                                  <div key={i} class="flex gap-3">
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
          <EmptyState icon={<EmptySessions />} title="No sessions" description="Conversations will appear here when agents are used." />
        )}
        {!loading && filtered.length > 0 && (
          <Pagination
            page={page}
            pageSize={pageSize}
            total={filtered.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
          />
        )}
      </div>
    </div>
  );
}

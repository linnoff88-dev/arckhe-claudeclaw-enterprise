import { useState, useEffect } from 'preact/hooks';
import { Link } from 'wouter-preact';
import { api } from '../lib/api';
import { Skeleton } from '../components/Skeleton';
import { StatusDot } from '../components/StatusDot';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';

interface AgentSummary {
  id: string;
  displayName: string;
  status: string;
  model: string | null;
}

interface Session {
  agentId: string;
  chatId: string;
  updatedAt: number;
}

interface KillSwitch {
  name: string;
  active: boolean;
  reason?: string;
}

export function Overview() {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [killSwitches, setKillSwitches] = useState<KillSwitch[]>([]);
  const [costToday, setCostToday] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const ac = new AbortController();
    Promise.all([
      api.get<{ agents: AgentSummary[] }>('/agents', ac.signal),
      api.get<{ sessions: Session[] }>('/sessions', ac.signal),
      api.get<{ switches: KillSwitch[] }>('/kill-switches', ac.signal),
      api.get<{ costUsd: number }>('/cost-today', ac.signal),
    ]).then(([a, s, k, c]) => {
      setAgents(a.agents);
      setSessions(s.sessions);
      setKillSwitches(k.switches);
      setCostToday(c.costUsd);
    }).catch(() => {}).finally(() => setLoading(false));
    return () => ac.abort();
  }, []);

  const activeAgents = agents.filter((a) => a.status === 'active').length;
  const trippedSwitches = killSwitches.filter((k) => k.active).length;
  const todaySessions = sessions.filter((s) => {
    const d = new Date(s.updatedAt * 1000);
    const today = new Date();
    return d.toDateString() === today.toDateString();
  }).length;

  const stats = [
    { label: "Today's Spend", value: costToday !== null ? `$${costToday.toFixed(2)}` : '--', color: 'text-primary' },
    { label: 'Active Agents', value: String(activeAgents), color: 'text-success' },
    { label: 'Sessions (24h)', value: String(todaySessions), color: 'text-primary' },
    { label: 'Kill Switches', value: trippedSwitches > 0 ? `${trippedSwitches} tripped` : 'All clear', color: trippedSwitches > 0 ? 'text-danger' : 'text-success' },
  ];

  return (
    <div>
      <div class="mb-8">
        <h1 class="text-display-sm text-primary font-bold">Overview</h1>
        <p class="text-body-sm text-secondary mt-1">System health at a glance</p>
      </div>

      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} class="bg-surface border border-border rounded-xl p-5">
                <Skeleton height="12px" width="60%" class="mb-3" />
                <Skeleton height="28px" width="40%" />
              </div>
            ))
          : stats.map((s) => (
              <div key={s.label} class="bg-surface border border-border rounded-xl p-5 hover:border-border-strong transition-colors">
                <p class="text-caption text-muted uppercase tracking-wider mb-1">{s.label}</p>
                <p class={`text-display-sm font-bold ${s.color}`}>{s.value}</p>
              </div>
            ))}
      </div>

      <div class="flex gap-3 mb-8">
        <Link href="/agents">
          <Button variant="primary" size="sm">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
            New Agent
          </Button>
        </Link>
        <Link href="/warroom">
          <Button variant="secondary" size="sm">Open War Room</Button>
        </Link>
        <Link href="/audit">
          <Button variant="ghost" size="sm">View Audit Log</Button>
        </Link>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div class="bg-surface border border-border rounded-xl">
          <div class="px-5 py-4 border-b border-border flex items-center justify-between">
            <h2 class="text-heading-sm font-semibold">Agents</h2>
            <Link href="/agents" class="text-caption text-primary hover:underline">View all</Link>
          </div>
          <div class="divide-y divide-border">
            {loading
              ? Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} class="px-5 py-3 flex items-center gap-3">
                    <Skeleton width="32px" height="32px" rounded />
                    <div class="flex-1 space-y-1.5">
                      <Skeleton height="14px" width="40%" />
                      <Skeleton height="10px" width="25%" />
                    </div>
                  </div>
                ))
              : agents.slice(0, 6).map((a) => (
                  <Link key={a.id} href={`/agents/${a.id}`} class="block px-5 py-3 flex items-center gap-3 hover:bg-surface-hover transition-colors">
                    <div class="w-8 h-8 rounded-lg bg-primary/10 flex items-center justify-center">
                      <svg class="w-4 h-4 text-primary" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M12 8V4H8" /><rect x="4" y="8" width="16" height="12" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" /></svg>
                    </div>
                    <div class="flex-1 min-w-0">
                      <p class="text-body-sm font-medium text-primary truncate">{a.displayName}</p>
                      <p class="text-overline text-muted font-mono">{a.id}</p>
                    </div>
                    <StatusDot status={a.status === 'active' ? 'active' : 'inactive'} />
                  </Link>
                ))}
          </div>
        </div>

        <div class="bg-surface border border-border rounded-xl">
          <div class="px-5 py-4 border-b border-border flex items-center justify-between">
            <h2 class="text-heading-sm font-semibold">Recent Sessions</h2>
            <Link href="/sessions" class="text-caption text-primary hover:underline">View all</Link>
          </div>
          <div class="divide-y divide-border">
            {loading
              ? Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} class="px-5 py-3 space-y-1.5">
                    <Skeleton height="14px" width="60%" />
                    <Skeleton height="10px" width="30%" />
                  </div>
                ))
              : sessions.slice(0, 8).map((s) => (
                  <div key={`${s.agentId}-${s.chatId}`} class="px-5 py-3 hover:bg-surface-hover transition-colors">
                    <div class="flex items-center justify-between">
                      <div class="min-w-0">
                        <p class="text-body-sm font-medium text-primary truncate">{s.chatId}</p>
                        <p class="text-overline text-muted">{s.agentId}</p>
                      </div>
                      <span class="text-caption text-muted shrink-0">
                        {s.updatedAt ? new Date(s.updatedAt * 1000).toLocaleString() : '--'}
                      </span>
                    </div>
                  </div>
                ))}
            {!loading && sessions.length === 0 && (
              <div class="px-5 py-8 text-center text-body-sm text-muted">No sessions yet</div>
            )}
          </div>
        </div>
      </div>

      {trippedSwitches > 0 && (
        <div class="mt-6 bg-danger/10 border border-danger/20 rounded-xl p-5">
          <div class="flex items-center gap-3">
            <svg class="w-6 h-6 text-danger shrink-0" fill="none" stroke="currentColor" stroke-width="2" viewBox="0 0 24 24" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" /><line x1="8" y1="11" x2="16" y2="11" /></svg>
            <div>
              <h3 class="text-heading-sm font-semibold text-danger">{trippedSwitches} Kill Switch{trippedSwitches > 1 ? 'es' : ''} Active</h3>
              <p class="text-body-sm text-secondary mt-1">
                {killSwitches.filter((k) => k.active).map((k) => k.name).join(', ')}
              </p>
            </div>
            <Link href="/kill-switches" class="ml-auto">
              <Button variant="danger" size="sm">Manage</Button>
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton } from '../components/Skeleton';
import { Select } from '../components/Select';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { EmptyTarget } from '../components/Icons';
import { toast } from '../components/Toast';

interface Mission {
  id: string;
  title?: string;
  owner: string;
  status: string;
  priority?: number;
  createdAt?: string;
  description?: string;
}

type Column = 'open' | 'in_progress' | 'done' | 'cancelled';
const COLUMNS: { key: Column; label: string; color: string }[] = [
  { key: 'open', label: 'Open', color: 'border-primary' },
  { key: 'in_progress', label: 'In Progress', color: 'border-warning' },
  { key: 'done', label: 'Done', color: 'border-success' },
  { key: 'cancelled', label: 'Cancelled', color: 'border-muted' },
];

interface AgentSummary { id: string; displayName: string }

export function Missions() {
  const [missions, setMissions] = useState<Mission[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [owner, setOwner] = useState('main');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<{ agents: AgentSummary[] }>('/agents').then((d) => setAgents(d.agents)).catch(() => {});
  }, []);

  function load() {
    setLoading(true);
    api.get<{ missions: Mission[] }>(`/missions?owner=${owner}`)
      .then((d) => setMissions(d.missions))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, [owner]);

  async function setStatus(m: Mission, status: string) {
    try {
      await api.post(`/missions/${m.owner}/${m.id}/status`, { status });
      toast(`Mission moved to ${status}`, 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  }

  function getMissionsForColumn(col: Column): Mission[] {
    return missions.filter((m) => m.status === col);
  }

  const statusBadgeVariant = (s: string) => {
    if (s === 'done') return 'success' as const;
    if (s === 'in_progress') return 'warning' as const;
    if (s === 'cancelled') return 'muted' as const;
    return 'info' as const;
  };

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Missions</h1>
          <p class="text-body-sm text-secondary mt-1">Task tracking across agents</p>
        </div>
        <Select
          value={owner}
          onChange={setOwner}
          options={agents.map((a) => ({ value: a.id, label: a.displayName }))}
        />
      </div>

      {loading ? (
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {COLUMNS.map((c) => (
            <div key={c.key} class="bg-surface border border-border rounded-xl p-4 space-y-3">
              <Skeleton height="16px" width="40%" />
              <Skeleton height="80px" />
              <Skeleton height="80px" />
            </div>
          ))}
        </div>
      ) : (
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
          {COLUMNS.map((col) => {
            const items = getMissionsForColumn(col.key);
            return (
              <div key={col.key} class="space-y-3">
                <div class={`flex items-center gap-2 pb-2 border-b-2 ${col.color}`}>
                  <h3 class="text-heading-sm font-semibold">{col.label}</h3>
                  <Badge variant="muted">{items.length}</Badge>
                </div>
                {items.map((m) => (
                  <div key={m.id} class="bg-surface border border-border rounded-lg p-4 space-y-2">
                    <p class="text-body-sm font-medium text-primary">{m.title ?? m.id}</p>
                    {m.description && <p class="text-caption text-secondary line-clamp-2">{m.description}</p>}
                    <div class="flex items-center gap-2 flex-wrap">
                      <Badge variant={statusBadgeVariant(m.status)}>{m.status}</Badge>
                      {m.priority && <Badge variant="warning">P{m.priority}</Badge>}
                    </div>
                    <div class="flex gap-2 pt-2 border-t border-border">
                      {col.key === 'open' && (
                        <Button size="sm" variant="ghost" onClick={() => setStatus(m, 'in_progress')}>Start</Button>
                      )}
                      {col.key === 'in_progress' && (
                        <>
                          <Button size="sm" variant="ghost" onClick={() => setStatus(m, 'done')}>Complete</Button>
                          <Button size="sm" variant="ghost" onClick={() => setStatus(m, 'cancelled')}>Cancel</Button>
                        </>
                      )}
                      {(col.key === 'done' || col.key === 'cancelled') && (
                        <Button size="sm" variant="ghost" onClick={() => setStatus(m, 'open')}>Reopen</Button>
                      )}
                    </div>
                  </div>
                ))}
                {items.length === 0 && (
                  <div class="border border-dashed border-border rounded-lg p-4 text-center">
                    <p class="text-caption text-muted">
                      {missions.length === 0 ? 'Agents break complex tasks into trackable missions with priorities and status.' : 'No missions'}
                    </p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

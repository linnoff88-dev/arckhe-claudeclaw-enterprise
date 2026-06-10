import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { EmptyState } from '../components/EmptyState';
import { EmptyCalendar } from '../components/Icons';
import { Select } from '../components/Select';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { Badge } from '../components/Badge';
import { ConfirmDialog } from '../components/Modal';
import { toast } from '../components/Toast';

// Mirrors the GET /scheduled `tasks[]` shape (ScheduledTask in
// src/lib/state/scheduled-tasks-repo.ts): the row id is `id`, the body is
// `promptText`, the cadence is `intervalSec` (seconds, omitted for one-shots),
// and `nextRunAt` is a Unix epoch in SECONDS (not an ISO string).
interface ScheduledTask {
  id: string;
  agentId: string;
  promptText?: string;
  intervalSec?: number;
  nextRunAt?: number;
  status?: string;
  createdAt?: string;
}

interface AgentSummary { id: string; displayName: string }

// Turn an intervalSec into a human-readable cadence. No interval (one-shot)
// reads "One-time". Round intervals map to friendly words; everything else
// falls back to the largest matching unit.
function formatSchedule(intervalSec?: number): string {
  if (!intervalSec || intervalSec <= 0) return 'One-time';
  if (intervalSec % 86400 === 0) {
    const days = intervalSec / 86400;
    return days === 1 ? 'Daily' : `Every ${days} days`;
  }
  if (intervalSec % 3600 === 0) {
    const hours = intervalSec / 3600;
    return hours === 1 ? 'Hourly' : `Every ${hours} hours`;
  }
  if (intervalSec % 60 === 0) {
    const mins = intervalSec / 60;
    return mins === 1 ? 'Every minute' : `Every ${mins} minutes`;
  }
  return `Every ${intervalSec} seconds`;
}

export function ScheduledTasks() {
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentId, setAgentId] = useState('main');
  const [loading, setLoading] = useState(true);
  const [cancelTarget, setCancelTarget] = useState<ScheduledTask | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    api.get<{ agents: AgentSummary[] }>('/agents').then((d) => setAgents(d.agents)).catch(() => {});
  }, []);

  function load() {
    setLoading(true);
    setLoadError(null);
    api.get<{ tasks: ScheduledTask[] }>(`/scheduled?agentId=${agentId}`)
      .then((d) => setTasks(d.tasks ?? []))
      .catch((e) => setLoadError(e instanceof Error ? e.message : 'Failed to load scheduled tasks'))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, [agentId]);

  async function handleCancel() {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await api.del(`/scheduled/${cancelTarget.agentId}/${cancelTarget.id}`);
      toast('Task cancelled', 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setCancelling(false);
    setCancelTarget(null);
  }

  return (
    <div>
      <div data-tour="scheduled-agent-select" class="flex items-center justify-between mb-6">
        <div>
          <h1 data-tour="scheduled-title" class="text-display-sm text-primary font-bold">Scheduled Tasks</h1>
          <p class="text-body-sm text-secondary mt-1">Recurring and one-time scheduled operations</p>
        </div>
        <Select
          value={agentId}
          onChange={setAgentId}
          options={agents.map((a) => ({ value: a.id, label: a.displayName }))}
        />
      </div>

      <div data-tour="scheduled-table" class="bg-surface border border-border rounded-xl overflow-hidden">
        <div class="overflow-x-auto"><table class="w-full text-left">
          <thead>
            <tr class="border-b border-border bg-surface-elevated">
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Task</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Schedule</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Status</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Next Run</th>
              <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold"></th>
            </tr>
          </thead>
          <tbody class="divide-y divide-border">
            {loading
              ? Array.from({ length: 3 }).map((_, i) => <SkeletonTableRow key={i} cols={5} />)
              : tasks.map((t) => (
                  <tr key={t.id} class="hover:bg-surface-hover transition-colors">
                    <td class="px-4 py-3">
                      {/* Prefer the human-readable prompt as the row label; fall
                          back to the raw id only when there is no prompt text.
                          When both exist, the id moves to the muted sub-line. */}
                      <p class="text-body-sm font-medium text-primary truncate max-w-[260px]">{t.promptText ?? t.id}</p>
                      {t.promptText && <p class="text-caption text-muted font-mono truncate max-w-[200px]">{t.id}</p>}
                    </td>
                    <td class="px-4 py-3 text-body-sm text-secondary font-mono">{formatSchedule(t.intervalSec)}</td>
                    <td class="px-4 py-3">
                      <Badge variant={t.status === 'active' ? 'success' : t.status === 'cancelled' ? 'danger' : 'default'}>
                        {t.status ?? 'unknown'}
                      </Badge>
                    </td>
                    <td class="px-4 py-3 text-body-sm text-secondary">
                      {t.nextRunAt ? new Date(t.nextRunAt * 1000).toLocaleString() : t.status === 'done' ? 'Completed' : t.status === 'cancelled' ? 'Cancelled' : '--'}
                    </td>
                    <td class="px-4 py-3">
                      {t.status !== 'cancelled' && t.status !== 'done' && (
                        <button onClick={() => setCancelTarget(t)} class="text-caption text-danger hover:underline">
                          Cancel
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
          </tbody>
        </table></div>
        {!loading && loadError && (
          <EmptyState icon={<EmptyCalendar />} title="Couldn't load scheduled tasks" description={loadError} />
        )}
        {!loading && !loadError && tasks.length === 0 && (
          <EmptyState icon={<EmptyCalendar />} title="No scheduled tasks" description="Agents can schedule recurring tasks via their tools." />
        )}
      </div>

      <ConfirmDialog
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleCancel}
        title="Cancel Scheduled Task"
        message={`Cancel task "${cancelTarget?.id}"? This cannot be undone.`}
        confirmLabel="Cancel Task"
        danger
        loading={cancelling}
      />
    </div>
  );
}

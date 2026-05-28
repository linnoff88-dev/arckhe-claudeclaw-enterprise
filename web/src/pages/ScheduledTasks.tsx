import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { EmptyState } from '../components/EmptyState';
import { EmptyCalendar } from '../components/Icons';
import { Select } from '../components/Select';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { Badge } from '../components/Badge';
import { ConfirmDialog } from '../components/Modal';
import { toast } from '../components/Toast';

interface ScheduledTask {
  taskId: string;
  agentId: string;
  prompt?: string;
  schedule?: string;
  nextRun?: string;
  lastRun?: string;
  status?: string;
  createdAt?: string;
}

interface AgentSummary { id: string; displayName: string }

export function ScheduledTasks() {
  const [tasks, setTasks] = useState<ScheduledTask[]>([]);
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [agentId, setAgentId] = useState('main');
  const [loading, setLoading] = useState(true);
  const [cancelTarget, setCancelTarget] = useState<ScheduledTask | null>(null);
  const [cancelling, setCancelling] = useState(false);

  useEffect(() => {
    api.get<{ agents: AgentSummary[] }>('/agents').then((d) => setAgents(d.agents)).catch(() => {});
  }, []);

  function load() {
    setLoading(true);
    api.get<{ tasks: ScheduledTask[] }>(`/scheduled?agentId=${agentId}`)
      .then((d) => setTasks(d.tasks))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, [agentId]);

  async function handleCancel() {
    if (!cancelTarget) return;
    setCancelling(true);
    try {
      await api.del(`/scheduled/${cancelTarget.agentId}/${cancelTarget.taskId}`);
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
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Scheduled Tasks</h1>
          <p class="text-body-sm text-secondary mt-1">Recurring and one-time scheduled operations</p>
        </div>
        <Select
          value={agentId}
          onChange={setAgentId}
          options={agents.map((a) => ({ value: a.id, label: a.displayName }))}
        />
      </div>

      <div class="bg-surface border border-border rounded-xl overflow-hidden">
        <table class="w-full text-left">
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
                  <tr key={t.taskId} class="hover:bg-surface-hover transition-colors">
                    <td class="px-4 py-3">
                      <p class="text-body-sm font-medium text-primary">{t.taskId}</p>
                      {t.prompt && <p class="text-caption text-muted truncate max-w-[200px]">{t.prompt}</p>}
                    </td>
                    <td class="px-4 py-3 text-body-sm text-secondary font-mono">{t.schedule ?? 'One-time'}</td>
                    <td class="px-4 py-3">
                      <Badge variant={t.status === 'active' ? 'success' : t.status === 'cancelled' ? 'danger' : 'default'}>
                        {t.status ?? 'unknown'}
                      </Badge>
                    </td>
                    <td class="px-4 py-3 text-body-sm text-secondary">
                      {t.nextRun ? new Date(t.nextRun).toLocaleString() : t.status === 'done' ? 'Completed' : t.status === 'cancelled' ? 'Cancelled' : '--'}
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
        </table>
        {!loading && tasks.length === 0 && (
          <EmptyState icon={<EmptyCalendar />} title="No scheduled tasks" description="Agents can schedule recurring tasks via their tools." />
        )}
      </div>

      <ConfirmDialog
        open={!!cancelTarget}
        onClose={() => setCancelTarget(null)}
        onConfirm={handleCancel}
        title="Cancel Scheduled Task"
        message={`Cancel task "${cancelTarget?.taskId}"? This cannot be undone.`}
        confirmLabel="Cancel Task"
        danger
        loading={cancelling}
      />
    </div>
  );
}

import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { Select } from '../components/Select';
import { Pagination } from '../components/Pagination';
import { Badge } from '../components/Badge';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { EmptyAudit } from '../components/Icons';

interface AuditRow {
  PK?: string;
  SK?: string;
  action?: string;
  agentId?: string;
  userId?: string;
  operatorLabel?: string;
  surface?: string;
  modelId?: string;
  costUsd?: number;
  latencyMs?: number;
  result?: string;
  detail?: Record<string, unknown>;
  [k: string]: unknown;
}

function formatActor(row: AuditRow): string {
  if (row.operatorLabel) return row.operatorLabel;
  if (row.userId?.startsWith('dashboard:')) return row.userId.slice(10, 26) + '...';
  if (row.userId) return row.userId;
  return '--';
}

function formatActorTooltip(row: AuditRow): string {
  if (row.operatorLabel && row.userId) return `${row.operatorLabel} (${row.userId.slice(0, 26)})`;
  if (row.userId) return row.userId;
  return '';
}

const ACTION_FILTER_OPTIONS = [
  { value: '', label: 'All actions' },
  { value: 'agent_turn', label: 'Agent turn' },
  { value: 'kill_switch', label: 'Kill switch' },
  { value: 'tool_invoke', label: 'Tool invoke' },
  { value: 'memory_', label: 'Memory' },
  { value: 'data_purged', label: 'Data purge' },
  { value: 'agent_file', label: 'File edit' },
  { value: 'panic_', label: 'Panic' },
  { value: 'warroom_', label: 'War room' },
  { value: 'exfil_', label: 'DLP/Exfil' },
];

export function AuditLog() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(7);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);
  const [search, setSearch] = useState('');
  const [actionFilter, setActionFilter] = useState('');

  function load() {
    setLoading(true);
    api.get<{ rows: AuditRow[] }>(`/audit?days=${days}`)
      .then((d) => setRows(d.rows))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); setPage(0); }, [days]);
  useEffect(() => {
    if (!autoRefresh) return;
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [autoRefresh, days]);

  const filtered = rows.filter((r) => {
    if (actionFilter && !String(r.action ?? '').includes(actionFilter)) return false;
    if (search) {
      const q = search.toLowerCase();
      const haystack = [
        r.action, r.agentId, r.userId, r.operatorLabel, r.surface,
        r.detail ? JSON.stringify(r.detail) : '',
      ].join(' ').toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });

  async function handleExport() {
    try {
      const resp = await fetch(`/api/audit/export?days=${days}&format=csv`, {
        headers: { Authorization: `Bearer ${localStorage.getItem('cce_token') ?? ''}` },
      });
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `audit-log-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch { /* */ }
  }

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Audit Log</h1>
          <p class="text-body-sm text-secondary mt-1">{filtered.length} events in last {days} day{days > 1 ? 's' : ''}</p>
        </div>
        <div class="flex items-center gap-3">
          <label class="flex items-center gap-2 text-body-sm text-secondary cursor-pointer">
            <input
              type="checkbox"
              checked={autoRefresh}
              onChange={(e) => setAutoRefresh((e.target as HTMLInputElement).checked)}
              class="w-4 h-4 rounded border-border text-primary focus:ring-primary"
            />
            Auto-refresh
          </label>
          <Select
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
            options={[
              { value: '1', label: 'Last 24 hours' },
              { value: '3', label: 'Last 3 days' },
              { value: '7', label: 'Last 7 days' },
            ]}
          />
          <Button variant="secondary" size="sm" onClick={handleExport}>
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" /></svg>
            Export CSV
          </Button>
        </div>
      </div>

      <div class="flex gap-3 mb-4">
        <input
          type="text"
          value={search}
          onInput={(e) => { setSearch((e.target as HTMLInputElement).value); setPage(0); }}
          placeholder="Search by actor, action, agent..."
          class="flex-1 px-3 py-2 bg-surface border border-border rounded-lg text-body-sm text-primary placeholder:text-muted focus:outline-none focus:ring-1 focus:ring-accent"
        />
        <Select
          value={actionFilter}
          onChange={(v) => { setActionFilter(v); setPage(0); }}
          options={ACTION_FILTER_OPTIONS}
        />
      </div>

      <div class="bg-surface border border-border rounded-xl overflow-hidden">
        <div class="overflow-x-auto">
          <table class="w-full text-left">
            <thead>
              <tr class="border-b border-border bg-surface-elevated">
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Time</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Actor</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Action</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Agent</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Surface</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Details</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              {loading
                ? Array.from({ length: 8 }).map((_, i) => <SkeletonTableRow key={i} cols={6} />)
                : filtered.slice(page * pageSize, (page + 1) * pageSize).map((r, i) => {
                    const idx = page * pageSize + i;
                    const ts = String(r.SK ?? '').replace(/^TS#/, '');
                    const expanded = expandedIdx === idx;
                    return (
                      <>
                        <tr
                          key={idx}
                          onClick={() => setExpandedIdx(expanded ? null : idx)}
                          class="cursor-pointer hover:bg-surface-hover transition-colors"
                        >
                          <td class="px-4 py-2.5 text-body-sm text-secondary font-mono whitespace-nowrap">{ts.slice(0, 19)}</td>
                          <td class="px-4 py-2.5 text-body-sm text-secondary" title={formatActorTooltip(r)}>{formatActor(r)}</td>
                          <td class="px-4 py-2.5">
                            <Badge variant={r.action?.includes('error') || r.result === 'error' ? 'danger' : r.action?.includes('kill') || r.action?.includes('blocked') ? 'warning' : 'default'}>
                              {r.action ?? '--'}
                            </Badge>
                          </td>
                          <td class="px-4 py-2.5 text-body-sm text-secondary font-mono">{r.agentId ?? '--'}</td>
                          <td class="px-4 py-2.5 text-body-sm text-secondary">{r.surface ?? '--'}</td>
                          <td class="px-4 py-2.5 text-body-sm text-muted truncate max-w-[200px]">
                            {r.costUsd ? `$${Number(r.costUsd).toFixed(4)}` : r.detail ? Object.keys(r.detail).join(', ') : ''}
                          </td>
                        </tr>
                        {expanded && (
                          <tr key={`${idx}-detail`}>
                            <td colspan={6} class="px-4 py-4 bg-bg-sunken">
                              <pre class="text-caption text-secondary font-mono whitespace-pre-wrap break-words max-h-60 overflow-y-auto">
                                {JSON.stringify(r, null, 2)}
                              </pre>
                            </td>
                          </tr>
                        )}
                      </>
                    );
                  })}
            </tbody>
          </table>
        </div>
        {!loading && filtered.length === 0 && (
          <EmptyState icon={<EmptyAudit />} title="No audit events" description="Events will appear as actions are taken in the system." />
        )}
        {!loading && filtered.length > 0 && (
          <Pagination page={page} pageSize={pageSize} total={filtered.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
        )}
      </div>
    </div>
  );
}

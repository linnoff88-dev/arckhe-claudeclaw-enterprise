import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { Badge } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';

interface AuditRow {
  PK?: string;
  SK?: string;
  action?: string;
  actor?: string;
  agentId?: string;
  target?: string;
  details?: string;
  [k: string]: unknown;
}

export function AuditLog() {
  const [rows, setRows] = useState<AuditRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [days, setDays] = useState(7);
  const [expandedIdx, setExpandedIdx] = useState<number | null>(null);
  const [autoRefresh, setAutoRefresh] = useState(false);

  function load() {
    setLoading(true);
    api.get<{ rows: AuditRow[] }>(`/audit?days=${days}`)
      .then((d) => setRows(d.rows))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, [days]);
  useEffect(() => {
    if (!autoRefresh) return;
    const t = setInterval(load, 10000);
    return () => clearInterval(t);
  }, [autoRefresh, days]);

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Audit Log</h1>
          <p class="text-body-sm text-secondary mt-1">{rows.length} events in last {days} day{days > 1 ? 's' : ''}</p>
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
          <select
            value={days}
            onChange={(e) => setDays(Number((e.target as HTMLSelectElement).value))}
            class="bg-surface border border-border rounded-lg px-3 py-1.5 text-body-sm focus:ring-2 focus:ring-primary/50 outline-none"
          >
            <option value={1}>Last 24 hours</option>
            <option value={3}>Last 3 days</option>
            <option value={7}>Last 7 days</option>
          </select>
        </div>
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
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Details</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              {loading
                ? Array.from({ length: 8 }).map((_, i) => <SkeletonTableRow key={i} cols={5} />)
                : rows.map((r, i) => {
                    const ts = String(r.SK ?? '').replace(/^TS#/, '');
                    const expanded = expandedIdx === i;
                    return (
                      <>
                        <tr
                          key={i}
                          onClick={() => setExpandedIdx(expanded ? null : i)}
                          class="cursor-pointer hover:bg-surface-hover transition-colors"
                        >
                          <td class="px-4 py-2.5 text-body-sm text-secondary font-mono whitespace-nowrap">{ts.slice(0, 19)}</td>
                          <td class="px-4 py-2.5 text-body-sm text-secondary">{r.actor ?? '--'}</td>
                          <td class="px-4 py-2.5">
                            <Badge variant={r.action?.includes('error') ? 'danger' : r.action?.includes('kill') ? 'warning' : 'default'}>
                              {r.action ?? '--'}
                            </Badge>
                          </td>
                          <td class="px-4 py-2.5 text-body-sm text-secondary font-mono">{r.agentId ?? '--'}</td>
                          <td class="px-4 py-2.5 text-body-sm text-muted truncate max-w-[200px]">{r.details ?? r.target ?? ''}</td>
                        </tr>
                        {expanded && (
                          <tr key={`${i}-detail`}>
                            <td colspan={5} class="px-4 py-4 bg-bg-sunken">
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
        {!loading && rows.length === 0 && (
          <EmptyState icon="🔍" title="No audit events" description="Events will appear as actions are taken in the system." />
        )}
      </div>
    </div>
  );
}

import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { Select } from '../components/Select';
import { Pagination } from '../components/Pagination';
import { Badge } from '../components/Badge';
import { EmptyState } from '../components/EmptyState';
import { EmptyAudit } from '../components/Icons';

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
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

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
          <Select
            value={String(days)}
            onChange={(v) => setDays(Number(v))}
            options={[
              { value: '1', label: 'Last 24 hours' },
              { value: '3', label: 'Last 3 days' },
              { value: '7', label: 'Last 7 days' },
            ]}
          />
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
                : rows.slice(page * pageSize, (page + 1) * pageSize).map((r, i) => {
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
                          <tr key={`${idx}-detail`}>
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
          <EmptyState icon={<EmptyAudit />} title="No audit events" description="Events will appear as actions are taken in the system." />
        )}
        {!loading && rows.length > 0 && (
          <Pagination page={page} pageSize={pageSize} total={rows.length} onPageChange={setPage} onPageSizeChange={setPageSize} />
        )}
      </div>
    </div>
  );
}

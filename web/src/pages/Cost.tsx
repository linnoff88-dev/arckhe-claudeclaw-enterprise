import { useState, useEffect } from 'preact/hooks';
import {
  api,
  type CostSummary,
  type CostRisksResult,
  type CostRisk,
  type CostCap,
} from '../lib/api';
import { Skeleton } from '../components/Skeleton';
import { BarChart } from '../components/BarChart';
import { TldrBar } from '../components/TldrBar';
import { Toggle } from '../components/Toggle';
import { hasCapability } from '../lib/auth';
import { toast } from '../components/Toast';
import { InfoTooltip } from '../components/InfoTooltip';

const usd = (n: number) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const usd0 = (n: number) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 });

const SEV_STYLE: Record<CostRisk['severity'], { dot: string; chip: string; label: string }> = {
  high: { dot: 'bg-danger', chip: 'text-danger bg-danger/10', label: 'High' },
  medium: { dot: 'bg-warning', chip: 'text-warning bg-warning/10', label: 'Medium' },
  low: { dot: 'bg-muted', chip: 'text-muted bg-muted/10', label: 'Low' },
};

export function Cost() {
  const [summary, setSummary] = useState<CostSummary | null>(null);
  const [risks, setRisks] = useState<CostRisksResult | null>(null);
  const [cap, setCap] = useState<CostCap | null>(null);
  const [loading, setLoading] = useState(true);
  const [risksLoading, setRisksLoading] = useState(true);
  // Capability gates (Wave 4c): the old admin-only UI is replaced by the
  // taxonomy capabilities the backend authorizes against. cost:write covers
  // cost-cap edits + AWS budget sync; config:write covers runtime-config writes
  // (the daily cost-watch flag). owner holds both. The backend re-checks every
  // write, so this only decides which controls the UI renders.
  const canEditCap = hasCapability('cost:write');
  const canManageWatch = hasCapability('config:write');
  const [watchEnabled, setWatchEnabled] = useState<boolean | null>(null);
  const [watchBusy, setWatchBusy] = useState(false);
  const [capInput, setCapInput] = useState('');
  const [capBusy, setCapBusy] = useState(false);

  useEffect(() => {
    const ac = new AbortController();
    api.costCap.get(ac.signal).then(setCap).catch(() => {});
    api.cost.summary(ac.signal).then(setSummary).catch(() => setSummary(null)).finally(() => setLoading(false));
    // Risks runs a multi-region scan; load it independently so a slow scan
    // never blocks the headline spend numbers.
    api.cost.risks(ac.signal).then(setRisks).catch(() => setRisks(null)).finally(() => setRisksLoading(false));
    // Only principals who can manage the watch flag (config:write) read its
    // current state — the toggle is hidden for everyone else anyway.
    if (canManageWatch) {
      api.config.get('cost', 'watch_enabled', ac.signal)
        .then((r) => setWatchEnabled(r.value === 'true'))
        .catch(() => {});
    }
    return () => ac.abort();
  }, []);

  // Seed the cap input from the effective cap once it loads.
  useEffect(() => {
    if (cap && capInput === '') setCapInput(String(cap.dailyCapUsd));
  }, [cap]);

  async function saveCap() {
    const n = Number(capInput);
    if (!Number.isFinite(n) || n < 0) {
      toast('Enter a non-negative dollar amount', 'error');
      return;
    }
    setCapBusy(true);
    try {
      const r = await api.post<{ dailyCapUsd: number; awsBudgetMonthlyUsd: number | null }>(
        '/cost-cap',
        { dailyCapUsd: n },
      );
      setCap({ dailyCapUsd: r.dailyCapUsd, source: 'runtime-config' });
      toast(
        r.awsBudgetMonthlyUsd != null
          ? `Cap set to $${r.dailyCapUsd}/day · AWS budget synced to $${r.awsBudgetMonthlyUsd}/mo`
          : `Cap set to $${r.dailyCapUsd}/day (AWS budget sync skipped)`,
        'success',
      );
    } catch (e) {
      toast(`Could not set cap: ${e instanceof Error ? e.message : 'error'}`, 'error');
    } finally {
      setCapBusy(false);
    }
  }

  async function toggleWatch() {
    const next = !(watchEnabled ?? false);
    setWatchBusy(true);
    try {
      await api.config.set('cost', 'watch_enabled', String(next));
      setWatchEnabled(next);
      toast(`Daily cost watch ${next ? 'enabled' : 'disabled'}`, 'success');
    } catch (e) {
      toast(`Could not update: ${e instanceof Error ? e.message : 'error'}`, 'error');
    } finally {
      setWatchBusy(false);
    }
  }

  async function runCheckNow() {
    setWatchBusy(true);
    try {
      const r = await api.post<{ ran: boolean; alerted: boolean; alerts?: string[] }>('/cost/evaluate');
      toast(
        r.alerted ? `Alert sent: ${(r.alerts ?? []).join(' ')}`.slice(0, 140) : 'Checked — nothing over threshold',
        r.alerted ? 'info' : 'success',
      );
    } catch (e) {
      toast(`Check failed: ${e instanceof Error ? e.message : 'error'}`, 'error');
    } finally {
      setWatchBusy(false);
    }
  }

  const s = summary;
  const monthBudget = cap ? cap.dailyCapUsd * (s?.daysInMonth ?? 30) : 0;
  const projected = s?.projectedMonthUsd ?? 0;
  const overBudget = monthBudget > 0 && projected > monthBudget;
  const mom = s && s.lastMonthUsd > 0 ? ((s.projectedMonthUsd - s.lastMonthUsd) / s.lastMonthUsd) * 100 : 0;
  const maxService = s && s.byService.length ? Math.max(...s.byService.map((x) => x.amountUsd)) : 0;

  const stats = [
    { label: 'Month to date', value: s ? usd(s.monthToDateUsd) : '--', sub: s ? `day ${s.daysElapsed} of ${s.daysInMonth}` : '' },
    {
      label: 'Projected month-end',
      value: s ? usd(s.projectedMonthUsd) : '--',
      sub: s && s.lastMonthUsd > 0 ? `${mom >= 0 ? '+' : ''}${mom.toFixed(0)}% vs last month` : '',
      danger: overBudget,
    },
    { label: 'Last month', value: s ? usd(s.lastMonthUsd) : '--', sub: '' },
    {
      label: 'Recoverable / mo',
      value: risks ? usd(risks.totalMonthlySavingsUsd) : '--',
      sub: risks ? `${risks.risks.length} issue${risks.risks.length === 1 ? '' : 's'} found` : '',
      good: !!risks && risks.totalMonthlySavingsUsd > 0,
    },
  ];

  // Jarvis screen-awareness (H2): expose a compact summary of the actual numbers
  // currently rendered so read_view returns the live on-screen content rather than
  // a blanket DOM scrape. Updates as the data resolves. Settings/token routes are
  // excluded server-side; dollar figures here are non-sensitive spend totals.
  useEffect(() => {
    const w = window as unknown as { getJarvisSummary?: () => string };
    w.getJarvisSummary = () => {
      const parts: string[] = ['Page: Cost & Spend.'];
      if (!s) return parts.concat('Spend data is still loading.').join(' ');
      if (!s.available) {
        parts.push(`Cost data unavailable: ${s.note ?? 'Cost Explorer could not be read.'}`);
        return parts.join(' ');
      }
      parts.push(
        `Month to date ${usd(s.monthToDateUsd)} (day ${s.daysElapsed} of ${s.daysInMonth}).`,
        `Projected month-end ${usd(s.projectedMonthUsd)}${s.lastMonthUsd > 0 ? ` (${mom >= 0 ? '+' : ''}${mom.toFixed(0)}% vs last month ${usd(s.lastMonthUsd)})` : ''}.`,
      );
      if (cap && monthBudget > 0) {
        parts.push(
          `${overBudget ? 'Over budget' : 'On track'}: ${usd(projected)} projected against a ${usd(monthBudget)} budget (daily cap ${usd(cap.dailyCapUsd)}).`,
        );
      }
      const top = s.byService.slice(0, 5).map((x) => `${x.service} ${usd(x.amountUsd)}`);
      if (top.length) parts.push(`Top services: ${top.join(', ')}.`);
      if (risks) {
        parts.push(
          risks.totalMonthlySavingsUsd > 0
            ? `Cost risks: ${risks.risks.length} issue${risks.risks.length === 1 ? '' : 's'}, about ${usd0(risks.totalMonthlySavingsUsd)} per month recoverable.`
            : 'Cost risks: no obvious waste detected.',
        );
      }
      return parts.join(' ');
    };
    return () => {
      const ww = window as unknown as { getJarvisSummary?: () => string };
      if (ww.getJarvisSummary) delete ww.getJarvisSummary;
    };
  }, [s, risks, cap, monthBudget, projected, overBudget, mom]);

  return (
    <div>
      <TldrBar
        tab="Cost & Spend"
        ready={!loading && !!s}
        data={{
          monthToDateUsd: s?.monthToDateUsd,
          projectedMonthUsd: s?.projectedMonthUsd,
          lastMonthUsd: s?.lastMonthUsd,
          topServices: s?.byService?.slice(0, 5),
          recoverableWasteUsdPerMo: risks?.totalMonthlySavingsUsd,
          riskCount: risks?.risks?.length,
          dailyCapUsd: cap?.dailyCapUsd,
          overBudget,
        }}
      />
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Cost &amp; Spend</h1>
          <p class="text-body-sm text-secondary mt-1">
            Live AWS spend, month-end projection, and automated waste detection
          </p>
        </div>
        {s?.generatedAt && (
          <span class="text-caption text-muted">
            updated {new Date(s.generatedAt).toLocaleString()}
          </span>
        )}
      </div>

      {/* Permission / availability banner */}
      {s && !s.available && (
        <div class="bg-warning/10 border border-warning/30 rounded-xl p-4 mb-6">
          <p class="text-body-sm text-primary font-medium mb-1">Cost data unavailable</p>
          <p class="text-body-sm text-secondary">{s.note ?? 'Cost Explorer could not be read.'}</p>
        </div>
      )}

      {/* Headline stats */}
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        {loading
          ? Array.from({ length: 4 }).map((_, i) => (
              <div key={i} class="bg-surface border border-border rounded-xl p-5">
                <Skeleton height="12px" width="60%" class="mb-3" />
                <Skeleton height="28px" width="40%" />
              </div>
            ))
          : stats.map((st) => (
              <div key={st.label} class="bg-surface border border-border rounded-xl p-5">
                <p class="text-caption text-muted uppercase tracking-wider mb-1">{st.label}</p>
                <p
                  class={`text-heading-lg font-bold ${st.danger ? 'text-danger' : st.good ? 'text-success' : 'text-primary'}`}
                >
                  {st.value}
                </p>
                {st.sub && <p class="text-caption text-muted mt-1">{st.sub}</p>}
              </div>
            ))}
      </div>

      {/* Budget callout: projection vs (daily cap x days in month) */}
      {cap && s?.available && monthBudget > 0 && (
        <div
          class={`rounded-xl p-5 mb-8 border ${overBudget ? 'bg-danger/5 border-danger/30' : 'bg-primary/5 border-primary/20'}`}
        >
          <p class="text-body-sm text-secondary">
            <span class={`font-semibold ${overBudget ? 'text-danger' : 'text-primary'}`}>
              {overBudget ? 'Over budget:' : 'On track:'}
            </span>{' '}
            Projected {usd(projected)} this month against a budget of {usd(monthBudget)} (daily cap{' '}
            {usd(cap.dailyCapUsd)} × {s.daysInMonth} days
            {cap.source === 'runtime-config' ? ', custom' : ', default'}).
            {overBudget
              ? ` That is ${usd(projected - monthBudget)} over. Check the cost risks below.`
              : ''}
          </p>
        </div>
      )}

      {/* Spending cap — requires cost:write (cost-cap edits + AWS budget sync). */}
      {canEditCap && (
        <div class="bg-surface border border-border rounded-xl p-5 mb-8">
          <div class="flex items-start justify-between gap-4 flex-wrap">
            <div class="min-w-0">
              <h2 class="text-heading-sm font-semibold inline-flex items-center gap-1.5">
                Spending cap
                <InfoTooltip term="cap" />
              </h2>
              <p class="text-body-sm text-secondary mt-1">
                The daily cap hard-stops AI (Bedrock) spend in-app. Saving it also syncs your AWS
                monthly Budget (cap × ~30.4) so AWS alerts at 80%, 100%, and forecast.
                {cap ? ` Current: $${cap.dailyCapUsd}/day (${cap.source === 'runtime-config' ? 'custom' : 'default'}).` : ''}
              </p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <div class="flex items-center gap-1 px-2 py-1.5 rounded-lg border border-border">
                <span class="text-body-sm text-muted">$</span>
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={capInput}
                  onInput={(e) => setCapInput((e.target as HTMLInputElement).value)}
                  class="w-24 bg-transparent text-body-sm text-primary outline-none"
                  placeholder="daily"
                />
                <span class="text-caption text-muted">/day</span>
              </div>
              <button
                onClick={saveCap}
                disabled={capBusy}
                class="px-3 py-2 text-body-sm rounded-lg font-medium bg-primary/10 text-primary hover:bg-primary/20 disabled:opacity-50 transition-colors"
              >
                {capBusy ? 'Saving...' : 'Save cap'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Proactive alerts — the daily cost-watch flag is a runtime-config write,
          so it requires config:write. */}
      {canManageWatch && (
        <div class="bg-surface border border-border rounded-xl p-5 mb-8">
          <div class="flex items-start justify-between gap-4 flex-wrap">
            <div class="min-w-0">
              <h2 class="text-heading-sm font-semibold">Proactive alerts</h2>
              <p class="text-body-sm text-secondary mt-1">
                AWS Budget and Cost Anomaly Detection email you daily. The in-app daily watch also
                alerts when recoverable waste jumps (new costly resources) or projection exceeds budget.
              </p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <button
                onClick={runCheckNow}
                disabled={watchBusy}
                class="px-3 py-2 text-body-sm rounded-lg border border-border text-secondary hover:bg-surface-hover disabled:opacity-50 transition-colors"
              >
                Run check now
              </button>
              <Toggle
                checked={!!watchEnabled}
                busy={watchBusy}
                disabled={watchEnabled === null}
                ariaLabel={watchEnabled ? 'Daily cost watch on' : 'Daily cost watch off'}
                onChange={() => toggleWatch()}
              >
                <span class="text-body-sm font-medium text-secondary whitespace-nowrap">
                  {watchEnabled === null ? 'Daily watch …' : watchEnabled ? 'Daily watch on' : 'Daily watch off'}
                </span>
              </Toggle>
            </div>
          </div>
        </div>
      )}

      {/* Daily spend trend */}
      {s?.available && s.daily.length > 1 && (
        <div class="bg-surface border border-border rounded-xl p-5 mb-8">
          <h2 class="text-heading-sm font-semibold mb-4">Daily spend (last 30 days)</h2>
          <BarChart
            data={s.daily.map((d) => ({ label: d.date, value: d.amountUsd }))}
            formatValue={(v) => usd(v)}
          />
        </div>
      )}

      {/* By-service breakdown */}
      {s?.available && s.byService.length > 0 && (
        <div class="bg-surface border border-border rounded-xl p-5 mb-8">
          <h2 class="text-heading-sm font-semibold mb-4">Where the money goes (month to date)</h2>
          <div class="space-y-2.5">
            {s.byService.slice(0, 14).map((svc) => {
              const pct = maxService > 0 ? (svc.amountUsd / maxService) * 100 : 0;
              const share = s.monthToDateUsd > 0 ? (svc.amountUsd / s.monthToDateUsd) * 100 : 0;
              return (
                <div key={svc.service} class="flex items-center gap-3">
                  <div class="w-44 shrink-0 text-body-sm text-secondary truncate" title={svc.service}>
                    {svc.service}
                  </div>
                  <div class="flex-1 h-5 bg-bg-elevated rounded overflow-hidden">
                    <div
                      class="h-full bg-primary/70 rounded transition-all"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div class="w-28 shrink-0 text-right text-body-sm font-mono text-primary">
                    {usd(svc.amountUsd)}
                  </div>
                  <div class="w-12 shrink-0 text-right text-caption text-muted">{share.toFixed(0)}%</div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Cost risks / waste detection */}
      <div class="bg-surface border border-border rounded-xl overflow-hidden">
        <div class="px-5 py-4 border-b border-border flex items-center justify-between">
          <h2 class="text-heading-sm font-semibold">Cost risks</h2>
          {risks && (
            <span class="text-caption text-muted">
              {risks.totalMonthlySavingsUsd > 0
                ? `~${usd0(risks.totalMonthlySavingsUsd)}/mo recoverable`
                : 'no obvious waste'}
              {risks.regionsScanned.length > 0 ? ` · ${risks.regionsScanned.join(', ')}` : ''}
            </span>
          )}
        </div>
        <div class="divide-y divide-border">
          {risksLoading ? (
            <div class="p-5 space-y-3">
              <Skeleton height="16px" width="40%" />
              <Skeleton height="16px" width="70%" />
            </div>
          ) : !risks || risks.risks.length === 0 ? (
            <div class="p-8 text-center text-body-sm text-muted">
              No wasteful resources detected in the scanned regions.
            </div>
          ) : (
            risks.risks.map((r) => {
              const sev = SEV_STYLE[r.severity];
              return (
                <div key={r.id} class="p-5">
                  <div class="flex items-start justify-between gap-4">
                    <div class="flex items-start gap-3 min-w-0">
                      <span class={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${sev.dot}`} />
                      <div class="min-w-0">
                        <div class="flex items-center gap-2 flex-wrap">
                          <span class="text-body font-semibold text-primary">{r.title}</span>
                          <span class={`text-overline uppercase tracking-wider px-1.5 py-0.5 rounded ${sev.chip}`}>
                            {sev.label}
                          </span>
                          <span class="text-caption text-muted">{r.region}</span>
                        </div>
                        <p class="text-body-sm text-secondary mt-1">{r.detail}</p>
                        {r.resourceIds.length > 0 && (
                          <p class="text-caption text-muted font-mono mt-2 break-all">
                            {r.resourceIds.slice(0, 6).join('  ')}
                            {r.resourceIds.length > 6 ? `  +${r.resourceIds.length - 6} more` : ''}
                          </p>
                        )}
                      </div>
                    </div>
                    <div class="text-right shrink-0">
                      <p class="text-body font-bold text-success">{usd(r.estMonthlySavingsUsd)}<span class="text-caption text-muted font-normal">/mo</span></p>
                      <p class="text-caption text-muted">of {usd(r.estMonthlyUsd)} now</p>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      <p class="text-caption text-muted mt-4">
        Spend figures are live from AWS Cost Explorer. Risk dollar amounts use public list prices and
        are approximate, meant to rank waste rather than reconcile the invoice exactly.
      </p>
    </div>
  );
}

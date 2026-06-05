import { useState, useEffect } from 'preact/hooks';
import {
  api,
  type ComplianceSummary,
  type FrameworkResult,
  type EvaluatedControl,
  type ControlEvidence,
  type ControlStatus,
  type ControlAnalysis,
  type ComplianceFrameworkId,
} from '../lib/api';
import { Badge } from '../components/Badge';
import { Skeleton } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { toast } from '../components/Toast';

// ── Status → presentation ────────────────────────────────────────────
// met=green, partial=amber, gap=red, unknown=grey, manual=blue (needs
// human attestation; deliberately not counted as a pass or a fail).
const STATUS_BADGE: Record<ControlStatus, 'success' | 'warning' | 'danger' | 'muted' | 'info'> = {
  met: 'success',
  partial: 'warning',
  gap: 'danger',
  unknown: 'muted',
  manual: 'info',
};
const STATUS_LABEL: Record<ControlStatus, string> = {
  met: 'Met',
  partial: 'Partial',
  gap: 'Gap',
  unknown: 'Unknown',
  manual: 'Manual',
};
const STATUS_BAR: Record<ControlStatus, string> = {
  met: 'bg-success',
  partial: 'bg-warning',
  gap: 'bg-danger',
  unknown: 'bg-gray-300 dark:bg-gray-600',
  manual: 'bg-primary',
};

// Evidence card dot, mirroring the Security Posture colour scale.
const EVIDENCE_DOT: Record<ControlEvidence['status'], string> = {
  ok: 'bg-success',
  warn: 'bg-warning',
  crit: 'bg-danger',
  unknown: 'bg-gray-300 dark:bg-gray-600',
};

const COUNT_ORDER: ControlStatus[] = ['gap', 'partial', 'met', 'unknown', 'manual'];

type AnalysisState =
  | { kind: 'loading' }
  | { kind: 'done'; data: ControlAnalysis }
  | { kind: 'error'; message: string };

function scoreColor(score: number): string {
  if (score >= 80) return 'text-success';
  if (score >= 50) return 'text-warning';
  return 'text-danger';
}

function ScoreHeader({ fw }: { fw: FrameworkResult }) {
  const total = COUNT_ORDER.reduce((s, k) => s + fw.counts[k], 0);
  return (
    <div class="bg-surface border border-border rounded-xl p-5 mb-6">
      <div class="flex items-start gap-6 flex-wrap">
        <div class="shrink-0">
          <div class={`text-display-md font-bold leading-none ${scoreColor(fw.score)}`}>{fw.score}%</div>
          <p class="text-caption text-muted mt-1">
            {fw.gradedCount} verifiable control{fw.gradedCount === 1 ? '' : 's'} scored
          </p>
        </div>
        <div class="min-w-0 flex-1">
          <p class="text-body-sm text-secondary mb-3">{fw.description}</p>
          {/* Stacked status bar across all controls */}
          <div class="flex h-2.5 w-full overflow-hidden rounded-full bg-surface-elevated" aria-hidden="true">
            {COUNT_ORDER.map((k) =>
              fw.counts[k] > 0 ? (
                <div
                  key={k}
                  class={STATUS_BAR[k]}
                  style={{ width: `${(fw.counts[k] / Math.max(total, 1)) * 100}%` }}
                  title={`${STATUS_LABEL[k]}: ${fw.counts[k]}`}
                />
              ) : null,
            )}
          </div>
          <div class="flex gap-3 flex-wrap mt-3">
            {COUNT_ORDER.map((k) => (
              <span key={k} class="inline-flex items-center gap-1.5 text-caption text-secondary">
                <span class={`h-2 w-2 rounded-full ${STATUS_BAR[k]}`} />
                {STATUS_LABEL[k]} <span class="font-mono text-muted">{fw.counts[k]}</span>
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

function EvidenceChips({ evidence }: { evidence: ControlEvidence[] }) {
  if (evidence.length === 0) return null;
  return (
    <div class="flex flex-wrap gap-1.5 mt-2">
      {evidence.map((e) => (
        <span
          key={e.id}
          class="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface-elevated px-2 py-0.5 text-caption text-secondary"
          title={e.detail}
        >
          <span class={`h-1.5 w-1.5 rounded-full ${EVIDENCE_DOT[e.status]}`} />
          {e.label}
        </span>
      ))}
    </div>
  );
}

function AnalysisPanel({ data }: { data: ControlAnalysis }) {
  const Section = ({ title, items }: { title: string; items: string[] }) =>
    items.length === 0 ? null : (
      <div class="mt-3">
        <p class="text-overline text-muted uppercase tracking-wider mb-1">{title}</p>
        <ul class="list-disc pl-5 space-y-1">
          {items.map((it, i) => (
            <li key={i} class="text-body-sm text-secondary">{it}</li>
          ))}
        </ul>
      </div>
    );

  return (
    <div class="mt-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
      <div class="flex items-center gap-2 mb-2">
        <Badge variant="info">AI analysis</Badge>
        {data.edition && <span class="text-caption text-muted">{data.edition}</span>}
      </div>
      {data.requirement && (
        <div class="mb-2">
          <p class="text-overline text-muted uppercase tracking-wider mb-1">What the standard requires</p>
          <p class="text-body-sm text-secondary">{data.requirement}</p>
        </div>
      )}
      {data.currentState && (
        <div class="mb-1">
          <p class="text-overline text-muted uppercase tracking-wider mb-1">Your current state</p>
          <p class="text-body-sm text-secondary">{data.currentState}</p>
        </div>
      )}
      <Section title="Gaps" items={data.gaps} />
      <Section title="Remediation" items={data.remediation} />
      <Section title="References" items={data.references} />
      <p class="text-caption text-muted mt-3">
        Generated by {data.modelId}. Decision support, not a certification or legal advice.
      </p>
    </div>
  );
}

function ControlRow({
  control,
  analysis,
  onAnalyze,
}: {
  control: EvaluatedControl;
  analysis: AnalysisState | undefined;
  onAnalyze: (id: string) => void;
}) {
  return (
    <div class="bg-surface border border-border rounded-xl p-4">
      <div class="flex items-start gap-3">
        <div class="min-w-0 flex-1">
          <div class="flex items-center gap-2 flex-wrap">
            <Badge variant={STATUS_BADGE[control.status]}>{STATUS_LABEL[control.status]}</Badge>
            <span class="text-caption font-mono text-muted">{control.ref}</span>
            <span class="text-body-sm text-primary font-medium">{control.title}</span>
          </div>
          <p class="text-caption text-muted mt-1">{control.intent}</p>
          <EvidenceChips evidence={control.evidence} />
          {control.status !== 'met' && (
            <p class="text-caption text-secondary mt-2">
              <span class="text-muted">Fix:</span> {control.quickFix}
            </p>
          )}
        </div>
        <button
          onClick={() => onAnalyze(control.id)}
          disabled={analysis?.kind === 'loading'}
          class="shrink-0 text-caption font-medium px-3 py-1.5 rounded-lg border border-border text-secondary hover:text-primary hover:bg-surface-hover transition-colors disabled:opacity-50"
          title="Pull the latest SOC 2 / HIPAA guidance for this control and assess your setup"
        >
          {analysis?.kind === 'loading' ? 'Analyzing…' : 'Latest guidance'}
        </button>
      </div>
      {analysis?.kind === 'done' && <AnalysisPanel data={analysis.data} />}
      {analysis?.kind === 'error' && (
        <p class="text-caption text-danger mt-2">{analysis.message}</p>
      )}
    </div>
  );
}

function FrameworkPanel({
  fw,
  analyses,
  onAnalyze,
}: {
  fw: FrameworkResult;
  analyses: Record<string, AnalysisState>;
  onAnalyze: (id: string) => void;
}) {
  // Group controls by category, preserving catalog order.
  const groups: { category: string; controls: EvaluatedControl[] }[] = [];
  for (const ctl of fw.controls) {
    let g = groups.find((x) => x.category === ctl.category);
    if (!g) {
      g = { category: ctl.category, controls: [] };
      groups.push(g);
    }
    g.controls.push(ctl);
  }

  return (
    <div>
      <ScoreHeader fw={fw} />
      <div class="space-y-6">
        {groups.map((g) => (
          <div key={g.category}>
            <p class="text-overline text-muted uppercase tracking-wider mb-2">{g.category}</p>
            <div class="space-y-3">
              {g.controls.map((ctl) => (
                <ControlRow
                  key={ctl.id}
                  control={ctl}
                  analysis={analyses[ctl.id]}
                  onAnalyze={onAnalyze}
                />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Compliance() {
  const [summary, setSummary] = useState<ComplianceSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState<ComplianceFrameworkId>('soc2');
  const [analyses, setAnalyses] = useState<Record<string, AnalysisState>>({});

  function load(signal?: AbortSignal) {
    setLoading(true);
    setError(null);
    api.compliance
      .summary(signal)
      .then((d) => setSummary(d))
      .catch((err) => {
        if (signal?.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load compliance posture');
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  }

  useEffect(() => {
    const ctrl = new AbortController();
    load(ctrl.signal);
    return () => ctrl.abort();
  }, []);

  async function onAnalyze(controlId: string) {
    setAnalyses((prev) => ({ ...prev, [controlId]: { kind: 'loading' } }));
    try {
      const data = await api.compliance.analyze(controlId);
      setAnalyses((prev) => ({ ...prev, [controlId]: { kind: 'done', data } }));
    } catch (e) {
      const message = e instanceof Error ? e.message : 'Analysis failed';
      setAnalyses((prev) => ({ ...prev, [controlId]: { kind: 'error', message } }));
      toast(`Analysis failed: ${message}`, 'error');
    }
  }

  const activeFw = summary?.frameworks.find((f) => f.id === active) ?? summary?.frameworks[0];

  return (
    <div>
      <div class="mb-6 flex items-start justify-between gap-4 flex-wrap">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Compliance</h1>
          <p class="text-body-sm text-secondary mt-1 max-w-2xl">
            SOC 2 and HIPAA control coverage scored against your live AWS posture, so you can see
            your gaps at any time. Use “Latest guidance” on any control to pull the current
            requirement and a remediation plan for your setup.
          </p>
        </div>
        <button
          onClick={() => load()}
          disabled={loading}
          class="shrink-0 text-caption font-medium px-3 py-1.5 rounded-lg border border-border text-secondary hover:text-primary hover:bg-surface-hover transition-colors disabled:opacity-50"
        >
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {summary?.disclaimer && (
        <div class="mb-6 rounded-lg border border-border bg-surface-elevated px-4 py-2.5">
          <p class="text-caption text-muted">{summary.disclaimer}</p>
        </div>
      )}

      <div class="border-b border-border mb-6" role="tablist" aria-label="Compliance frameworks">
        <div class="flex gap-1 -mb-px overflow-x-auto">
          {(summary?.frameworks ?? []).map((fw) => {
            const isActive = fw.id === active;
            return (
              <button
                key={fw.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => setActive(fw.id)}
                class={`px-4 py-2.5 text-body-sm font-medium border-b-2 transition-colors duration-fast whitespace-nowrap
                  ${isActive ? 'border-primary text-primary' : 'border-transparent text-secondary hover:text-primary'}`}
              >
                {fw.label} <span class="text-caption font-mono text-muted">{fw.score}%</span>
              </button>
            );
          })}
        </div>
      </div>

      {loading && !summary ? (
        <div class="space-y-3">
          <Skeleton height="120px" width="100%" />
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} height="96px" width="100%" />
          ))}
        </div>
      ) : error ? (
        <div class="bg-surface border border-border rounded-xl p-5">
          <div class="flex items-center gap-2 mb-1">
            <span class="h-2.5 w-2.5 rounded-full bg-danger" aria-hidden="true" />
            <span class="text-body-sm text-primary font-medium">Could not load compliance posture</span>
          </div>
          <p class="text-caption text-muted">{error}</p>
        </div>
      ) : activeFw ? (
        <FrameworkPanel fw={activeFw} analyses={analyses} onAnalyze={onAnalyze} />
      ) : (
        <EmptyState
          title="No compliance data"
          description="The backend returned no frameworks. Try refreshing."
        />
      )}
    </div>
  );
}

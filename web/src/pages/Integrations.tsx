import { useState, useEffect } from 'preact/hooks';
import { api, type IntegrationRow, type PostureCard } from '../lib/api';
import { Badge } from '../components/Badge';
import { Skeleton } from '../components/Skeleton';

// Webhook health pill colors, mirroring the posture dot scheme.
const HEALTH_DOT: Record<IntegrationRow['webhook']['status'], string> = {
  healthy: 'bg-success',
  degraded: 'bg-warning',
  down: 'bg-danger',
  unknown: 'bg-gray-300 dark:bg-gray-600',
};

const HEALTH_BADGE: Record<IntegrationRow['webhook']['status'], { variant: 'success' | 'warning' | 'danger' | 'muted'; label: string }> = {
  healthy: { variant: 'success', label: 'Healthy' },
  degraded: { variant: 'warning', label: 'Degraded' },
  down: { variant: 'danger', label: 'Down' },
  unknown: { variant: 'muted', label: 'Unknown' },
};

// Reuse the posture status -> dot/badge mapping for the secrets posture card.
const POSTURE_DOT: Record<PostureCard['status'], string> = {
  ok: 'bg-success',
  warn: 'bg-warning',
  crit: 'bg-danger',
  unknown: 'bg-gray-300 dark:bg-gray-600',
};

const POSTURE_BADGE: Record<PostureCard['status'], { variant: 'success' | 'warning' | 'danger' | 'muted'; label: string }> = {
  ok: { variant: 'success', label: 'OK' },
  warn: { variant: 'warning', label: 'Warn' },
  crit: { variant: 'danger', label: 'Critical' },
  unknown: { variant: 'muted', label: 'Unknown' },
};

function WebhookPill({ webhook }: { webhook: IntegrationRow['webhook'] }) {
  const badge = HEALTH_BADGE[webhook.status] ?? HEALTH_BADGE.unknown;
  return (
    <span class="inline-flex items-center gap-1.5" title={webhook.detail}>
      <span class={`h-2 w-2 rounded-full ${HEALTH_DOT[webhook.status] ?? HEALTH_DOT.unknown}`} aria-hidden="true" />
      <Badge variant={badge.variant}>{badge.label}</Badge>
      {typeof webhook.pendingUpdates === 'number' && webhook.pendingUpdates > 0 && (
        <span class="text-overline text-muted">{webhook.pendingUpdates} pending</span>
      )}
    </span>
  );
}

export function Integrations() {
  const [integrations, setIntegrations] = useState<IntegrationRow[]>([]);
  const [secrets, setSecrets] = useState<PostureCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [secretsLoading, setSecretsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ac = new AbortController();
    api.integrations.list(ac.signal)
      .then((d) => setIntegrations(d.integrations ?? []))
      .catch((err) => {
        if (ac.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load integrations');
      })
      .finally(() => { if (!ac.signal.aborted) setLoading(false); });

    api.integrations.secretsPosture(ac.signal)
      .then((d) => setSecrets(d.cards ?? []))
      .catch(() => { /* secrets posture fails soft on the backend */ })
      .finally(() => { if (!ac.signal.aborted) setSecretsLoading(false); });

    return () => ac.abort();
  }, []);

  const riskyCount = integrations.filter((i) => i.softBypass).length;

  return (
    <div>
      <div class="mb-6">
        <h1 class="text-display-sm text-primary font-bold">Integrations</h1>
        <p class="text-body-sm text-secondary mt-1">
          Per-agent inbound surfaces, webhook verification posture, and live webhook health.
          {!loading && riskyCount > 0 && ` ${riskyCount} surface${riskyCount > 1 ? 's' : ''} verify inbound webhooks with a soft bypass.`}
        </p>
      </div>

      <section class="mb-8">
        <h2 class="text-heading-sm font-semibold text-secondary mb-4 uppercase tracking-wider">Agent integrations</h2>
        {loading ? (
          <div class="space-y-2">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} height="48px" width="100%" />
            ))}
          </div>
        ) : error ? (
          <div class="bg-surface border border-border rounded-xl p-5">
            <div class="flex items-center gap-2 mb-1">
              <span class="h-2.5 w-2.5 rounded-full bg-danger" aria-hidden="true" />
              <span class="text-body-sm text-primary font-medium">Could not load integrations</span>
            </div>
            <p class="text-caption text-muted">{error}</p>
          </div>
        ) : integrations.length === 0 ? (
          <div class="bg-surface border border-border rounded-xl p-5 text-body-sm text-muted">
            No agent integrations reported.
          </div>
        ) : (
          <div class="bg-surface border border-border rounded-xl overflow-hidden">
            <table class="w-full text-body-sm">
              <thead>
                <tr class="border-b border-border text-left text-caption text-muted uppercase tracking-wider">
                  <th class="px-4 py-2 font-medium">Agent</th>
                  <th class="px-4 py-2 font-medium">Surface</th>
                  <th class="px-4 py-2 font-medium">Verification</th>
                  <th class="px-4 py-2 font-medium">Webhook</th>
                </tr>
              </thead>
              <tbody>
                {integrations.map((row) => (
                  <tr key={`${row.agentId}-${row.surface}`} class="border-b border-border last:border-0">
                    <td class="px-4 py-2.5">
                      <div class="text-primary font-medium">{row.displayName}</div>
                      <div class="text-overline text-muted font-mono">{row.agentId}</div>
                    </td>
                    <td class="px-4 py-2.5">
                      <Badge variant="info">{row.surface}</Badge>
                    </td>
                    <td class="px-4 py-2.5">
                      <div class="flex items-center gap-2 flex-wrap">
                        <span class="text-secondary font-mono text-caption">{row.verificationMode}</span>
                        {row.softBypass && (
                          <Badge variant="warning">soft bypass</Badge>
                        )}
                      </div>
                    </td>
                    <td class="px-4 py-2.5">
                      <WebhookPill webhook={row.webhook} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!loading && riskyCount > 0 && (
          <p class="text-caption text-warning mt-3">
            A soft bypass means inbound signature verification fails open. Treat those surfaces as
            unauthenticated until a signing secret is configured.
          </p>
        )}
      </section>

      <section>
        <h2 class="text-heading-sm font-semibold text-secondary mb-4 uppercase tracking-wider">Secrets posture</h2>
        <p class="text-caption text-muted mb-4">
          Metadata only: secret name and last-rotated date. Secret values are never read or shown.
        </p>
        {secretsLoading ? (
          <div class="space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} height="64px" width="100%" />
            ))}
          </div>
        ) : secrets.length === 0 ? (
          <div class="bg-surface border border-border rounded-xl p-5 text-body-sm text-muted">
            No secrets posture reported. The describe calls may be unavailable from this task.
          </div>
        ) : (
          <div class="space-y-3">
            {secrets.map((card) => {
              const badge = POSTURE_BADGE[card.status] ?? POSTURE_BADGE.unknown;
              return (
                <div key={card.id} class="bg-surface border border-border rounded-xl p-4 flex items-start gap-3">
                  <span class={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${POSTURE_DOT[card.status] ?? POSTURE_DOT.unknown}`} aria-hidden="true" />
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center gap-2 flex-wrap">
                      <span class="text-body-sm text-primary font-medium">{card.label}</span>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                      {card.value && (
                        <span class="text-caption font-mono text-secondary truncate">{card.value}</span>
                      )}
                    </div>
                    <p class="text-caption text-muted mt-1">{card.detail}</p>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

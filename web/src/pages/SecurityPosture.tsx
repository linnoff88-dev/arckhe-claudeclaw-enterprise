import { useState, useEffect } from 'preact/hooks';
import { api, type PostureCard, type PostureResponse } from '../lib/api';
import { Badge } from '../components/Badge';
import { Skeleton } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { IamCopilot } from '../components/IamCopilot';
import { hasCapability } from '../lib/auth';

// The four read-only posture tabs. Each maps to a GET /api/posture/* endpoint
// that returns { cards: PostureCard[] } with an identical shape, so they all
// render through the same card list below.
type TabId = 'network' | 'security' | 'iam' | 'observability';

interface TabDef {
  id: TabId;
  label: string;
  fetch: (signal?: AbortSignal) => Promise<PostureResponse>;
}

const TABS: TabDef[] = [
  { id: 'network', label: 'Network & WAF', fetch: (s) => api.posture.network(s) },
  { id: 'security', label: 'Encryption & Secrets', fetch: (s) => api.posture.security(s) },
  { id: 'iam', label: 'IAM', fetch: (s) => api.posture.iam(s) },
  { id: 'observability', label: 'Observability', fetch: (s) => api.posture.observability(s) },
];

// Map a posture status to its dot color and a matching badge variant. 'unknown'
// is a grey/neutral signal: the backend could not determine the state (for
// example a describe call was denied) and degraded gracefully.
const DOT_COLOR: Record<PostureCard['status'], string> = {
  ok: 'bg-success',
  warn: 'bg-warning',
  crit: 'bg-danger',
  unknown: 'bg-gray-300 dark:bg-gray-600',
};

const BADGE_VARIANT: Record<PostureCard['status'], 'success' | 'warning' | 'danger' | 'muted'> = {
  ok: 'success',
  warn: 'warning',
  crit: 'danger',
  unknown: 'muted',
};

const STATUS_LABEL: Record<PostureCard['status'], string> = {
  ok: 'OK',
  warn: 'Warn',
  crit: 'Critical',
  unknown: 'Unknown',
};

function PostureCardRow({ card }: { card: PostureCard }) {
  return (
    <div class="bg-surface border border-border rounded-xl p-4 flex items-start gap-3">
      <span class={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${DOT_COLOR[card.status]}`} aria-hidden="true" />
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-2 flex-wrap">
          <span class="text-body-sm text-primary font-medium">{card.label}</span>
          <Badge variant={BADGE_VARIANT[card.status]}>{STATUS_LABEL[card.status]}</Badge>
          {card.value && (
            <span class="text-caption font-mono text-secondary truncate">{card.value}</span>
          )}
        </div>
        <p class="text-caption text-muted mt-1">{card.detail}</p>
      </div>
    </div>
  );
}

function TabPanel({ tab }: { tab: TabDef }) {
  const [cards, setCards] = useState<PostureCard[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    tab.fetch(ctrl.signal)
      .then((d) => setCards(d.cards ?? []))
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Failed to load posture');
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [tab.id]);

  if (loading) {
    return (
      <div class="space-y-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} height="64px" width="100%" />
        ))}
      </div>
    );
  }

  if (error) {
    return (
      <div class="bg-surface border border-border rounded-xl p-5">
        <div class="flex items-center gap-2 mb-1">
          <span class="h-2.5 w-2.5 rounded-full bg-danger" aria-hidden="true" />
          <span class="text-body-sm text-primary font-medium">Could not load posture</span>
        </div>
        <p class="text-caption text-muted">{error}</p>
      </div>
    );
  }

  if (cards.length === 0) {
    return (
      <EmptyState
        title="No posture checks reported"
        description="This area returned no status cards. The backend may not have any resources to inspect yet."
      />
    );
  }

  return (
    <div class="space-y-3">
      {cards.map((card) => (
        <PostureCardRow key={card.id} card={card} />
      ))}
    </div>
  );
}

export function SecurityPosture() {
  const [active, setActive] = useState<TabId>('network');
  const activeTab = TABS.find((t) => t.id === active) ?? TABS[0];

  return (
    <div>
      <div class="mb-6">
        <h1 class="text-display-sm text-primary font-bold">Security Posture</h1>
        <p class="text-body-sm text-secondary mt-1">
          Read-only view of AWS network, encryption, IAM, and observability posture.
          Cards refresh from live describe APIs and degrade to grey when a check cannot be read.
        </p>
      </div>

      <div class="border-b border-border mb-6" role="tablist" aria-label="Security posture areas">
        <div class="flex gap-1 -mb-px overflow-x-auto">
          {TABS.map((tab) => {
            const isActive = tab.id === active;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={isActive}
                onClick={() => setActive(tab.id)}
                class={`px-4 py-2.5 text-body-sm font-medium border-b-2 transition-colors duration-fast whitespace-nowrap
                  ${isActive
                    ? 'border-primary text-primary'
                    : 'border-transparent text-secondary hover:text-primary'}`}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      <section role="tabpanel" aria-label={activeTab.label}>
        <TabPanel tab={activeTab} />
        {/* The IAM copilot drafts AND can apply IAM policies + arms the
            iam/apply_enabled config — a security mutation. Old gate was admin;
            security:write is admin/owner-only, so the same principals pass
            (equivalent, never wider). The backend re-checks every apply. */}
        {active === 'iam' && hasCapability('security:write') && <IamCopilot />}
      </section>
    </div>
  );
}

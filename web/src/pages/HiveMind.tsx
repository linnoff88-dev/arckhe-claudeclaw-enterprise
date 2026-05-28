import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { EmptyState } from '../components/EmptyState';
import { EmptyNetwork } from '../components/Icons';
import { Skeleton } from '../components/Skeleton';
import { Badge } from '../components/Badge';

interface HiveNote {
  PK?: string;
  SK?: string;
  content?: string;
  from?: string;
  to?: string;
  category?: string;
  createdAt?: string;
  [k: string]: unknown;
}

export function HiveMind() {
  const [notes, setNotes] = useState<HiveNote[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get<{ notes: HiveNote[] }>('/hive?limit=50')
      .then((d) => setNotes(d.notes))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  return (
    <div>
      <div class="mb-6">
        <h1 class="text-display-sm text-primary font-bold">Hive Mind</h1>
        <p class="text-body-sm text-secondary mt-1">Cross-agent knowledge sharing</p>
      </div>

      {loading ? (
        <div class="space-y-3">
          {Array.from({ length: 5 }).map((_, i) => (
            <div key={i} class="bg-surface border border-border rounded-xl p-5">
              <Skeleton height="14px" width="40%" class="mb-2" />
              <Skeleton height="40px" />
            </div>
          ))}
        </div>
      ) : notes.length === 0 ? (
        <EmptyState icon={<EmptyNetwork />} title="No hive entries" description="Agents share knowledge here through inter-agent communication." />
      ) : (
        <div class="space-y-3">
          {notes.map((n, i) => (
            <div key={i} class="bg-surface border border-border rounded-xl p-5">
              <div class="flex items-center gap-2 mb-2 flex-wrap">
                {n.from && <Badge variant="info">from: {n.from}</Badge>}
                {n.to && <Badge variant="success">to: {n.to}</Badge>}
                {n.category && <Badge variant="default">{n.category}</Badge>}
                {n.createdAt && <span class="text-caption text-muted ml-auto">{new Date(n.createdAt).toLocaleString()}</span>}
              </div>
              <pre class="text-body-sm text-primary whitespace-pre-wrap font-sans break-words">{n.content ?? JSON.stringify(n, null, 2)}</pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

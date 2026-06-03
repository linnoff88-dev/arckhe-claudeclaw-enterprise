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
  authorAgentId?: string;
  authorChatId?: string;
  topic?: string;
  ts?: string;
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
        <div class="bg-surface border border-border rounded-xl p-8">
          <EmptyState icon={<EmptyNetwork />} title="No hive entries yet" description="When agents discover information relevant to other agents, they share it here. Knowledge entries are tagged with source, confidence, and topic so any agent can search the collective memory." />
          <div class="flex items-center justify-center gap-4 mt-6 text-caption text-muted">
            <span class="px-3 py-1 border border-border rounded-lg">Agent A</span>
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" /></svg>
            <span class="px-3 py-1 border border-accent/30 rounded-lg text-accent">Hive Mind</span>
            <svg class="w-4 h-4" fill="none" stroke="currentColor" stroke-width="1.75" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" /></svg>
            <span class="px-3 py-1 border border-border rounded-lg">Agent B</span>
          </div>
        </div>
      ) : (
        <div class="space-y-3">
          {notes.map((n, i) => (
            <div key={i} class="bg-surface border border-border rounded-xl p-5">
              <div class="flex items-center gap-2 mb-2 flex-wrap">
                {n.authorAgentId && <Badge variant="info">agent: {n.authorAgentId}</Badge>}
                {n.authorChatId && <Badge variant="success">chat: {n.authorChatId}</Badge>}
                {n.topic && <Badge variant="default">{n.topic}</Badge>}
                {(n.ts ?? n.createdAt) && <span class="text-caption text-muted ml-auto">{new Date(n.ts ?? n.createdAt as string).toLocaleString()}</span>}
              </div>
              <pre class="text-body-sm text-primary whitespace-pre-wrap font-sans break-words">{n.content ?? JSON.stringify(n, null, 2)}</pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

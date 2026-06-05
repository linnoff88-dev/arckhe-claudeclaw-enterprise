import { useState, useEffect, useRef } from 'preact/hooks';
import { api, clearApiCache, getToken } from '../lib/api';
import { Button } from '../components/Button';
import { Select } from '../components/Select';
import { SkeletonTableRow } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { EmptyBook } from '../components/Icons';
import { ConfirmDialog } from '../components/Modal';
import { toast } from '../components/Toast';
import { KnowledgeModelTest } from '../components/KnowledgeModelTest';

// Mirrors the GET /vectors `docs[]` shape (Doc in src/lib/vectors/store.ts).
interface Doc { docId: string; title?: string; source?: string; chunkCount?: number; createdAt?: string }
interface AgentScope { id: string; displayName: string }
interface Hit { score: number; text: string; docId: string; docTitle: string | null; source: string | null; chunkIndex: number; page?: number | null }

function formatForFile(name: string): 'pdf' | 'docx' | 'markdown' | 'text' {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.md')) return 'markdown';
  return 'text';
}

// ── The transparent ingest pipeline ─────────────────────────────────
type Stage = 'read' | 'upload' | 'extract' | 'chunk' | 'embed' | 'index' | 'done' | 'error';
interface Job {
  id: string;
  name: string;
  stage: Stage;
  chunks?: number;
  embedDone?: number;
  embedTotal?: number;
  error?: string;
}

// Visible steps in the stepper (upload folds into "Read").
const STEPS: { label: string; icon: string }[] = [
  { label: 'Upload', icon: '📤' },
  { label: 'Extract', icon: '🔍' },
  { label: 'Chunk', icon: '✂️' },
  { label: 'Embed', icon: '🧠' },
  { label: 'Index', icon: '🗂️' },
  { label: 'Done', icon: '✨' },
];
function visibleIndex(stage: Stage): number {
  switch (stage) {
    case 'read': case 'upload': return 0;
    case 'extract': return 1;
    case 'chunk': return 2;
    case 'embed': return 3;
    case 'index': return 4;
    case 'done': return 5;
    default: return 0;
  }
}
function progressPct(j: Job): number {
  switch (j.stage) {
    case 'read': return 6;
    case 'upload': return 14;
    case 'extract': return 26;
    case 'chunk': return 40;
    case 'embed': return j.embedTotal ? 40 + Math.round(52 * (j.embedDone ?? 0) / j.embedTotal) : 46;
    case 'index': return 96;
    case 'done': return 100;
    case 'error': return 100;
    default: return 0;
  }
}
function caption(j: Job): string {
  switch (j.stage) {
    case 'read': return 'Reading file…';
    case 'upload': return 'Uploading…';
    case 'extract': return 'Extracting text…';
    case 'chunk': return `Split into ${j.chunks ?? 0} chunks`;
    case 'embed': return `Embedding ${j.embedDone ?? 0}/${j.embedTotal ?? '…'} chunks…`;
    case 'index': return 'Indexing vectors…';
    case 'done': return `Indexed ${j.chunks ?? 0} chunks`;
    case 'error': return j.error ?? 'Failed';
    default: return '';
  }
}

function PipelineCard({ job, onDismiss }: { job: Job; onDismiss: () => void }) {
  const cvi = visibleIndex(job.stage);
  const isError = job.stage === 'error';
  const isDone = job.stage === 'done';
  return (
    <div class={`rounded-xl border p-4 transition-colors page-enter
      ${isError ? 'border-danger/40 bg-danger/5' : isDone ? 'border-success/40 bg-success/5' : 'border-border bg-surface'}`}>
      <div class="flex items-center justify-between gap-3 mb-3">
        <span class="text-body-sm font-medium text-primary truncate">{job.name}</span>
        <div class="flex items-center gap-2 shrink-0">
          <span class={`text-caption font-medium ${isError ? 'text-danger' : isDone ? 'text-success' : 'text-secondary'}`}>{caption(job)}</span>
          {(isDone || isError) && (
            <button onClick={onDismiss} class="text-muted hover:text-primary text-caption" aria-label="Dismiss">✕</button>
          )}
        </div>
      </div>

      {/* Stage stepper */}
      <div class="flex items-center gap-1.5 mb-3">
        {STEPS.map((s, i) => {
          const state = isError ? (i === cvi ? 'error' : i < cvi ? 'done' : 'pending')
            : isDone ? 'done'
            : i < cvi ? 'done' : i === cvi ? 'active' : 'pending';
          return (
            <div key={s.label} class="flex items-center gap-1.5 flex-1 last:flex-none">
              <div
                class={`flex items-center gap-1 px-2 py-1 rounded-lg text-caption font-medium whitespace-nowrap transition-colors
                  ${state === 'done' ? 'bg-success/10 text-success'
                    : state === 'active' ? 'bg-primary/10 text-primary animate-pulse'
                    : state === 'error' ? 'bg-danger/10 text-danger'
                    : 'bg-bg-elevated text-muted'}`}
              >
                <span aria-hidden="true">{state === 'done' ? '✓' : s.icon}</span>
                <span class="hidden sm:inline">{s.label}</span>
              </div>
              {i < STEPS.length - 1 && (
                <div class={`h-px flex-1 ${i < cvi || isDone ? 'bg-success/40' : 'bg-border'}`} />
              )}
            </div>
          );
        })}
      </div>

      {/* Progress bar */}
      <div class="h-2 rounded-full bg-bg-elevated overflow-hidden">
        <div
          class={`h-full rounded-full transition-all duration-normal
            ${isError ? 'bg-danger' : isDone ? 'bg-success' : 'bg-gradient-to-r from-claw-500 to-purple-600'}`}
          style={{ width: `${progressPct(job)}%` }}
        />
      </div>
    </div>
  );
}

export function Vectors() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [scope, setScope] = useState('default');
  const [agents, setAgents] = useState<AgentScope[]>([]);
  const [loading, setLoading] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<Doc | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [dragActive, setDragActive] = useState(false);
  const [filter, setFilter] = useState('');
  // Retrieval test
  const [query, setQuery] = useState('');
  const [testing, setTesting] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function load() {
    setLoading(true);
    api.get<{ docs: Doc[] }>(`/vectors?scope=${encodeURIComponent(scope)}`)
      .then((d) => setDocs(d.docs ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }
  useEffect(() => { load(); }, [scope]);
  useEffect(() => {
    api.get<{ agents: AgentScope[] }>('/agents').then((d) => setAgents(d.agents ?? [])).catch(() => {});
  }, []);

  const scopeOptions = [
    { value: 'default', label: 'Default scope' },
    { value: 'shared', label: 'Shared (all agents)' },
    ...agents.map((a) => ({ value: a.id, label: `${a.displayName} (${a.id})` })),
  ];
  const scopeLabel = scopeOptions.find((o) => o.value === scope)?.label ?? scope;

  function patchJob(id: string, patch: Partial<Job>) {
    setJobs((prev) => prev.map((j) => (j.id === id ? { ...j, ...patch } : j)));
  }
  function dismissJob(id: string) {
    setJobs((prev) => prev.filter((j) => j.id !== id));
  }

  async function uploadOne(file: File) {
    const id = `${file.name}-${Date.now()}-${Math.round(performance.now())}`;
    setJobs((prev) => [...prev, { id, name: file.name, stage: 'upload' }]);
    try {
      const format = formatForFile(file.name);
      // 1) Get a presigned URL and PUT the file straight to S3, bypassing the
      //    CloudFront WAF's 8KB request-body cap (which blocks PDFs as base64).
      const { url, key } = await api.post<{ url: string; key: string }>('/vectors/upload-url', { filename: file.name });
      const put = await fetch(url, { method: 'PUT', body: file });
      if (!put.ok) throw new Error(`S3 upload failed (${put.status})`);

      // 2) Ask the backend to ingest from the uploaded key; stream the pipeline.
      const res = await fetch('/api/ingest/stream', {
        method: 'POST',
        headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ s3Key: key, docTitle: file.name, source: 'dashboard-upload', scope, format }),
      });
      if (!res.ok || !res.body) throw new Error(`Ingest failed (${res.status})`);

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finished = false;
      while (!finished) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          const dataLine = part.split('\n').find((l) => l.startsWith('data:'));
          if (!dataLine) continue;
          let ev: { stage: Stage; chunks?: number; done?: number; total?: number; detail?: string };
          try { ev = JSON.parse(dataLine.slice(5).trim()); } catch { continue; }
          if (ev.stage === 'embed') patchJob(id, { stage: 'embed', embedDone: ev.done, embedTotal: ev.total });
          else if (ev.stage === 'chunk') patchJob(id, { stage: 'chunk', chunks: ev.chunks });
          else if (ev.stage === 'index') patchJob(id, { stage: 'index', chunks: ev.chunks });
          else if (ev.stage === 'done') { patchJob(id, { stage: 'done', chunks: ev.chunks }); finished = true; }
          else if (ev.stage === 'error') { patchJob(id, { stage: 'error', error: ev.detail }); finished = true; }
          else patchJob(id, { stage: ev.stage });
        }
      }
      // Refresh the doc list (the stream POST bypasses the api cache, so bust it).
      clearApiCache();
      load();
      // Auto-clear a successful card after a beat so the success state is seen.
      setTimeout(() => dismissJob(id), 4500);
    } catch (err) {
      patchJob(id, { stage: 'error', error: err instanceof Error ? err.message : 'Upload failed' });
    }
  }

  function handleFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    Array.from(files).forEach((f) => void uploadOne(f));
  }

  async function runTest() {
    if (!query.trim()) return;
    setTesting(true);
    setHits(null);
    try {
      const r = await api.post<{ hits: Hit[] }>('/vectors/search', { query: query.trim(), scope, topK: 5 });
      setHits(r.hits ?? []);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Search failed', 'error');
    }
    setTesting(false);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await api.del(`/vectors/${scope}/${deleteTarget.docId}`);
      toast('Document removed', 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Delete failed', 'error');
    }
    setDeleting(false);
    setDeleteTarget(null);
  }

  const totalChunks = docs.reduce((sum, d) => sum + (d.chunkCount ?? 0), 0);
  const filtered = docs.filter((d) => {
    if (!filter) return true;
    const q = filter.toLowerCase();
    return (d.title ?? d.docId).toLowerCase().includes(q) || (d.source ?? '').toLowerCase().includes(q);
  });

  return (
    <div>
      <div class="flex items-start justify-between gap-4 mb-6 flex-wrap">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Knowledge Base</h1>
          <p class="text-body-sm text-secondary mt-1">
            {loading ? 'Documents for RAG retrieval'
              : `${docs.length} document${docs.length === 1 ? '' : 's'} · ${totalChunks} chunk${totalChunks === 1 ? '' : 's'} in ${scopeLabel}`}
          </p>
        </div>
        <div class="flex items-end gap-3">
          <div class="flex flex-col">
            <label class="text-overline text-muted uppercase tracking-wider font-semibold mb-1">Knowledge scope</label>
            <Select value={scope} onChange={setScope} options={scopeOptions} />
          </div>
        </div>
      </div>

      {/* Drag-and-drop upload zone */}
      <div
        onDragOver={(e) => { e.preventDefault(); setDragActive(true); }}
        onDragEnter={(e) => { e.preventDefault(); setDragActive(true); }}
        onDragLeave={(e) => { e.preventDefault(); setDragActive(false); }}
        onDrop={(e) => { e.preventDefault(); setDragActive(false); handleFiles((e as DragEvent).dataTransfer?.files ?? null); }}
        class={`rounded-xl border-2 border-dashed p-6 mb-3 text-center transition-colors
          ${dragActive ? 'border-primary bg-primary/5' : 'border-border bg-surface'}`}
      >
        <p class="text-body-sm text-secondary">
          Drag &amp; drop files here, or{' '}
          <button class="text-primary font-medium hover:underline" onClick={() => fileInputRef.current?.click()}>browse</button>
          {' '}— uploading to <span class="font-medium text-primary">{scopeLabel}</span>
        </p>
        <p class="text-caption text-muted mt-1">.pdf, .docx, .txt, .md · agents search their own scope plus Shared</p>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          class="hidden"
          accept=".pdf,.docx,.txt,.md"
          onChange={(e) => { handleFiles((e.target as HTMLInputElement).files); (e.target as HTMLInputElement).value = ''; }}
        />
      </div>

      {/* Live pipeline cards */}
      {jobs.length > 0 && (
        <div class="space-y-2 mb-6">
          {jobs.map((j) => <PipelineCard key={j.id} job={j} onDismiss={() => dismissJob(j.id)} />)}
        </div>
      )}

      {/* Retrieval test panel */}
      <div class="bg-surface border border-border rounded-xl p-5 mb-6">
        <h2 class="text-heading-sm font-semibold text-primary mb-1">Test retrieval</h2>
        <p class="text-caption text-muted mb-3">Ask a question to see exactly what your agents would pull from <span class="font-medium">{scopeLabel}</span>.</p>
        <form class="flex gap-2" onSubmit={(e) => { e.preventDefault(); runTest(); }}>
          <input
            value={query}
            onInput={(e) => setQuery((e.target as HTMLInputElement).value)}
            placeholder="e.g. what is our refund policy?"
            class="flex-1 bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm text-primary placeholder:text-muted outline-none focus:ring-2 focus:ring-primary/50"
          />
          <Button type="submit" loading={testing} disabled={!query.trim()}>Test</Button>
        </form>
        {hits !== null && (
          <div class="mt-4 space-y-2">
            {hits.length === 0 ? (
              <p class="text-body-sm text-muted">No matches in this scope. Try uploading a relevant document or switching scope.</p>
            ) : hits.map((h, i) => (
              <div key={i} class="border border-border rounded-lg p-3 bg-bg-elevated">
                <div class="flex items-center justify-between gap-2 mb-1.5">
                  <span class="text-caption font-medium text-primary truncate">{h.docTitle ?? h.docId} · {h.page ? `p.${h.page} · ` : ''}chunk {h.chunkIndex}</span>
                  <span class="text-caption font-mono text-secondary shrink-0">{(h.score * 100).toFixed(1)}%</span>
                </div>
                <div class="h-1.5 rounded-full bg-border overflow-hidden mb-2">
                  <div class="h-full rounded-full bg-gradient-to-r from-claw-500 to-purple-600" style={{ width: `${Math.max(2, Math.min(100, h.score * 100))}%` }} />
                </div>
                <p class="text-caption text-secondary line-clamp-3">{h.text}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Grounded model test — chat / compare models using this scope's knowledge */}
      <div class="mb-6">
        <KnowledgeModelTest scope={scope} />
      </div>

      {/* Document list */}
      {!loading && docs.length === 0 ? (
        <div class="bg-surface border border-border rounded-xl p-8 border-dashed">
          <EmptyState icon={<EmptyBook />} title="No documents" description="Drop .pdf, .docx, .txt, or .md files above to build this scope's knowledge base." />
        </div>
      ) : (
        <div class="bg-surface border border-border rounded-xl overflow-hidden">
          <div class="px-4 py-3 border-b border-border">
            <input
              value={filter}
              onInput={(e) => setFilter((e.target as HTMLInputElement).value)}
              placeholder="Filter documents…"
              class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-1.5 text-body-sm text-primary placeholder:text-muted outline-none focus:ring-1 focus:ring-accent"
            />
          </div>
          <table class="w-full text-left">
            <thead>
              <tr class="border-b border-border bg-surface-elevated">
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Title</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Source</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Chunks</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold">Created</th>
                <th class="px-4 py-3 text-overline text-muted uppercase tracking-wider font-semibold"></th>
              </tr>
            </thead>
            <tbody class="divide-y divide-border">
              {loading
                ? Array.from({ length: 3 }).map((_, i) => <SkeletonTableRow key={i} cols={5} />)
                : filtered.map((d) => (
                    <tr key={d.docId} class="hover:bg-surface-hover transition-colors">
                      <td class="px-4 py-3 text-body-sm font-medium text-primary">{d.title ?? d.docId}</td>
                      <td class="px-4 py-3 text-body-sm text-secondary">{d.source ?? '--'}</td>
                      <td class="px-4 py-3 text-body-sm text-secondary font-mono">{d.chunkCount ?? '--'}</td>
                      <td class="px-4 py-3 text-body-sm text-secondary">{d.createdAt ? new Date(d.createdAt).toLocaleDateString() : '--'}</td>
                      <td class="px-4 py-3">
                        <button onClick={() => setDeleteTarget(d)} class="text-caption text-danger hover:underline">Delete</button>
                      </td>
                    </tr>
                  ))}
              {!loading && filtered.length === 0 && (
                <tr><td colSpan={5} class="px-4 py-6 text-center text-body-sm text-muted">No documents match "{filter}".</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      <ConfirmDialog
        open={!!deleteTarget}
        onClose={() => setDeleteTarget(null)}
        onConfirm={handleDelete}
        title="Delete Document"
        message={`Remove "${deleteTarget?.title ?? deleteTarget?.docId}"? This will delete all chunks and embeddings.`}
        confirmLabel="Delete"
        danger
        loading={deleting}
      />
    </div>
  );
}

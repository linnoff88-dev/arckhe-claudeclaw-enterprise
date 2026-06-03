import { useState, useEffect, useRef } from 'preact/hooks';
import { api } from '../lib/api';
import { Button } from '../components/Button';
import { Select } from '../components/Select';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { EmptyBook } from '../components/Icons';
import { ConfirmDialog } from '../components/Modal';
import { toast } from '../components/Toast';

// Mirrors the GET /vectors `docs[]` shape (Doc in src/lib/vectors/store.ts):
// one entry per docId with its title/source, chunk count, and createdAt.
interface Doc { docId: string; title?: string; source?: string; chunkCount?: number; createdAt?: string }

// Subset of the GET /agents list shape we need to offer per-agent knowledge
// scopes. A document tagged with an agent's id becomes that agent's private
// corpus; "shared" is searched by every agent on top of its own scope.
interface AgentScope { id: string; displayName: string }

// Map a filename extension to the ingest `format` the backend expects.
function formatForFile(name: string): 'pdf' | 'docx' | 'markdown' | 'text' {
  const lower = name.toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.md')) return 'markdown';
  return 'text';
}

// Read a File's bytes as a base64 string (no data: prefix).
function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      // result is a data URL like "data:...;base64,XXXX"; strip the prefix.
      const comma = result.indexOf(',');
      resolve(comma >= 0 ? result.slice(comma + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to read file'));
    reader.readAsDataURL(file);
  });
}

export function Vectors() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [scope, setScope] = useState('default');
  const [agents, setAgents] = useState<AgentScope[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Doc | null>(null);
  const [deleting, setDeleting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  function load() {
    setLoading(true);
    api.get<{ docs: Doc[] }>(`/vectors?scope=${encodeURIComponent(scope)}`)
      .then((d) => setDocs(d.docs ?? []))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, [scope]);

  // Pull the agent list once so the scope selector can offer per-agent
  // knowledge scopes (a doc tagged with an agent id is that agent's private
  // corpus). Failure is non-fatal: the built-in default/shared scopes remain.
  useEffect(() => {
    api.get<{ agents: AgentScope[] }>('/agents')
      .then((d) => setAgents(d.agents ?? []))
      .catch(() => {});
  }, []);

  // default + shared first, then one option per agent (its id as the scope).
  const scopeOptions = [
    { value: 'default', label: 'Default scope' },
    { value: 'shared', label: 'Shared (all agents)' },
    ...agents.map((a) => ({ value: a.id, label: `${a.displayName} (${a.id})` })),
  ];

  async function handleUpload(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const format = formatForFile(file.name);
      // pdf/docx are binary: send base64 bytes. text/markdown go as raw text.
      const payload =
        format === 'pdf' || format === 'docx'
          ? { contentBase64: await fileToBase64(file) }
          : { content: await file.text() };
      await api.post('/ingest', {
        ...payload,
        docTitle: file.name,
        source: 'dashboard-upload',
        scope,
        format,
      });
      toast('Document ingested', 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    }
    setUploading(false);
    input.value = '';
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

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Knowledge Base</h1>
          <p class="text-body-sm text-secondary mt-1">Documents for RAG retrieval</p>
        </div>
        <div class="flex items-center gap-3">
          <div class="flex flex-col">
            <label class="text-overline text-muted uppercase tracking-wider font-semibold mb-1">Knowledge scope</label>
            <Select
              value={scope}
              onChange={setScope}
              options={scopeOptions}
            />
          </div>
          <Button variant="primary" size="sm" loading={uploading} onClick={() => fileInputRef.current?.click()}>
            Upload to scope
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            class="hidden"
            accept=".pdf,.docx,.txt,.md"
            onChange={handleUpload}
          />
        </div>
      </div>

      {!loading && docs.length === 0 ? (
        <div class="bg-surface border border-border rounded-xl p-8 border-dashed">
          <EmptyState icon={<EmptyBook />} title="No documents" description="Upload .pdf, .docx, .txt, or .md files to enable RAG retrieval for your agents. Use the Upload button above." />
        </div>
      ) : (
        <div class="bg-surface border border-border rounded-xl overflow-hidden">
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
                : docs.map((d) => (
                    <tr key={d.docId} class="hover:bg-surface-hover transition-colors">
                      <td class="px-4 py-3 text-body-sm font-medium text-primary">{d.title ?? d.docId}</td>
                      <td class="px-4 py-3 text-body-sm text-secondary">{d.source ?? '--'}</td>
                      <td class="px-4 py-3 text-body-sm text-secondary font-mono">{d.chunkCount ?? '--'}</td>
                      <td class="px-4 py-3 text-body-sm text-secondary">{d.createdAt ? new Date(d.createdAt).toLocaleDateString() : '--'}</td>
                      <td class="px-4 py-3">
                        <button
                          onClick={() => setDeleteTarget(d)}
                          class="text-caption text-danger hover:underline"
                        >
                          Delete
                        </button>
                      </td>
                    </tr>
                  ))}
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

import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Button } from '../components/Button';
import { Select } from '../components/Select';
import { Skeleton, SkeletonTableRow } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { EmptyBook } from '../components/Icons';
import { ConfirmDialog } from '../components/Modal';
import { toast } from '../components/Toast';

interface Doc { docId: string; docTitle?: string; source?: string; chunkCount?: number; createdAt?: string; format?: string }

export function Vectors() {
  const [docs, setDocs] = useState<Doc[]>([]);
  const [scope, setScope] = useState('default');
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Doc | null>(null);
  const [deleting, setDeleting] = useState(false);

  function load() {
    setLoading(true);
    api.get<{ docs: Doc[] }>(`/vectors?scope=${scope}`)
      .then((d) => setDocs(d.docs))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, [scope]);

  async function handleUpload(e: Event) {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    setUploading(true);
    try {
      const text = await file.text();
      await api.post('/ingest', {
        content: text,
        docTitle: file.name,
        source: 'dashboard-upload',
        scope,
        format: file.name.endsWith('.md') ? 'markdown' : 'text',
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
          <Select
            value={scope}
            onChange={setScope}
            options={[
              { value: 'default', label: 'Default scope' },
              { value: 'shared', label: 'Shared' },
            ]}
          />
          <label class="cursor-pointer">
            <Button variant="primary" size="sm" loading={uploading}>
              Upload Document
            </Button>
            <input type="file" class="hidden" accept=".txt,.md,.html" onChange={handleUpload} />
          </label>
        </div>
      </div>

      {!loading && docs.length === 0 ? (
        <div class="bg-surface border border-border rounded-xl p-8 border-dashed">
          <EmptyState icon={<EmptyBook />} title="No documents" description="Upload .txt, .md, or .html files to enable RAG retrieval for your agents. Drag and drop or use the Upload button above." />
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
                      <td class="px-4 py-3 text-body-sm font-medium text-primary">{d.docTitle ?? d.docId}</td>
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
        message={`Remove "${deleteTarget?.docTitle ?? deleteTarget?.docId}"? This will delete all chunks and embeddings.`}
        confirmLabel="Delete"
        danger
        loading={deleting}
      />
    </div>
  );
}

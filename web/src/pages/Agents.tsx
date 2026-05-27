import { useState, useEffect, useCallback } from 'preact/hooks';
import { Link } from 'wouter-preact';
import { api } from '../lib/api';
import { StatusDot } from '../components/StatusDot';
import { SkeletonCard } from '../components/Skeleton';
import { EmptyState } from '../components/EmptyState';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { ConfirmDialog } from '../components/Modal';
import { toast } from '../components/Toast';

interface AgentSummary {
  id: string;
  displayName: string;
  description: string;
  model: string | null;
  status: string;
  telegramConnected: boolean;
  slackConnected: boolean;
  createdAt: string | null;
}

interface Template {
  id: string;
  displayName: string;
  description: string;
}

export function Agents() {
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all');

  const refresh = useCallback(async () => {
    try {
      const data = await api.get<{ agents: AgentSummary[] }>('/agents');
      setAgents(data.agents);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to load agents', 'error');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
    const t = setInterval(refresh, 30000);
    return () => clearInterval(t);
  }, [refresh]);

  const filtered = agents.filter((a) => {
    if (search && !a.displayName.toLowerCase().includes(search.toLowerCase()) && !a.id.toLowerCase().includes(search.toLowerCase())) return false;
    if (statusFilter === 'active' && a.status !== 'active') return false;
    if (statusFilter === 'inactive' && a.status === 'active') return false;
    return true;
  });

  const activeCount = agents.filter((a) => a.status === 'active').length;

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Agents</h1>
          <p class="text-body-sm text-secondary mt-1">
            {agents.length} configured
            {activeCount > 0 && <span class="text-success ml-1">({activeCount} active)</span>}
          </p>
        </div>
        <Button onClick={() => setWizardOpen(true)}>
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
          New Agent
        </Button>
      </div>

      <div class="flex gap-3 mb-6">
        <input
          value={search}
          onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
          placeholder="Search agents..."
          class="flex-1 max-w-sm bg-surface border border-border rounded-lg px-3 py-2 text-body-sm
            focus:ring-2 focus:ring-primary/50 outline-none placeholder:text-muted transition-colors"
        />
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter((e.target as HTMLSelectElement).value as typeof statusFilter)}
          class="bg-surface border border-border rounded-lg px-3 py-2 text-body-sm focus:ring-2 focus:ring-primary/50 outline-none"
        >
          <option value="all">All status</option>
          <option value="active">Active</option>
          <option value="inactive">Inactive</option>
        </select>
      </div>

      {loading ? (
        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {Array.from({ length: 6 }).map((_, i) => <SkeletonCard key={i} />)}
        </div>
      ) : filtered.length === 0 ? (
        search || statusFilter !== 'all' ? (
          <EmptyState icon="🔍" title="No matching agents" description="Try adjusting your search or filters." />
        ) : (
          <EmptyState
            icon="🤖"
            title="Create your first agent"
            description="Agents handle conversations across Telegram, Slack, and the dashboard."
            action={<Button onClick={() => setWizardOpen(true)}>Create Agent</Button>}
          />
        )
      ) : (
        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filtered.map((a) => (
            <AgentCard key={a.id} agent={a} onRefresh={refresh} />
          ))}
        </div>
      )}

      {wizardOpen && <CreateAgentWizard onClose={() => { setWizardOpen(false); refresh(); }} />}
    </div>
  );
}

const AGENT_STYLES: Record<string, { emoji: string; gradient: string }> = {
  main: { emoji: '🦞', gradient: 'from-indigo-500 to-purple-600' },
  ops: { emoji: '📋', gradient: 'from-amber-500 to-orange-600' },
  research: { emoji: '🔬', gradient: 'from-emerald-500 to-teal-600' },
};
const DEFAULT_STYLE = { emoji: '🤖', gradient: 'from-gray-500 to-gray-600' };

function AgentCard({ agent, onRefresh }: { agent: AgentSummary; onRefresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const style = AGENT_STYLES[agent.id] ?? DEFAULT_STYLE;

  async function toggleStatus() {
    setBusy(true);
    try {
      if (agent.status === 'active') await api.post(`/agents/${agent.id}/deactivate`);
      else await api.post(`/agents/${agent.id}/activate`);
      onRefresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setBusy(false);
  }

  async function handleDelete() {
    setBusy(true);
    try {
      await api.del(`/agents/${agent.id}`);
      toast('Agent deleted', 'success');
      onRefresh();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setBusy(false);
    setDeleteOpen(false);
  }

  return (
    <>
      <Link href={`/agents/${agent.id}`} class="block group">
        <div class="bg-surface border border-border rounded-xl overflow-hidden hover:shadow-md hover:border-border-strong transition-all duration-normal hover:-translate-y-0.5">
          <div class={`h-1.5 bg-gradient-to-r ${style.gradient}`} />
          <div class="p-5">
            <div class="flex items-start gap-3 mb-3">
              <div class={`w-10 h-10 rounded-lg bg-gradient-to-br ${style.gradient} flex items-center justify-center text-lg shadow-sm`}>
                {style.emoji}
              </div>
              <div class="flex-1 min-w-0">
                <div class="flex items-center gap-2">
                  <h3 class="font-semibold text-primary group-hover:text-claw-500 transition-colors truncate">
                    {agent.displayName}
                  </h3>
                  <StatusDot status={agent.status === 'active' ? 'active' : 'inactive'} />
                </div>
                <p class="text-overline text-muted font-mono">{agent.id}</p>
              </div>
            </div>

            <p class="text-body-sm text-secondary mb-4 line-clamp-2 leading-relaxed min-h-[2.5rem]">
              {agent.description || 'No description configured'}
            </p>

            <div class="flex items-center gap-2 flex-wrap mb-4">
              {agent.model && (
                <Badge>{agent.model.split('.').pop()?.replace(/-/g, ' ') ?? agent.model}</Badge>
              )}
              {agent.telegramConnected && <Badge variant="info">Telegram</Badge>}
              {agent.slackConnected && <Badge variant="info">Slack</Badge>}
            </div>

            <div class="flex gap-2 pt-3 border-t border-border" onClick={(e) => e.preventDefault()}>
              <button
                onClick={toggleStatus}
                disabled={busy}
                class="text-caption text-secondary hover:text-primary disabled:opacity-50 font-medium transition-colors"
              >
                {agent.status === 'active' ? 'Deactivate' : 'Activate'}
              </button>
              {!['main', 'ops', 'research'].includes(agent.id) && (
                <button
                  onClick={() => setDeleteOpen(true)}
                  disabled={busy}
                  class="text-caption text-danger hover:text-red-600 disabled:opacity-50 font-medium ml-auto transition-colors"
                >
                  Delete
                </button>
              )}
            </div>
          </div>
        </div>
      </Link>
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="Delete Agent"
        message={`Delete "${agent.displayName}"? This removes all configuration and cannot be undone.`}
        confirmLabel="Delete"
        danger
        loading={busy}
      />
    </>
  );
}

function CreateAgentWizard({ onClose }: { onClose: () => void }) {
  const [step, setStep] = useState(1);
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [model, setModel] = useState('us.anthropic.claude-sonnet-4-6');
  const [template, setTemplate] = useState('blank');
  const [templates, setTemplates] = useState<Template[]>([]);
  const [idError, setIdError] = useState('');
  const [idValid, setIdValid] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createdId, setCreatedId] = useState('');
  const [createError, setCreateError] = useState('');

  useEffect(() => {
    api.get<{ templates: Template[] }>('/agents/templates').then((d) => setTemplates(d.templates)).catch(() => {});
  }, []);

  function handleIdChange(val: string) {
    setId(val);
    if (!name || name === deriveName(id)) {
      setName(deriveName(val));
    }
    if (val.length >= 2) {
      const timeout = setTimeout(async () => {
        try {
          const r = await api.post<{ ok: boolean; error?: string }>('/agents/validate-id', { id: val });
          setIdValid(r.ok);
          setIdError(r.ok ? '' : (r.error ?? 'Invalid'));
        } catch (err) {
          setIdError(err instanceof Error ? err.message : 'Validation failed');
          setIdValid(false);
        }
      }, 350);
      return () => clearTimeout(timeout);
    } else {
      setIdValid(false);
      setIdError(val ? 'ID must be at least 2 characters' : '');
    }
  }

  async function handleCreate() {
    setCreating(true);
    setCreateError('');
    try {
      await api.post('/agents/create', { id, name, description, model, template });
      setCreatedId(id);
      setStep(3);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : 'Creation failed');
    }
    setCreating(false);
  }

  return (
    <div class="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div class="bg-surface border border-border rounded-2xl shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto page-enter">
        <div class="p-6 border-b border-border">
          <div class="flex items-center justify-between">
            <h2 class="text-heading-lg font-bold text-primary">New Agent</h2>
            <button onClick={onClose} class="text-muted hover:text-primary text-xl p-1">&times;</button>
          </div>
          <div class="flex gap-2 mt-3">
            {[1, 2, 3].map((s) => (
              <div key={s} class={`h-1 flex-1 rounded-full ${s <= step ? 'bg-primary' : 'bg-border'}`} />
            ))}
          </div>
        </div>

        <div class="p-6">
          {step === 1 && (
            <div class="space-y-4">
              <div>
                <label class="block text-caption text-secondary font-medium mb-1">Agent ID</label>
                <input
                  value={id}
                  onInput={(e) => handleIdChange((e.target as HTMLInputElement).value)}
                  placeholder="my-agent"
                  class={`w-full px-3 py-2 bg-bg-elevated border rounded-lg text-body-sm focus:ring-2 focus:ring-primary/50 outline-none ${
                    idError ? 'border-danger' : idValid ? 'border-success' : 'border-border'
                  }`}
                />
                {idError && <p class="text-caption text-danger mt-1">{idError}</p>}
              </div>
              <div>
                <label class="block text-caption text-secondary font-medium mb-1">Display Name</label>
                <input
                  value={name}
                  onInput={(e) => setName((e.target as HTMLInputElement).value)}
                  placeholder="My Agent"
                  class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm focus:ring-2 focus:ring-primary/50 outline-none"
                />
              </div>
              <div>
                <label class="block text-caption text-secondary font-medium mb-1">Description</label>
                <textarea
                  value={description}
                  onInput={(e) => setDescription((e.target as HTMLTextAreaElement).value)}
                  placeholder="What this agent does..."
                  rows={2}
                  class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm focus:ring-2 focus:ring-primary/50 outline-none resize-none"
                />
              </div>
              {templates.length > 0 && (
                <div>
                  <label class="block text-caption text-secondary font-medium mb-1">Template</label>
                  <div class="grid grid-cols-2 gap-2">
                    {templates.map((t) => (
                      <button
                        key={t.id}
                        onClick={() => setTemplate(t.id)}
                        class={`text-left p-3 rounded-lg border text-body-sm transition-colors ${
                          template === t.id
                            ? 'border-primary bg-primary/5 text-primary'
                            : 'border-border hover:border-border-strong'
                        }`}
                      >
                        <div class="font-medium">{t.displayName}</div>
                        <div class="text-caption text-muted mt-0.5">{t.description}</div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
              <div>
                <label class="block text-caption text-secondary font-medium mb-1">Model</label>
                <select
                  value={model}
                  onChange={(e) => setModel((e.target as HTMLSelectElement).value)}
                  class="w-full px-3 py-2 bg-bg-elevated border border-border rounded-lg text-body-sm focus:ring-2 focus:ring-primary/50 outline-none"
                >
                  <option value="us.anthropic.claude-sonnet-4-6">Claude Sonnet 4.6</option>
                  <option value="us.anthropic.claude-opus-4-7">Claude Opus 4.7</option>
                  <option value="us.anthropic.claude-haiku-4-5">Claude Haiku 4.5</option>
                </select>
              </div>
              <Button class="w-full" onClick={() => setStep(2)} disabled={!idValid || !name}>
                Next
              </Button>
            </div>
          )}

          {step === 2 && (
            <div class="space-y-4">
              <div class="bg-bg-sunken rounded-lg p-4 space-y-2">
                <div class="flex justify-between text-body-sm"><span class="text-secondary">ID</span><span class="font-mono text-primary">{id}</span></div>
                <div class="flex justify-between text-body-sm"><span class="text-secondary">Name</span><span class="text-primary">{name}</span></div>
                <div class="flex justify-between text-body-sm"><span class="text-secondary">Template</span><span class="text-primary">{template}</span></div>
                <div class="flex justify-between text-body-sm"><span class="text-secondary">Model</span><span class="text-primary">{model.split('.').pop()}</span></div>
                {description && <div class="text-body-sm text-secondary pt-2 border-t border-border">{description}</div>}
              </div>
              {createError && <div class="bg-danger/10 text-danger px-4 py-3 rounded-lg text-body-sm border border-danger/20">{createError}</div>}
              <div class="flex gap-3">
                <Button variant="secondary" class="flex-1" onClick={() => setStep(1)}>Back</Button>
                <Button class="flex-1" onClick={handleCreate} loading={creating}>Create Agent</Button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div class="text-center space-y-4">
              <div class="text-5xl">🎉</div>
              <h3 class="text-heading-lg font-bold text-primary">Agent Created</h3>
              <p class="text-body-sm text-secondary">
                Connect a Telegram bot or Slack app to start receiving messages.
              </p>
              <div class="flex gap-3">
                <Link
                  href={`/agents/${createdId}`}
                  class="flex-1"
                  onClick={onClose}
                >
                  <Button class="w-full">Configure Agent</Button>
                </Link>
                <Button variant="secondary" class="flex-1" onClick={onClose}>Done</Button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function deriveName(id: string): string {
  return id
    .split(/[-_]/)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

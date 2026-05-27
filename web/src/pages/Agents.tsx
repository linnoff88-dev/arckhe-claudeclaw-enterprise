import { useState, useEffect, useCallback } from 'preact/hooks';
import { Link } from 'wouter-preact';
import { api } from '../lib/api';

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
  const [error, setError] = useState('');

  const refresh = useCallback(async () => {
    try {
      const data = await api.get<{ agents: AgentSummary[] }>('/agents');
      setAgents(data.agents);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agents');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh(); const t = setInterval(refresh, 30000); return () => clearInterval(t); }, [refresh]);

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-2xl font-bold text-gray-900">Agents</h1>
          <p class="text-sm text-gray-500 mt-1">{agents.length} configured</p>
        </div>
        <button
          onClick={() => setWizardOpen(true)}
          class="bg-claw-600 text-white px-4 py-2 rounded-lg text-sm font-medium hover:bg-claw-700 transition-colors flex items-center gap-2"
        >
          <span class="text-lg">+</span> New Agent
        </button>
      </div>

      {error && <div class="bg-red-50 text-red-700 px-4 py-3 rounded-lg mb-4 text-sm">{error}</div>}

      {loading ? (
        <div class="text-gray-400 text-sm">Loading agents...</div>
      ) : (
        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {agents.map((a) => (
            <AgentCard key={a.id} agent={a} onRefresh={refresh} />
          ))}
        </div>
      )}

      {wizardOpen && <CreateAgentWizard onClose={() => { setWizardOpen(false); refresh(); }} />}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    active: 'bg-green-100 text-green-700',
    inactive: 'bg-gray-100 text-gray-600',
    creating: 'bg-yellow-100 text-yellow-700',
    error: 'bg-red-100 text-red-700',
  };
  return (
    <span class={`text-xs font-medium px-2 py-0.5 rounded-full ${colors[status] ?? colors.inactive}`}>
      {status}
    </span>
  );
}

function AgentCard({ agent, onRefresh }: { agent: AgentSummary; onRefresh: () => void }) {
  const [busy, setBusy] = useState(false);

  async function toggleStatus() {
    setBusy(true);
    try {
      if (agent.status === 'active') {
        await api.post(`/agents/${agent.id}/deactivate`);
      } else {
        await api.post(`/agents/${agent.id}/activate`);
      }
      onRefresh();
    } catch { /* ignore */ }
    setBusy(false);
  }

  async function handleDelete() {
    if (!confirm(`Delete agent "${agent.displayName}"? This cannot be undone.`)) return;
    setBusy(true);
    try {
      await api.del(`/agents/${agent.id}`);
      onRefresh();
    } catch { /* ignore */ }
    setBusy(false);
  }

  return (
    <div class="bg-white rounded-xl border border-gray-200 p-5 hover:shadow-md transition-shadow">
      <div class="flex items-start justify-between mb-3">
        <div>
          <Link href={`/agents/${agent.id}`} class="font-semibold text-gray-900 hover:text-claw-600 transition-colors">
            {agent.displayName}
          </Link>
          <p class="text-xs text-gray-400 mt-0.5">{agent.id}</p>
        </div>
        <StatusBadge status={agent.status} />
      </div>
      <p class="text-sm text-gray-500 mb-4 line-clamp-2">{agent.description || 'No description'}</p>
      <div class="flex items-center gap-3 mb-4">
        {agent.model && (
          <span class="text-xs bg-gray-100 text-gray-600 px-2 py-0.5 rounded">
            {agent.model.split('.').pop()?.replace(/-/g, ' ') ?? agent.model}
          </span>
        )}
        <div class="flex gap-1.5">
          {agent.telegramConnected && <span class="text-xs" title="Telegram connected">📱</span>}
          {agent.slackConnected && <span class="text-xs" title="Slack connected">💬</span>}
        </div>
      </div>
      <div class="flex gap-2 pt-3 border-t border-gray-100">
        <Link
          href={`/agents/${agent.id}`}
          class="text-xs text-claw-600 hover:text-claw-700 font-medium"
        >
          Configure
        </Link>
        <button
          onClick={toggleStatus}
          disabled={busy}
          class="text-xs text-gray-500 hover:text-gray-700 disabled:opacity-50"
        >
          {agent.status === 'active' ? 'Deactivate' : 'Activate'}
        </button>
        {!['main', 'ops', 'research'].includes(agent.id) && (
          <button
            onClick={handleDelete}
            disabled={busy}
            class="text-xs text-red-500 hover:text-red-700 disabled:opacity-50 ml-auto"
          >
            Delete
          </button>
        )}
      </div>
    </div>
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

  // Auto-derive name from ID
  function handleIdChange(val: string) {
    setId(val);
    if (!name || name === deriveName(id)) {
      setName(deriveName(val));
    }
    // Debounced validation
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
    <div class="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
      <div class="bg-white rounded-2xl shadow-2xl w-full max-w-lg max-h-[90vh] overflow-y-auto">
        <div class="p-6 border-b border-gray-100">
          <div class="flex items-center justify-between">
            <h2 class="text-lg font-bold">New Agent</h2>
            <button onClick={onClose} class="text-gray-400 hover:text-gray-600 text-xl">&times;</button>
          </div>
          <div class="flex gap-2 mt-3">
            {[1, 2, 3].map((s) => (
              <div key={s} class={`h-1 flex-1 rounded-full ${s <= step ? 'bg-claw-500' : 'bg-gray-200'}`} />
            ))}
          </div>
        </div>

        <div class="p-6">
          {step === 1 && (
            <div class="space-y-4">
              <div>
                <label class="block text-sm font-medium text-gray-700 mb-1">Agent ID</label>
                <input
                  value={id}
                  onInput={(e) => handleIdChange((e.target as HTMLInputElement).value)}
                  placeholder="my-agent"
                  class={`w-full px-3 py-2 border rounded-lg text-sm focus:ring-2 focus:ring-claw-500 outline-none ${
                    idError ? 'border-red-300' : idValid ? 'border-green-300' : 'border-gray-300'
                  }`}
                />
                {idError && <p class="text-xs text-red-500 mt-1">{idError}</p>}
              </div>
              <div>
                <label class="block text-sm font-medium text-gray-700 mb-1">Display Name</label>
                <input
                  value={name}
                  onInput={(e) => setName((e.target as HTMLInputElement).value)}
                  placeholder="My Agent"
                  class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-claw-500 outline-none"
                />
              </div>
              <div>
                <label class="block text-sm font-medium text-gray-700 mb-1">Description</label>
                <textarea
                  value={description}
                  onInput={(e) => setDescription((e.target as HTMLTextAreaElement).value)}
                  placeholder="What this agent does..."
                  rows={2}
                  class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-claw-500 outline-none resize-none"
                />
              </div>
              <div>
                <label class="block text-sm font-medium text-gray-700 mb-1">Template</label>
                <div class="grid grid-cols-2 gap-2">
                  {templates.map((t) => (
                    <button
                      key={t.id}
                      onClick={() => setTemplate(t.id)}
                      class={`text-left p-3 rounded-lg border text-sm transition-colors ${
                        template === t.id
                          ? 'border-claw-500 bg-claw-50 text-claw-700'
                          : 'border-gray-200 hover:border-gray-300'
                      }`}
                    >
                      <div class="font-medium">{t.displayName}</div>
                      <div class="text-xs text-gray-500 mt-0.5">{t.description}</div>
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label class="block text-sm font-medium text-gray-700 mb-1">Model</label>
                <select
                  value={model}
                  onChange={(e) => setModel((e.target as HTMLSelectElement).value)}
                  class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm focus:ring-2 focus:ring-claw-500 outline-none"
                >
                  <option value="us.anthropic.claude-sonnet-4-6">Claude Sonnet 4.6</option>
                  <option value="us.anthropic.claude-opus-4-7">Claude Opus 4.7</option>
                  <option value="us.anthropic.claude-haiku-4-5">Claude Haiku 4.5</option>
                </select>
              </div>
              <button
                onClick={() => setStep(2)}
                disabled={!idValid || !name}
                class="w-full bg-claw-600 text-white py-2 rounded-lg font-medium hover:bg-claw-700 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Next
              </button>
            </div>
          )}

          {step === 2 && (
            <div class="space-y-4">
              <div class="bg-gray-50 rounded-lg p-4 space-y-2">
                <div class="flex justify-between text-sm"><span class="text-gray-500">ID</span><span class="font-mono">{id}</span></div>
                <div class="flex justify-between text-sm"><span class="text-gray-500">Name</span><span>{name}</span></div>
                <div class="flex justify-between text-sm"><span class="text-gray-500">Template</span><span>{template}</span></div>
                <div class="flex justify-between text-sm"><span class="text-gray-500">Model</span><span>{model.split('.').pop()}</span></div>
                {description && <div class="text-sm text-gray-500 pt-2 border-t border-gray-200">{description}</div>}
              </div>
              {createError && <div class="bg-red-50 text-red-700 px-4 py-3 rounded-lg text-sm">{createError}</div>}
              <div class="flex gap-3">
                <button onClick={() => setStep(1)} class="flex-1 border border-gray-300 py-2 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors">
                  Back
                </button>
                <button
                  onClick={handleCreate}
                  disabled={creating}
                  class="flex-1 bg-claw-600 text-white py-2 rounded-lg font-medium hover:bg-claw-700 transition-colors disabled:opacity-50"
                >
                  {creating ? 'Creating...' : 'Create Agent'}
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div class="text-center space-y-4">
              <div class="text-4xl">🎉</div>
              <h3 class="text-lg font-bold">Agent Created</h3>
              <p class="text-sm text-gray-500">
                Connect a Telegram bot or Slack app to start receiving messages.
              </p>
              <div class="flex gap-3">
                <Link
                  href={`/agents/${createdId}`}
                  class="flex-1 bg-claw-600 text-white py-2 rounded-lg font-medium hover:bg-claw-700 transition-colors text-center text-sm"
                  onClick={onClose}
                >
                  Configure Agent
                </Link>
                <button onClick={onClose} class="flex-1 border border-gray-300 py-2 rounded-lg text-sm font-medium hover:bg-gray-50 transition-colors">
                  Done
                </button>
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

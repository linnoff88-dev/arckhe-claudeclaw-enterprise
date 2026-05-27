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

  const activeCount = agents.filter((a) => a.status === 'active').length;

  return (
    <div>
      <div class="flex items-center justify-between mb-8">
        <div>
          <h1 class="text-2xl font-bold text-gray-900">Agents</h1>
          <p class="text-sm text-gray-500 mt-1">
            {agents.length} configured
            {activeCount > 0 && <span class="text-green-600 ml-1">({activeCount} active)</span>}
          </p>
        </div>
        <button
          onClick={() => setWizardOpen(true)}
          class="bg-gradient-to-r from-claw-600 to-claw-700 text-white px-5 py-2.5 rounded-xl text-sm font-medium hover:from-claw-700 hover:to-claw-800 transition-all shadow-sm hover:shadow-md flex items-center gap-2"
        >
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4"/></svg>
          New Agent
        </button>
      </div>

      {error && <div class="bg-red-50 text-red-700 px-4 py-3 rounded-xl mb-6 text-sm border border-red-200">{error}</div>}

      {loading ? (
        <div class="flex items-center gap-2 text-gray-400 text-sm">
          <svg class="animate-spin h-4 w-4" viewBox="0 0 24 24"><circle class="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" stroke-width="4" fill="none"/><path class="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"/></svg>
          Loading agents...
        </div>
      ) : (
        <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {agents.map((a) => (
            <AgentCard key={a.id} agent={a} onRefresh={refresh} />
          ))}
        </div>
      )}

      {wizardOpen && <CreateAgentWizard onClose={() => { setWizardOpen(false); refresh(); }} />}
    </div>
  );
}

const AGENT_STYLES: Record<string, { emoji: string; gradient: string; ring: string }> = {
  main: { emoji: '🦞', gradient: 'from-indigo-500 to-purple-600', ring: 'ring-indigo-200' },
  ops: { emoji: '📋', gradient: 'from-amber-500 to-orange-600', ring: 'ring-amber-200' },
  research: { emoji: '🔬', gradient: 'from-emerald-500 to-teal-600', ring: 'ring-emerald-200' },
};
const DEFAULT_STYLE = { emoji: '🤖', gradient: 'from-gray-500 to-gray-600', ring: 'ring-gray-200' };

function StatusDot({ status }: { status: string }) {
  const color = status === 'active' ? 'bg-green-400' : status === 'error' ? 'bg-red-400' : 'bg-gray-300';
  return (
    <span class="relative flex h-2.5 w-2.5">
      {status === 'active' && <span class={`animate-ping absolute inline-flex h-full w-full rounded-full ${color} opacity-75`} />}
      <span class={`relative inline-flex rounded-full h-2.5 w-2.5 ${color}`} />
    </span>
  );
}

function AgentCard({ agent, onRefresh }: { agent: AgentSummary; onRefresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const style = AGENT_STYLES[agent.id] ?? DEFAULT_STYLE;

  async function toggleStatus() {
    setBusy(true);
    try {
      if (agent.status === 'active') await api.post(`/agents/${agent.id}/deactivate`);
      else await api.post(`/agents/${agent.id}/activate`);
      onRefresh();
    } catch { /* ignore */ }
    setBusy(false);
  }

  async function handleDelete() {
    if (!confirm(`Delete agent "${agent.displayName}"? This cannot be undone.`)) return;
    setBusy(true);
    try { await api.del(`/agents/${agent.id}`); onRefresh(); } catch { /* ignore */ }
    setBusy(false);
  }

  return (
    <Link href={`/agents/${agent.id}`} class="block group">
      <div class={`bg-white rounded-2xl border border-gray-200 overflow-hidden hover:shadow-lg hover:border-gray-300 transition-all duration-200 hover:-translate-y-0.5`}>
        <div class={`h-2 bg-gradient-to-r ${style.gradient}`} />
        <div class="p-5">
          <div class="flex items-start gap-3 mb-3">
            <div class={`w-11 h-11 rounded-xl bg-gradient-to-br ${style.gradient} flex items-center justify-center text-xl shadow-sm ring-2 ${style.ring}`}>
              {style.emoji}
            </div>
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2">
                <h3 class="font-semibold text-gray-900 group-hover:text-claw-600 transition-colors truncate">
                  {agent.displayName}
                </h3>
                <StatusDot status={agent.status} />
              </div>
              <p class="text-xs text-gray-400 font-mono">{agent.id}</p>
            </div>
          </div>

          <p class="text-sm text-gray-500 mb-4 line-clamp-2 leading-relaxed min-h-[2.5rem]">
            {agent.description || 'No description configured'}
          </p>

          <div class="flex items-center gap-2 flex-wrap mb-4">
            {agent.model && (
              <span class="inline-flex items-center text-xs bg-gray-100 text-gray-600 px-2.5 py-1 rounded-full font-medium">
                {agent.model.split('.').pop()?.replace(/-/g, ' ') ?? agent.model}
              </span>
            )}
            {agent.telegramConnected && (
              <span class="inline-flex items-center gap-1 text-xs bg-blue-50 text-blue-600 px-2.5 py-1 rounded-full font-medium">
                <svg class="w-3 h-3" viewBox="0 0 24 24" fill="currentColor"><path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.562 8.161l-1.97 9.296c-.146.658-.537.818-1.084.508l-3-2.211-1.447 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.121l-6.871 4.326-2.962-.924c-.643-.204-.657-.643.136-.953l11.57-4.461c.537-.194 1.006.131.833.927z"/></svg>
                Telegram
              </span>
            )}
            {agent.slackConnected && (
              <span class="inline-flex items-center gap-1 text-xs bg-purple-50 text-purple-600 px-2.5 py-1 rounded-full font-medium">
                <svg class="w-3 h-3" viewBox="0 0 24 24" fill="currentColor"><path d="M5.042 15.165a2.528 2.528 0 0 1-2.52 2.523A2.528 2.528 0 0 1 0 15.165a2.527 2.527 0 0 1 2.522-2.52h2.52v2.52zm1.271 0a2.527 2.527 0 0 1 2.521-2.52 2.527 2.527 0 0 1 2.521 2.52v6.313A2.528 2.528 0 0 1 8.834 24a2.528 2.528 0 0 1-2.521-2.522v-6.313zM8.834 5.042a2.528 2.528 0 0 1-2.521-2.52A2.528 2.528 0 0 1 8.834 0a2.528 2.528 0 0 1 2.521 2.522v2.52H8.834zm0 1.271a2.528 2.528 0 0 1 2.521 2.521 2.528 2.528 0 0 1-2.521 2.521H2.522A2.528 2.528 0 0 1 0 8.834a2.528 2.528 0 0 1 2.522-2.521h6.312zm10.122 2.521a2.528 2.528 0 0 1 2.522-2.521A2.528 2.528 0 0 1 24 8.834a2.528 2.528 0 0 1-2.522 2.521h-2.522V8.834zm-1.268 0a2.528 2.528 0 0 1-2.523 2.521 2.527 2.527 0 0 1-2.52-2.521V2.522A2.527 2.527 0 0 1 15.165 0a2.528 2.528 0 0 1 2.523 2.522v6.312zm-2.523 10.122a2.528 2.528 0 0 1 2.523 2.522A2.528 2.528 0 0 1 15.165 24a2.527 2.527 0 0 1-2.52-2.522v-2.522h2.52zm0-1.268a2.527 2.527 0 0 1-2.52-2.523 2.526 2.526 0 0 1 2.52-2.52h6.313A2.528 2.528 0 0 1 24 15.165a2.528 2.528 0 0 1-2.522 2.523h-6.313z"/></svg>
                Slack
              </span>
            )}
            {!agent.telegramConnected && !agent.slackConnected && (
              <span class="text-xs text-gray-400 italic">No platforms connected</span>
            )}
          </div>

          <div class="flex gap-2 pt-3 border-t border-gray-100" onClick={(e) => e.preventDefault()}>
            <button
              onClick={toggleStatus}
              disabled={busy}
              class="text-xs text-gray-500 hover:text-gray-700 disabled:opacity-50 font-medium"
            >
              {agent.status === 'active' ? 'Deactivate' : 'Activate'}
            </button>
            {!['main', 'ops', 'research'].includes(agent.id) && (
              <button
                onClick={handleDelete}
                disabled={busy}
                class="text-xs text-red-400 hover:text-red-600 disabled:opacity-50 font-medium ml-auto"
              >
                Delete
              </button>
            )}
          </div>
        </div>
      </div>
    </Link>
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

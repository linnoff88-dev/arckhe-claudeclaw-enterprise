import { useState, useEffect } from 'preact/hooks';
import { useRoute } from 'wouter-preact';
import { Link } from 'wouter-preact';
import { api } from '../lib/api';

interface AgentInfo {
  agentId: string;
  displayName: string;
  description: string;
  model: string;
  status: string;
  telegramConnected: boolean;
  telegramBotUsername?: string;
  slackConnected: boolean;
  slackAppId?: string;
  slackBotUsername?: string;
  createdAt: string;
}

export function AgentDetail() {
  const [, params] = useRoute('/agents/:id');
  const agentId = params?.id ?? '';
  const [agent, setAgent] = useState<AgentInfo | null>(null);
  const [tab, setTab] = useState<'overview' | 'telegram' | 'slack'>('overview');
  const [error, setError] = useState('');

  async function refresh() {
    try {
      const data = await api.get<{ agent: AgentInfo }>(`/agents/${agentId}/detail`);
      setAgent(data.agent);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load agent');
    }
  }

  useEffect(() => { refresh(); }, [agentId]);

  if (error) {
    return (
      <div>
        <Link href="/" class="text-sm text-claw-600 hover:text-claw-700 mb-4 inline-block">&larr; Back to agents</Link>
        <div class="bg-red-50 text-red-700 px-4 py-3 rounded-lg text-sm">{error}</div>
      </div>
    );
  }

  if (!agent) return <div class="text-gray-400 text-sm">Loading...</div>;

  const tabs = [
    { key: 'overview' as const, label: 'Overview' },
    { key: 'telegram' as const, label: 'Telegram', badge: agent.telegramConnected ? '✓' : '' },
    { key: 'slack' as const, label: 'Slack', badge: agent.slackConnected ? '✓' : '' },
  ];

  return (
    <div>
      <Link href="/" class="text-sm text-claw-600 hover:text-claw-700 mb-4 inline-block">&larr; Back to agents</Link>
      <div class="flex items-center gap-3 mb-6">
        <h1 class="text-2xl font-bold">{agent.displayName}</h1>
        <span class={`text-xs font-medium px-2 py-0.5 rounded-full ${
          agent.status === 'active' ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-600'
        }`}>{agent.status}</span>
      </div>

      <div class="flex gap-1 mb-6 border-b border-gray-200">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            class={`px-4 py-2 text-sm font-medium border-b-2 transition-colors ${
              tab === t.key ? 'border-claw-500 text-claw-700' : 'border-transparent text-gray-500 hover:text-gray-700'
            }`}
          >
            {t.label} {t.badge && <span class="ml-1 text-green-500">{t.badge}</span>}
          </button>
        ))}
      </div>

      {tab === 'overview' && <OverviewTab agent={agent} onRefresh={refresh} />}
      {tab === 'telegram' && <TelegramTab agentId={agentId} connected={agent.telegramConnected} botUsername={agent.telegramBotUsername} onRefresh={refresh} />}
      {tab === 'slack' && <SlackTab agentId={agentId} connected={agent.slackConnected} appId={agent.slackAppId} botUsername={agent.slackBotUsername} onRefresh={refresh} />}
    </div>
  );
}

function OverviewTab({ agent, onRefresh }: { agent: AgentInfo; onRefresh: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(agent.displayName);
  const [desc, setDesc] = useState(agent.description);
  const [model, setModel] = useState(agent.model);

  async function save() {
    await api.patch(`/agents/${agent.agentId}`, { displayName: name, description: desc, model });
    setEditing(false);
    onRefresh();
  }

  return (
    <div class="bg-white rounded-xl border border-gray-200 p-6 max-w-xl">
      <div class="space-y-4">
        <div>
          <label class="block text-sm font-medium text-gray-500 mb-1">Display Name</label>
          {editing ? (
            <input value={name} onInput={(e) => setName((e.target as HTMLInputElement).value)} class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm" />
          ) : (
            <p class="text-sm">{agent.displayName}</p>
          )}
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-500 mb-1">Description</label>
          {editing ? (
            <textarea value={desc} onInput={(e) => setDesc((e.target as HTMLTextAreaElement).value)} rows={2} class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm resize-none" />
          ) : (
            <p class="text-sm text-gray-600">{agent.description || 'No description'}</p>
          )}
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-500 mb-1">Model</label>
          {editing ? (
            <select value={model} onChange={(e) => setModel((e.target as HTMLSelectElement).value)} class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm">
              <option value="us.anthropic.claude-sonnet-4-6">Claude Sonnet 4.6</option>
              <option value="us.anthropic.claude-opus-4-7">Claude Opus 4.7</option>
              <option value="us.anthropic.claude-haiku-4-5">Claude Haiku 4.5</option>
            </select>
          ) : (
            <p class="text-sm font-mono">{agent.model}</p>
          )}
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-500 mb-1">Created</label>
          <p class="text-sm text-gray-600">{agent.createdAt ? new Date(agent.createdAt).toLocaleString() : 'Built-in'}</p>
        </div>
        <div class="pt-3 border-t border-gray-100">
          {editing ? (
            <div class="flex gap-2">
              <button onClick={save} class="bg-claw-600 text-white px-4 py-1.5 rounded-lg text-sm font-medium hover:bg-claw-700">Save</button>
              <button onClick={() => setEditing(false)} class="border border-gray-300 px-4 py-1.5 rounded-lg text-sm hover:bg-gray-50">Cancel</button>
            </div>
          ) : (
            <button onClick={() => setEditing(true)} class="text-sm text-claw-600 hover:text-claw-700 font-medium">Edit</button>
          )}
        </div>
      </div>
    </div>
  );
}

function TelegramTab({ agentId, connected, botUsername, onRefresh }: { agentId: string; connected: boolean; botUsername?: string; onRefresh: () => void }) {
  const [token, setToken] = useState('');
  const [validating, setValidating] = useState(false);
  const [validated, setValidated] = useState<{ username: string; botId: number } | null>(null);
  const [validationError, setValidationError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  async function validate() {
    setValidating(true);
    setValidationError('');
    try {
      const r = await api.post<{ ok: boolean; username?: string; botId?: number; error?: string }>(`/agents/${agentId}/telegram/validate-token`, { token });
      if (r.ok && r.username) {
        setValidated({ username: r.username, botId: r.botId! });
      } else {
        setValidationError(r.error ?? 'Invalid token');
      }
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Validation failed');
    }
    setValidating(false);
  }

  async function connect() {
    setConnecting(true);
    try {
      await api.post(`/agents/${agentId}/telegram/connect`, { token, webhookDomain: window.location.host });
      onRefresh();
    } catch { /* ignore */ }
    setConnecting(false);
  }

  async function disconnect() {
    if (!confirm('Disconnect Telegram bot?')) return;
    setDisconnecting(true);
    try {
      await api.post(`/agents/${agentId}/telegram/disconnect`);
      onRefresh();
      setToken('');
      setValidated(null);
    } catch { /* ignore */ }
    setDisconnecting(false);
  }

  if (connected) {
    return (
      <div class="bg-white rounded-xl border border-gray-200 p-6 max-w-xl">
        <div class="flex items-center gap-3 mb-4">
          <div class="w-10 h-10 bg-blue-100 rounded-full flex items-center justify-center text-lg">📱</div>
          <div>
            <p class="font-medium text-green-700">Connected</p>
            {botUsername && <p class="text-sm text-gray-500">@{botUsername}</p>}
          </div>
        </div>
        <button
          onClick={disconnect}
          disabled={disconnecting}
          class="text-sm text-red-500 hover:text-red-700 font-medium disabled:opacity-50"
        >
          {disconnecting ? 'Disconnecting...' : 'Disconnect'}
        </button>
      </div>
    );
  }

  return (
    <div class="bg-white rounded-xl border border-gray-200 p-6 max-w-xl space-y-4">
      <h3 class="font-semibold">Connect Telegram Bot</h3>
      <div class="bg-blue-50 rounded-lg p-4 text-sm text-blue-800 space-y-2">
        <p class="font-medium">Setup steps:</p>
        <ol class="list-decimal list-inside space-y-1">
          <li>Open Telegram and message <span class="font-mono">@BotFather</span></li>
          <li>Send <span class="font-mono">/newbot</span> and follow the prompts</li>
          <li>Copy the bot token and paste it below</li>
        </ol>
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">Bot Token</label>
        <input
          value={token}
          onInput={(e) => { setToken((e.target as HTMLInputElement).value); setValidated(null); setValidationError(''); }}
          placeholder="123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11"
          class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-claw-500 outline-none"
        />
        {validationError && <p class="text-xs text-red-500 mt-1">{validationError}</p>}
      </div>
      {validated ? (
        <div class="space-y-3">
          <div class="bg-green-50 rounded-lg p-3 text-sm text-green-800">
            Bot found: <span class="font-medium">@{validated.username}</span>
          </div>
          <button
            onClick={connect}
            disabled={connecting}
            class="w-full bg-claw-600 text-white py-2 rounded-lg font-medium hover:bg-claw-700 transition-colors disabled:opacity-50"
          >
            {connecting ? 'Connecting...' : 'Connect Bot'}
          </button>
        </div>
      ) : (
        <button
          onClick={validate}
          disabled={validating || !token}
          class="w-full bg-gray-800 text-white py-2 rounded-lg font-medium hover:bg-gray-900 transition-colors disabled:opacity-50"
        >
          {validating ? 'Validating...' : 'Validate Token'}
        </button>
      )}
    </div>
  );
}

function SlackTab({ agentId, connected, appId, botUsername, onRefresh }: { agentId: string; connected: boolean; appId?: string; botUsername?: string; onRefresh: () => void }) {
  const [botToken, setBotToken] = useState('');
  const [signingSecret, setSigningSecret] = useState('');
  const [validating, setValidating] = useState(false);
  const [validated, setValidated] = useState<{ appId: string; botUsername: string } | null>(null);
  const [validationError, setValidationError] = useState('');
  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);

  async function downloadManifest() {
    try {
      const data = await api.get<{ manifest: object }>(`/agents/${agentId}/slack/manifest?domain=${window.location.host}`);
      const blob = new Blob([JSON.stringify(data.manifest, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${agentId}-slack-manifest.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch { /* ignore */ }
  }

  async function validate() {
    setValidating(true);
    setValidationError('');
    try {
      const r = await api.post<{ ok: boolean; appId?: string; botUsername?: string; error?: string }>(`/agents/${agentId}/slack/validate-token`, { botToken });
      if (r.ok && r.appId) {
        setValidated({ appId: r.appId, botUsername: r.botUsername ?? '' });
      } else {
        setValidationError(r.error ?? 'Invalid token');
      }
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'Validation failed');
    }
    setValidating(false);
  }

  async function connect() {
    setConnecting(true);
    try {
      await api.post(`/agents/${agentId}/slack/connect`, { botToken, signingSecret });
      onRefresh();
    } catch { /* ignore */ }
    setConnecting(false);
  }

  async function disconnect() {
    if (!confirm('Disconnect Slack app?')) return;
    setDisconnecting(true);
    try {
      await api.post(`/agents/${agentId}/slack/disconnect`);
      onRefresh();
      setBotToken('');
      setSigningSecret('');
      setValidated(null);
    } catch { /* ignore */ }
    setDisconnecting(false);
  }

  if (connected) {
    return (
      <div class="bg-white rounded-xl border border-gray-200 p-6 max-w-xl">
        <div class="flex items-center gap-3 mb-4">
          <div class="w-10 h-10 bg-purple-100 rounded-full flex items-center justify-center text-lg">💬</div>
          <div>
            <p class="font-medium text-green-700">Connected</p>
            {botUsername && <p class="text-sm text-gray-500">{botUsername}</p>}
            {appId && <p class="text-xs text-gray-400">App ID: {appId}</p>}
          </div>
        </div>
        <button
          onClick={disconnect}
          disabled={disconnecting}
          class="text-sm text-red-500 hover:text-red-700 font-medium disabled:opacity-50"
        >
          {disconnecting ? 'Disconnecting...' : 'Disconnect'}
        </button>
      </div>
    );
  }

  return (
    <div class="bg-white rounded-xl border border-gray-200 p-6 max-w-xl space-y-4">
      <h3 class="font-semibold">Connect Slack App</h3>
      <div class="bg-purple-50 rounded-lg p-4 text-sm text-purple-800 space-y-2">
        <p class="font-medium">Setup steps:</p>
        <ol class="list-decimal list-inside space-y-1">
          <li>Download the app manifest below</li>
          <li>Go to <span class="font-mono">api.slack.com/apps</span> and click "Create New App"</li>
          <li>Choose "From a manifest" and paste the JSON</li>
          <li>Install the app to your workspace</li>
          <li>Copy the Bot Token and Signing Secret below</li>
        </ol>
      </div>
      <button
        onClick={downloadManifest}
        class="w-full border border-purple-300 text-purple-700 py-2 rounded-lg text-sm font-medium hover:bg-purple-50 transition-colors"
      >
        Download App Manifest
      </button>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">Bot Token</label>
        <input
          value={botToken}
          onInput={(e) => { setBotToken((e.target as HTMLInputElement).value); setValidated(null); setValidationError(''); }}
          placeholder="xoxb-..."
          class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-claw-500 outline-none"
        />
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">Signing Secret</label>
        <input
          value={signingSecret}
          onInput={(e) => setSigningSecret((e.target as HTMLInputElement).value)}
          placeholder="abc123..."
          type="password"
          class="w-full px-3 py-2 border border-gray-300 rounded-lg text-sm font-mono focus:ring-2 focus:ring-claw-500 outline-none"
        />
      </div>
      {validationError && <p class="text-xs text-red-500">{validationError}</p>}
      {validated ? (
        <div class="space-y-3">
          <div class="bg-green-50 rounded-lg p-3 text-sm text-green-800">
            App found: <span class="font-medium">{validated.appId}</span>
          </div>
          <button
            onClick={connect}
            disabled={connecting || !signingSecret}
            class="w-full bg-claw-600 text-white py-2 rounded-lg font-medium hover:bg-claw-700 transition-colors disabled:opacity-50"
          >
            {connecting ? 'Connecting...' : 'Connect App'}
          </button>
        </div>
      ) : (
        <button
          onClick={validate}
          disabled={validating || !botToken}
          class="w-full bg-gray-800 text-white py-2 rounded-lg font-medium hover:bg-gray-900 transition-colors disabled:opacity-50"
        >
          {validating ? 'Validating...' : 'Validate Token'}
        </button>
      )}
    </div>
  );
}

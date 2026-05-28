import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Skeleton } from '../components/Skeleton';
import { Modal } from '../components/Modal';
import { toast } from '../components/Toast';
import { setTheme, themePreference } from '../lib/theme';

interface TierInfo {
  tier: number;
  label: string;
  dailyCostCapUsd: number;
}

interface TokenInfo {
  hashPrefix: string;
  label: string;
  createdAt: string;
  lastUsedAt: string;
  active: boolean;
}

export function Settings() {
  const [tier, setTierInfo] = useState<TierInfo | null>(null);
  const [costToday, setCostToday] = useState<number>(0);
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [currentTheme, setCurrentTheme] = useState(themePreference.value);

  function load() {
    Promise.all([
      api.get<TierInfo>('/tier'),
      api.get<{ costUsd: number }>('/cost-today'),
      api.get<{ tokens: TokenInfo[] }>('/tokens'),
    ]).then(([t, c, tk]) => {
      setTierInfo(t);
      setCostToday(c.costUsd);
      setTokens(tk.tokens);
    }).catch(() => {}).finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  async function createToken() {
    if (!newLabel.trim()) return;
    setCreating(true);
    try {
      const res = await api.post<{ token: string; hashPrefix: string }>('/tokens', { label: newLabel.trim() });
      setNewToken(res.token);
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setCreating(false);
  }

  async function revokeToken(prefix: string) {
    try {
      await api.del(`/tokens/${prefix}`);
      toast('Token revoked', 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
  }

  function handleExport(endpoint: string, filename: string) {
    const token = localStorage.getItem('cce_token') ?? '';
    window.open(`/api/${endpoint}?format=csv`, '_blank');
    void fetch(`/api/${endpoint}`, { headers: { Authorization: `Bearer ${token}` } })
      .then((r) => r.blob())
      .then((b) => {
        const url = URL.createObjectURL(b);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
      });
  }

  const capPct = tier ? Math.min(100, Math.round((costToday / tier.dailyCostCapUsd) * 100)) : 0;

  return (
    <div>
      <div class="mb-8">
        <h1 class="text-display-sm text-primary font-bold">Settings</h1>
        <p class="text-body-sm text-secondary mt-1">Account configuration and data export</p>
      </div>

      {loading ? (
        <div class="space-y-6 max-w-2xl">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} class="bg-surface border border-border rounded-xl p-6">
              <Skeleton height="16px" width="30%" class="mb-3" />
              <Skeleton height="32px" width="60%" />
            </div>
          ))}
        </div>
      ) : (
        <div class="space-y-6 max-w-2xl">
          <div class="bg-surface border border-border rounded-xl p-6">
            <h2 class="text-heading-sm font-semibold mb-4">Account</h2>
            <div class="grid grid-cols-2 gap-4">
              <div>
                <p class="text-caption text-muted">Tier</p>
                <p class="text-body font-medium text-primary">{tier?.label ?? 'Standard'}</p>
              </div>
              <div>
                <p class="text-caption text-muted">Region</p>
                <p class="text-body font-medium text-primary">us-east-1</p>
              </div>
            </div>
          </div>

          <div class="bg-surface border border-border rounded-xl p-6">
            <h2 class="text-heading-sm font-semibold mb-4">Daily Cost Cap</h2>
            <div class="flex items-center gap-4 mb-3">
              <span class="text-body-sm text-primary font-medium">${costToday.toFixed(2)}</span>
              <span class="text-body-sm text-muted">of ${tier?.dailyCostCapUsd?.toFixed(2) ?? '50.00'}</span>
            </div>
            <div class="w-full h-2 bg-bg-elevated rounded-full overflow-hidden">
              <div
                class={`h-full rounded-full transition-all ${capPct > 80 ? 'bg-danger' : capPct > 50 ? 'bg-warning' : 'bg-success'}`}
                style={{ width: `${capPct}%` }}
              />
            </div>
            <p class="text-caption text-muted mt-1">{capPct}% used</p>
          </div>

          <div class="bg-surface border border-border rounded-xl p-6">
            <div class="flex items-center justify-between mb-4">
              <h2 class="text-heading-sm font-semibold">API Access</h2>
              <Button variant="primary" size="sm" onClick={() => { setCreateOpen(true); setNewLabel(''); setNewToken(null); }}>
                Create Token
              </Button>
            </div>
            {tokens.length === 0 ? (
              <p class="text-body-sm text-muted">No tokens configured. Create one to enable API access.</p>
            ) : (
              <table class="w-full text-left">
                <thead>
                  <tr class="border-b border-border">
                    <th class="py-2 text-caption text-muted font-medium">Label</th>
                    <th class="py-2 text-caption text-muted font-medium">Created</th>
                    <th class="py-2 text-caption text-muted font-medium">Last Used</th>
                    <th class="py-2 text-caption text-muted font-medium">Status</th>
                    <th class="py-2"></th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-border">
                  {tokens.map((t) => (
                    <tr key={t.hashPrefix}>
                      <td class="py-2 text-body-sm text-primary">{t.label}</td>
                      <td class="py-2 text-body-sm text-secondary">{new Date(t.createdAt).toLocaleDateString()}</td>
                      <td class="py-2 text-body-sm text-secondary">{new Date(t.lastUsedAt).toLocaleDateString()}</td>
                      <td class="py-2"><Badge variant={t.active ? 'success' : 'danger'}>{t.active ? 'Active' : 'Revoked'}</Badge></td>
                      <td class="py-2">
                        {t.active && (
                          <button onClick={() => revokeToken(t.hashPrefix)} class="text-caption text-danger hover:underline">Revoke</button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div class="bg-surface border border-border rounded-xl p-6">
            <h2 class="text-heading-sm font-semibold mb-4">Theme</h2>
            <div class="flex gap-2">
              {(['dark', 'light', 'system'] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => { setTheme(t); setCurrentTheme(t); }}
                  class={`px-4 py-2 rounded-lg text-body-sm font-medium transition-colors ${currentTheme === t ? 'bg-primary text-inverse' : 'bg-bg-elevated text-secondary hover:bg-surface-hover'}`}
                >
                  {t.charAt(0).toUpperCase() + t.slice(1)}
                </button>
              ))}
            </div>
          </div>

          <div class="bg-surface border border-border rounded-xl p-6">
            <h2 class="text-heading-sm font-semibold mb-4">Data Export</h2>
            <div class="flex gap-3">
              <Button variant="secondary" size="sm" onClick={() => handleExport('audit/export?days=7', `audit-${new Date().toISOString().slice(0, 10)}.csv`)}>
                Export Audit Log
              </Button>
              <Button variant="secondary" size="sm" onClick={() => handleExport('usage/export?days=7', `usage-${new Date().toISOString().slice(0, 10)}.csv`)}>
                Export Usage
              </Button>
              <Button variant="secondary" size="sm" onClick={() => handleExport('sessions/export', `sessions-${new Date().toISOString().slice(0, 10)}.csv`)}>
                Export Sessions
              </Button>
            </div>
          </div>

          <div class="bg-surface border border-border rounded-xl p-6">
            <h2 class="text-heading-sm font-semibold mb-4">Onboarding</h2>
            <Button variant="ghost" size="sm" onClick={() => { localStorage.removeItem('cce_onboarded'); window.location.reload(); }}>
              Restart tour
            </Button>
          </div>
        </div>
      )}

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title="Create API Token">
        <div class="space-y-4">
          {newToken ? (
            <>
              <p class="text-body-sm text-secondary">Copy this token now. It will not be shown again.</p>
              <div class="bg-bg-elevated border border-border rounded-lg p-3">
                <code class="text-body-sm text-primary break-all font-mono">{newToken}</code>
              </div>
              <Button
                onClick={() => { navigator.clipboard.writeText(newToken); toast('Copied', 'success'); }}
              >
                Copy to clipboard
              </Button>
            </>
          ) : (
            <>
              <div>
                <label class="block text-caption text-secondary font-medium mb-1">Token label</label>
                <input
                  value={newLabel}
                  onInput={(e) => setNewLabel((e.target as HTMLInputElement).value)}
                  placeholder="e.g. Mark's token"
                  class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50"
                  autoFocus
                />
              </div>
              <div class="flex gap-3 justify-end">
                <Button variant="secondary" onClick={() => setCreateOpen(false)}>Cancel</Button>
                <Button loading={creating} onClick={createToken}>Create</Button>
              </div>
            </>
          )}
        </div>
      </Modal>
    </div>
  );
}

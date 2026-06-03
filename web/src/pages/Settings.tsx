import { useState, useEffect } from 'preact/hooks';
import { api, type CostCap } from '../lib/api';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Skeleton } from '../components/Skeleton';
import { Modal } from '../components/Modal';
import { Select } from '../components/Select';
import { toast } from '../components/Toast';
import {
  setTheme,
  themePreference,
  setBrand,
  refreshBrand,
  DEFAULT_PRIMARY,
  DEFAULT_ACCENT,
  DEFAULT_COMPANY_NAME,
} from '../lib/theme';

type Role = 'viewer' | 'operator' | 'admin';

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
  role: Role;
  expiresAt: string | null;
}

const ROLE_OPTIONS: { value: Role; label: string }[] = [
  { value: 'viewer', label: 'Viewer — read-only' },
  { value: 'operator', label: 'Operator — day-to-day mutations' },
  { value: 'admin', label: 'Admin — full control' },
];

const EXPIRY_OPTIONS: { value: string; label: string }[] = [
  { value: '0', label: 'Never expires' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
];

const ROLE_BADGE: Record<Role, 'success' | 'info' | 'default'> = {
  admin: 'success',
  operator: 'info',
  viewer: 'default',
};

function formatExpiry(expiresAt: string | null): { text: string; expired: boolean } {
  if (!expiresAt) return { text: 'Never', expired: false };
  const ts = Date.parse(expiresAt);
  if (!Number.isFinite(ts)) return { text: 'Never', expired: false };
  if (ts <= Date.now()) return { text: 'Expired', expired: true };
  return { text: new Date(ts).toLocaleDateString(), expired: false };
}

export function Settings() {
  const [tier, setTierInfo] = useState<TierInfo | null>(null);
  const [costToday, setCostToday] = useState<number>(0);
  const [tokens, setTokens] = useState<TokenInfo[]>([]);
  const [myRole, setMyRole] = useState<Role>('viewer');
  const [loading, setLoading] = useState(true);
  const [createOpen, setCreateOpen] = useState(false);
  const [newLabel, setNewLabel] = useState('');
  const [newRole, setNewRole] = useState<Role>('operator');
  const [newExpiry, setNewExpiry] = useState('0');
  const [newToken, setNewToken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [currentTheme, setCurrentTheme] = useState(themePreference.value);
  const [costCap, setCostCap] = useState<CostCap | null>(null);
  const [capInput, setCapInput] = useState('');
  const [savingCap, setSavingCap] = useState(false);
  const [idleInput, setIdleInput] = useState('');
  const [savingIdle, setSavingIdle] = useState(false);
  const [brandName, setBrandName] = useState('');
  const [brandLogo, setBrandLogo] = useState('');
  const [brandPrimary, setBrandPrimary] = useState('');
  const [brandAccent, setBrandAccent] = useState('');
  const [savingBrand, setSavingBrand] = useState(false);

  const isAdmin = myRole === 'admin';

  // A blank field means "use the default". Color inputs render a value, so we
  // show the default hex when nothing is configured but treat that as unset.
  const primaryValue = brandPrimary || DEFAULT_PRIMARY;
  const accentValue = brandAccent || DEFAULT_ACCENT;

  function load() {
    // Each call is independent so an admin-only 403 on /tokens (for a
    // viewer/operator) doesn't blank the rest of the page.
    Promise.allSettled([
      api.get<TierInfo>('/tier'),
      api.get<{ costUsd: number }>('/cost-today'),
      api.get<{ role: Role }>('/whoami'),
      api.get<{ tokens: TokenInfo[] }>('/tokens'),
      api.costCap.get(),
      api.config.get('session', 'idle_minutes'),
      // refreshBrand syncs the live theme + localStorage cache and returns the
      // resolved brand, which we mirror into the form fields below.
      refreshBrand(),
    ]).then(([t, c, who, tk, cap, idle, br]) => {
      if (t.status === 'fulfilled') setTierInfo(t.value);
      if (c.status === 'fulfilled') setCostToday(c.value.costUsd);
      if (who.status === 'fulfilled') setMyRole(who.value.role);
      if (tk.status === 'fulfilled') setTokens(tk.value.tokens);
      if (cap.status === 'fulfilled') {
        setCostCap(cap.value);
        setCapInput(String(cap.value.dailyCapUsd));
      }
      if (idle.status === 'fulfilled' && idle.value.value != null) {
        setIdleInput(idle.value.value);
      }
      if (br.status === 'fulfilled') {
        setBrandName(br.value.companyName ?? '');
        setBrandLogo(br.value.logoUrl ?? '');
        setBrandPrimary(br.value.primaryColor ?? '');
        setBrandAccent(br.value.accentColor ?? '');
      }
    }).finally(() => setLoading(false));
  }

  async function saveCostCap() {
    const next = Number(capInput);
    if (!Number.isFinite(next) || next <= 0) {
      toast('Enter a cost cap greater than zero', 'error');
      return;
    }
    setSavingCap(true);
    try {
      const updated = await api.costCap.set(next);
      setCostCap(updated);
      setCapInput(String(updated.dailyCapUsd));
      toast('Daily cost cap updated', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setSavingCap(false);
  }

  async function saveIdleTimeout() {
    const next = Number(idleInput);
    if (!Number.isInteger(next) || next <= 0) {
      toast('Enter an idle timeout in whole minutes', 'error');
      return;
    }
    setSavingIdle(true);
    try {
      await api.config.set('session', 'idle_minutes', String(next));
      toast('Session idle timeout updated', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setSavingIdle(false);
  }

  async function saveBranding() {
    const name = brandName.trim();
    const logo = brandLogo.trim();
    const primary = brandPrimary.trim();
    const accent = brandAccent.trim();

    const hexRe = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
    if (primary && !hexRe.test(primary)) {
      toast('Primary color must be a hex value like #6366f1', 'error');
      return;
    }
    if (accent && !hexRe.test(accent)) {
      toast('Accent color must be a hex value like #06b6d4', 'error');
      return;
    }
    if (logo && !/^https?:\/\//i.test(logo)) {
      toast('Logo URL must start with http:// or https://', 'error');
      return;
    }

    setSavingBrand(true);
    try {
      // Persist every key (empty string clears it server-side back to default).
      await Promise.all([
        api.config.set('branding', 'company_name', name),
        api.config.set('branding', 'logo_url', logo),
        api.config.set('branding', 'primary_color', primary),
        api.config.set('branding', 'accent_color', accent),
      ]);
      // Apply live so the header + theme update without a reload.
      setBrand({
        companyName: name || null,
        logoUrl: logo || null,
        primaryColor: primary || null,
        accentColor: accent || null,
      });
      toast('Branding updated', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setSavingBrand(false);
  }

  function resetBranding() {
    setBrandName('');
    setBrandLogo('');
    setBrandPrimary('');
    setBrandAccent('');
  }

  useEffect(() => { load(); }, []);

  async function createToken() {
    if (!newLabel.trim()) return;
    setCreating(true);
    try {
      const expiresInDays = Number(newExpiry);
      const res = await api.post<{ token: string; hashPrefix: string }>('/tokens', {
        label: newLabel.trim(),
        role: newRole,
        ...(expiresInDays > 0 ? { expiresInDays } : {}),
      });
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

  // Prefer the effective cap from the runtime-config backed /cost-cap endpoint;
  // fall back to the tier default if it has not resolved yet.
  const effectiveCap = costCap?.dailyCapUsd ?? tier?.dailyCostCapUsd ?? 50;
  const capPct = effectiveCap > 0 ? Math.min(100, Math.round((costToday / effectiveCap) * 100)) : 0;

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
            <div class="grid grid-cols-3 gap-4">
              <div>
                <p class="text-caption text-muted">Tier</p>
                <p class="text-body font-medium text-primary">{tier?.label ?? 'Standard'}</p>
              </div>
              <div>
                <p class="text-caption text-muted">Region</p>
                <p class="text-body font-medium text-primary">us-east-1</p>
              </div>
              <div>
                <p class="text-caption text-muted">Your access</p>
                <Badge variant={ROLE_BADGE[myRole]} class="mt-0.5">{myRole}</Badge>
              </div>
            </div>
          </div>

          <div class="bg-surface border border-border rounded-xl p-6">
            <div class="flex items-center justify-between mb-4">
              <h2 class="text-heading-sm font-semibold">Daily Cost Cap</h2>
              {costCap && (
                <Badge variant={costCap.source === 'runtime-config' ? 'info' : 'default'}>
                  {costCap.source === 'runtime-config' ? 'Custom override' : 'Default'}
                </Badge>
              )}
            </div>
            <div class="flex items-center gap-4 mb-3">
              <span class="text-body-sm text-primary font-medium">${costToday.toFixed(2)}</span>
              <span class="text-body-sm text-muted">of ${effectiveCap.toFixed(2)}</span>
            </div>
            <div class="w-full h-2 bg-bg-elevated rounded-full overflow-hidden">
              <div
                class={`h-full rounded-full transition-all ${capPct > 80 ? 'bg-danger' : capPct > 50 ? 'bg-warning' : 'bg-success'}`}
                style={{ width: `${capPct}%` }}
              />
            </div>
            <p class="text-caption text-muted mt-1">{capPct}% used</p>
            {isAdmin && (
              <div class="mt-4 pt-4 border-t border-border">
                <label class="block text-caption text-secondary font-medium mb-1">Effective cap (USD / day)</label>
                <div class="flex items-end gap-3">
                  <div class="relative flex-1 max-w-[200px]">
                    <span class="absolute left-3 top-1/2 -translate-y-1/2 text-body-sm text-muted">$</span>
                    <input
                      type="number"
                      min="1"
                      step="0.01"
                      value={capInput}
                      onInput={(e) => setCapInput((e.target as HTMLInputElement).value)}
                      class="w-full bg-bg-elevated border border-border rounded-lg pl-7 pr-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50"
                    />
                  </div>
                  <Button size="sm" loading={savingCap} onClick={saveCostCap}>Save</Button>
                </div>
                <p class="text-caption text-muted mt-2">Applies fleet-wide within ~30 seconds. Tier default is ${tier?.dailyCostCapUsd?.toFixed(2) ?? '50.00'}.</p>
              </div>
            )}
          </div>

          {isAdmin && (
            <div class="bg-surface border border-border rounded-xl p-6">
              <h2 class="text-heading-sm font-semibold mb-4">Session Idle Timeout</h2>
              <p class="text-body-sm text-secondary mb-4">Minutes a session can stay idle before it is closed. Applies fleet-wide within ~30 seconds.</p>
              <div class="flex items-end gap-3">
                <div class="max-w-[200px]">
                  <label class="block text-caption text-secondary font-medium mb-1">Idle timeout (minutes)</label>
                  <input
                    type="number"
                    min="1"
                    step="1"
                    value={idleInput}
                    onInput={(e) => setIdleInput((e.target as HTMLInputElement).value)}
                    placeholder="e.g. 30"
                    class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>
                <Button size="sm" loading={savingIdle} onClick={saveIdleTimeout}>Save</Button>
              </div>
            </div>
          )}

          <div class="bg-surface border border-border rounded-xl p-6">
            <div class="flex items-center justify-between mb-4">
              <h2 class="text-heading-sm font-semibold">API Access</h2>
              {isAdmin && (
                <Button variant="primary" size="sm" onClick={() => { setCreateOpen(true); setNewLabel(''); setNewRole('operator'); setNewExpiry('0'); setNewToken(null); }}>
                  Create Token
                </Button>
              )}
            </div>
            {!isAdmin ? (
              <p class="text-body-sm text-muted">Token management requires an admin token. Your current access is <span class="font-medium text-secondary">{myRole}</span>.</p>
            ) : tokens.length === 0 ? (
              <p class="text-body-sm text-muted">No tokens configured. Create one to enable API access.</p>
            ) : (
              <table class="w-full text-left">
                <thead>
                  <tr class="border-b border-border">
                    <th class="py-2 text-caption text-muted font-medium">Label</th>
                    <th class="py-2 text-caption text-muted font-medium">Role</th>
                    <th class="py-2 text-caption text-muted font-medium">Created</th>
                    <th class="py-2 text-caption text-muted font-medium">Last Used</th>
                    <th class="py-2 text-caption text-muted font-medium">Expires</th>
                    <th class="py-2 text-caption text-muted font-medium">Status</th>
                    <th class="py-2"></th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-border">
                  {tokens.map((t) => {
                    const exp = formatExpiry(t.expiresAt);
                    return (
                      <tr key={t.hashPrefix}>
                        <td class="py-2 text-body-sm text-primary">{t.label}</td>
                        <td class="py-2"><Badge variant={ROLE_BADGE[t.role]}>{t.role}</Badge></td>
                        <td class="py-2 text-body-sm text-secondary">{new Date(t.createdAt).toLocaleDateString()}</td>
                        <td class="py-2 text-body-sm text-secondary">{new Date(t.lastUsedAt).toLocaleDateString()}</td>
                        <td class={`py-2 text-body-sm ${exp.expired ? 'text-danger' : 'text-secondary'}`}>{exp.text}</td>
                        <td class="py-2"><Badge variant={t.active ? 'success' : 'danger'}>{t.active ? 'Active' : 'Revoked'}</Badge></td>
                        <td class="py-2">
                          {t.active && (
                            <button onClick={() => revokeToken(t.hashPrefix)} class="text-caption text-danger hover:underline">Revoke</button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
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
            <h2 class="text-heading-sm font-semibold mb-1">Branding</h2>
            <p class="text-body-sm text-secondary mb-4">
              White-label the dashboard. Company name and logo show in the header; the colors drive the theme. Leave a field blank to use the default.
            </p>
            {!isAdmin ? (
              <p class="text-body-sm text-muted">
                Branding requires an admin token. Your current access is <span class="font-medium text-secondary">{myRole}</span>.
              </p>
            ) : (
              <div class="space-y-4">
                <div>
                  <label class="block text-caption text-secondary font-medium mb-1">Company name</label>
                  <input
                    value={brandName}
                    onInput={(e) => setBrandName((e.target as HTMLInputElement).value)}
                    placeholder={DEFAULT_COMPANY_NAME}
                    class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>
                <div>
                  <label class="block text-caption text-secondary font-medium mb-1">Logo URL</label>
                  <input
                    value={brandLogo}
                    onInput={(e) => setBrandLogo((e.target as HTMLInputElement).value)}
                    placeholder="https://example.com/logo.svg"
                    class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>
                <div class="grid grid-cols-2 gap-4">
                  <div>
                    <label class="block text-caption text-secondary font-medium mb-1">Primary color</label>
                    <div class="flex items-center gap-2">
                      <input
                        type="color"
                        value={primaryValue}
                        onInput={(e) => setBrandPrimary((e.target as HTMLInputElement).value)}
                        aria-label="Primary color"
                        class="h-9 w-10 rounded-lg border border-border bg-bg-elevated cursor-pointer p-0.5"
                      />
                      <input
                        value={brandPrimary}
                        onInput={(e) => setBrandPrimary((e.target as HTMLInputElement).value)}
                        placeholder={DEFAULT_PRIMARY}
                        class="flex-1 bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm font-mono outline-none focus:ring-2 focus:ring-primary/50"
                      />
                    </div>
                  </div>
                  <div>
                    <label class="block text-caption text-secondary font-medium mb-1">Accent color</label>
                    <div class="flex items-center gap-2">
                      <input
                        type="color"
                        value={accentValue}
                        onInput={(e) => setBrandAccent((e.target as HTMLInputElement).value)}
                        aria-label="Accent color"
                        class="h-9 w-10 rounded-lg border border-border bg-bg-elevated cursor-pointer p-0.5"
                      />
                      <input
                        value={brandAccent}
                        onInput={(e) => setBrandAccent((e.target as HTMLInputElement).value)}
                        placeholder={DEFAULT_ACCENT}
                        class="flex-1 bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm font-mono outline-none focus:ring-2 focus:ring-primary/50"
                      />
                    </div>
                  </div>
                </div>
                <div class="flex gap-3 pt-1">
                  <Button size="sm" loading={savingBrand} onClick={saveBranding}>Save branding</Button>
                  <Button variant="ghost" size="sm" onClick={resetBranding}>Reset to defaults</Button>
                </div>
                <p class="text-caption text-muted">Reset clears the fields. Click Save branding to persist the change.</p>
              </div>
            )}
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
              <div class="grid grid-cols-2 gap-3">
                <div>
                  <label class="block text-caption text-secondary font-medium mb-1">Role</label>
                  <Select value={newRole} onChange={(v) => setNewRole(v as Role)} options={ROLE_OPTIONS} class="w-full" />
                </div>
                <div>
                  <label class="block text-caption text-secondary font-medium mb-1">Expiry</label>
                  <Select value={newExpiry} onChange={setNewExpiry} options={EXPIRY_OPTIONS} class="w-full" />
                </div>
              </div>
              <p class="text-caption text-muted">
                {newRole === 'viewer' && 'Read-only access to all dashboard data.'}
                {newRole === 'operator' && 'Can run day-to-day mutations, but not flip kill switches or manage tokens.'}
                {newRole === 'admin' && 'Full control, including kill switches, panic, and token management.'}
              </p>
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

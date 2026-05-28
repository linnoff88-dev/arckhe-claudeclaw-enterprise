import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Select } from '../components/Select';
import { Skeleton } from '../components/Skeleton';
import { toast } from '../components/Toast';

interface ExfilPattern {
  id: string;
  name: string;
  regex: string;
  severity: 'block' | 'warn';
  enabled: boolean;
  builtin?: boolean;
}

interface ScanMatch {
  patternId: string;
  patternName: string;
  severity: 'block' | 'warn';
  snippet: string;
}

interface ScanResult {
  blocked: boolean;
  matches: ScanMatch[];
  scannedBytes: number;
  truncated: boolean;
}

const SEVERITY_OPTIONS = [
  { value: 'block', label: 'Block (hard fail the response)' },
  { value: 'warn', label: 'Warn (log only)' },
];

export function DLP() {
  const [patterns, setPatterns] = useState<ExfilPattern[]>([]);
  const [loading, setLoading] = useState(true);

  const [sample, setSample] = useState('');
  const [scanning, setScanning] = useState(false);
  const [result, setResult] = useState<ScanResult | null>(null);

  // New custom pattern form.
  const [nid, setNid] = useState('');
  const [nname, setNname] = useState('');
  const [nregex, setNregex] = useState('');
  const [nseverity, setNseverity] = useState<'block' | 'warn'>('block');
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);

  function load() {
    api.get<{ patterns: ExfilPattern[] }>('/dlp/patterns')
      .then((d) => setPatterns(d.patterns))
      .catch((err) => toast(err instanceof Error ? err.message : 'Failed to load patterns', 'error'))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  async function scan() {
    if (!sample.trim()) return;
    setScanning(true);
    setResult(null);
    try {
      const r = await api.post<ScanResult>('/dlp/test', { text: sample });
      setResult(r);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Scan failed', 'error');
    }
    setScanning(false);
  }

  async function addPattern() {
    if (!nid.trim() || !nname.trim() || !nregex.trim()) return;
    setAdding(true);
    try {
      await api.post('/dlp/patterns', {
        id: nid.trim(),
        name: nname.trim(),
        regex: nregex,
        severity: nseverity,
      });
      toast(`Pattern "${nname.trim()}" saved`, 'success');
      setNid(''); setNname(''); setNregex(''); setNseverity('block');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save pattern', 'error');
    }
    setAdding(false);
  }

  async function removePattern(id: string) {
    setRemoving(id);
    try {
      await api.del(`/dlp/patterns/${encodeURIComponent(id)}`);
      toast('Pattern removed', 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to remove pattern', 'error');
    }
    setRemoving(null);
  }

  const blockCount = patterns.filter((p) => p.severity === 'block').length;
  const warnCount = patterns.filter((p) => p.severity === 'warn').length;
  const customCount = patterns.filter((p) => p.builtin === false).length;

  return (
    <div>
      <div class="mb-6">
        <h1 class="text-display-sm text-primary font-bold">DLP & Exfil Guard</h1>
        <p class="text-body-sm text-secondary mt-1">
          Data-loss prevention patterns scanned on outbound agent content.
          {!loading && ` ${patterns.length} active (${blockCount} block, ${warnCount} warn, ${customCount} custom).`}
        </p>
      </div>

      <section class="mb-8">
        <h2 class="text-heading-sm font-semibold text-secondary mb-4 uppercase tracking-wider">Active patterns</h2>
        {loading ? (
          <div class="space-y-2">
            {Array.from({ length: 5 }).map((_, i) => (
              <Skeleton key={i} height="44px" width="100%" />
            ))}
          </div>
        ) : patterns.length === 0 ? (
          <div class="bg-surface border border-border rounded-xl p-5 text-body-sm text-muted">
            No patterns active. The exfil guard may be disabled via a kill switch.
          </div>
        ) : (
          <div class="bg-surface border border-border rounded-xl overflow-hidden">
            <table class="w-full text-body-sm">
              <thead>
                <tr class="border-b border-border text-left text-caption text-muted uppercase tracking-wider">
                  <th class="px-4 py-2 font-medium">Pattern</th>
                  <th class="px-4 py-2 font-medium">Source</th>
                  <th class="px-4 py-2 font-medium">Severity</th>
                  <th class="px-4 py-2 font-medium">Regex</th>
                  <th class="px-4 py-2 font-medium w-px"></th>
                </tr>
              </thead>
              <tbody>
                {patterns.map((p) => (
                  <tr key={p.id} class="border-b border-border last:border-0">
                    <td class="px-4 py-2.5 text-primary font-medium">{p.name}</td>
                    <td class="px-4 py-2.5">
                      <Badge variant={p.builtin === false ? 'info' : 'muted'}>
                        {p.builtin === false ? 'custom' : 'built-in'}
                      </Badge>
                    </td>
                    <td class="px-4 py-2.5">
                      <Badge variant={p.severity === 'block' ? 'danger' : 'warning'}>{p.severity}</Badge>
                    </td>
                    <td class="px-4 py-2.5 font-mono text-caption text-secondary truncate max-w-[360px]" title={p.regex}>{p.regex}</td>
                    <td class="px-4 py-2.5 text-right">
                      {p.builtin === false && (
                        <Button
                          size="sm"
                          variant="ghost"
                          loading={removing === p.id}
                          onClick={() => removePattern(p.id)}
                        >
                          Remove
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section class="mb-8">
        <h2 class="text-heading-sm font-semibold text-secondary mb-4 uppercase tracking-wider">Add a custom pattern</h2>
        <div class="bg-surface border border-border rounded-xl p-5">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-caption text-secondary font-medium mb-1">ID</label>
              <input
                value={nid}
                onInput={(e) => setNid((e.target as HTMLInputElement).value)}
                placeholder="internal_ticket_id"
                class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm font-mono text-primary placeholder:text-muted outline-none focus:ring-1 focus:ring-accent"
              />
              <p class="text-overline text-muted mt-1">lowercase, digits, _ or -</p>
            </div>
            <div>
              <label class="block text-caption text-secondary font-medium mb-1">Name</label>
              <input
                value={nname}
                onInput={(e) => setNname((e.target as HTMLInputElement).value)}
                placeholder="Internal Ticket ID"
                class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm text-primary placeholder:text-muted outline-none focus:ring-1 focus:ring-accent"
              />
            </div>
          </div>
          <div class="mt-4">
            <label class="block text-caption text-secondary font-medium mb-1">Regex</label>
            <input
              value={nregex}
              onInput={(e) => setNregex((e.target as HTMLInputElement).value)}
              placeholder="ACME-[0-9]{6}"
              class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm font-mono text-primary placeholder:text-muted outline-none focus:ring-1 focus:ring-accent"
            />
          </div>
          <div class="mt-4 flex items-end justify-between gap-4">
            <div class="w-full max-w-xs">
              <label class="block text-caption text-secondary font-medium mb-1">Severity</label>
              <Select
                value={nseverity}
                onChange={(v) => setNseverity(v as 'block' | 'warn')}
                options={SEVERITY_OPTIONS}
              />
            </div>
            <Button
              loading={adding}
              disabled={!nid.trim() || !nname.trim() || !nregex.trim()}
              onClick={addPattern}
            >
              Save pattern
            </Button>
          </div>
          <p class="text-caption text-muted mt-3">
            Custom patterns apply across all workers within about 30 seconds. They are additive to the built-in set
            and can be disabled in bulk via the exfil_custom_patterns_disabled kill switch.
          </p>
        </div>
      </section>

      <section>
        <h2 class="text-heading-sm font-semibold text-secondary mb-4 uppercase tracking-wider">Test a payload</h2>
        <div class="bg-surface border border-border rounded-xl p-5 max-w-2xl">
          <textarea
            value={sample}
            onInput={(e) => setSample((e.target as HTMLTextAreaElement).value)}
            placeholder="Paste text to scan against the active patterns..."
            rows={6}
            class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm font-mono text-primary placeholder:text-muted outline-none focus:ring-1 focus:ring-accent resize-y"
          />
          <div class="flex items-center justify-between mt-3">
            <span class="text-caption text-muted">{sample.length} chars</span>
            <Button size="sm" loading={scanning} disabled={!sample.trim()} onClick={scan}>Scan</Button>
          </div>

          {result && (
            <div class="mt-4 pt-4 border-t border-border">
              <div class="flex items-center gap-2 mb-3">
                <Badge variant={result.blocked ? 'danger' : 'success'}>
                  {result.blocked ? 'Would be blocked' : 'Clean'}
                </Badge>
                <span class="text-caption text-muted">
                  {result.scannedBytes} bytes scanned{result.truncated ? ', truncated' : ''}
                </span>
              </div>
              {result.matches.length === 0 ? (
                <p class="text-caption text-muted">No patterns matched.</p>
              ) : (
                <ul class="space-y-1.5">
                  {result.matches.map((m, i) => (
                    <li key={i} class="flex items-center gap-2 text-caption">
                      <Badge variant={m.severity === 'block' ? 'danger' : 'warning'}>{m.severity}</Badge>
                      <span class="text-primary font-medium">{m.patternName}</span>
                      <span class="font-mono text-muted">{m.snippet}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

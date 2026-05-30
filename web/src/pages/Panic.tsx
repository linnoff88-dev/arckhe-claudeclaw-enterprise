import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { currentLabel } from '../lib/auth';
import { Button } from '../components/Button';
import { Badge } from '../components/Badge';
import { Skeleton } from '../components/Skeleton';
import { Modal } from '../components/Modal';
import { toast } from '../components/Toast';

interface PanicState {
  active: boolean;
  generation: number;
  triggeredAt?: string;
  triggeredBy?: string;
  reason?: string;
  snapshot?: Record<string, boolean>;
  releasedAt?: string;
  releasedBy?: string;
  forceReleased?: boolean;
}

type Action = 'engage' | 'restore' | 'force';

function fmt(ts?: string): string {
  if (!ts) return 'n/a';
  const t = Date.parse(ts);
  return Number.isFinite(t) ? new Date(t).toLocaleString() : ts;
}

export function Panic() {
  const [state, setState] = useState<PanicState | null>(null);
  const [loading, setLoading] = useState(true);
  const [action, setAction] = useState<Action | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  function load() {
    api.get<PanicState>('/panic')
      .then(setState)
      .catch((err) => toast(err instanceof Error ? err.message : 'Failed to load panic state', 'error'))
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  function operator(): string {
    return currentLabel.value || 'dashboard';
  }

  function finish() {
    setBusy(false);
    setAction(null);
    setReason('');
  }

  async function engage() {
    setBusy(true);
    try {
      const s = await api.post<PanicState>('/panic', { reason: reason || 'manual trigger', triggeredBy: operator() });
      setState(s);
      toast('Panic engaged. All kill switches tripped.', 'warning');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    finish();
  }

  async function restore() {
    if (!state) return;
    setBusy(true);
    try {
      const s = await api.post<PanicState>('/panic/restore', { generation: state.generation, releasedBy: operator() });
      setState(s);
      toast('Panic released. Kill switches restored from snapshot.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    finish();
  }

  async function force() {
    setBusy(true);
    try {
      const s = await api.post<PanicState>('/panic/force-release', { releasedBy: operator() });
      setState(s);
      toast('Force release complete. All kill switches cleared.', 'success');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    finish();
  }

  const snapshotCount = state?.snapshot ? Object.keys(state.snapshot).length : 0;

  return (
    <div>
      <div class="mb-6">
        <h1 class="text-display-sm text-primary font-bold">Panic</h1>
        <p class="text-body-sm text-secondary mt-1">
          Emergency all-stop. Engaging panic snapshots the current kill-switch state, then trips every switch at once.
        </p>
      </div>

      {loading ? (
        <Skeleton height="200px" width="100%" />
      ) : state?.active ? (
        <div class="bg-danger/5 border border-danger/40 rounded-xl p-6">
          <div class="flex items-center gap-3 mb-4">
            <span class="w-3 h-3 rounded-full bg-danger animate-pulse" />
            <h2 class="text-heading-sm text-danger font-bold">Panic active</h2>
            <Badge variant="danger">generation {state.generation}</Badge>
          </div>
          <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-body-sm mb-6 max-w-lg">
            <dt class="text-muted">Triggered by</dt><dd class="text-primary">{state.triggeredBy || 'n/a'}</dd>
            <dt class="text-muted">Triggered at</dt><dd class="text-primary">{fmt(state.triggeredAt)}</dd>
            <dt class="text-muted">Reason</dt><dd class="text-primary">{state.reason || 'n/a'}</dd>
            <dt class="text-muted">Switches snapshotted</dt><dd class="text-primary">{snapshotCount}</dd>
          </dl>
          <div class="flex gap-3">
            <Button variant="primary" onClick={() => setAction('restore')}>Restore from snapshot</Button>
            <Button variant="danger" onClick={() => setAction('force')}>Force release</Button>
          </div>
        </div>
      ) : (
        <div class="bg-surface border border-border rounded-xl p-6">
          <div class="flex items-center gap-3 mb-4">
            <span class="w-3 h-3 rounded-full bg-success" />
            <h2 class="text-heading-sm text-primary font-bold">No panic active</h2>
            {state && <Badge variant="muted">generation {state.generation}</Badge>}
          </div>
          <p class="text-body-sm text-secondary mb-6 max-w-lg">
            Engaging panic immediately trips every kill switch and blocks all agent activity. Use it only for an active
            incident. The current switch state is snapshotted so it can be restored afterward.
          </p>
          {(state?.releasedBy || state?.releasedAt) && (
            <dl class="grid grid-cols-2 gap-x-6 gap-y-2 text-body-sm mb-6 max-w-lg">
              <dt class="text-muted">{state?.forceReleased ? 'Force released by' : 'Released by'}</dt>
              <dd class="text-primary">{state?.releasedBy || 'n/a'}</dd>
              <dt class="text-muted">Released at</dt><dd class="text-primary">{fmt(state?.releasedAt)}</dd>
            </dl>
          )}
          <Button variant="danger" onClick={() => setAction('engage')}>Engage panic</Button>
        </div>
      )}

      <Modal open={action === 'engage'} onClose={() => setAction(null)} title="Engage panic" danger>
        <div class="space-y-4">
          <p class="text-body-sm text-secondary">
            This trips every kill switch at once and halts all agents. A snapshot of the current state is saved so it
            can be restored.
          </p>
          <div>
            <label class="block text-caption text-secondary font-medium mb-1">Reason</label>
            <input
              value={reason}
              onInput={(e) => setReason((e.target as HTMLInputElement).value)}
              placeholder="Incident description"
              class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50"
              autoFocus
            />
          </div>
          <div class="flex gap-3 justify-end">
            <Button variant="secondary" onClick={() => setAction(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={engage}>Engage panic</Button>
          </div>
        </div>
      </Modal>

      <Modal open={action === 'restore'} onClose={() => setAction(null)} title="Restore from snapshot">
        <div class="space-y-4">
          <p class="text-body-sm text-secondary">
            This releases the panic and restores every kill switch to the state captured when panic was engaged
            (generation {state?.generation}).
          </p>
          <div class="flex gap-3 justify-end">
            <Button variant="secondary" onClick={() => setAction(null)}>Cancel</Button>
            <Button variant="primary" loading={busy} onClick={restore}>Restore</Button>
          </div>
        </div>
      </Modal>

      <Modal open={action === 'force'} onClose={() => setAction(null)} title="Force release" danger>
        <div class="space-y-4">
          <p class="text-body-sm text-secondary">
            Force release clears every kill switch to off and ignores the snapshot. Use this only if the snapshot is
            known bad. Any switch that should stay tripped will need to be re-armed manually.
          </p>
          <div class="flex gap-3 justify-end">
            <Button variant="secondary" onClick={() => setAction(null)}>Cancel</Button>
            <Button variant="danger" loading={busy} onClick={force}>Force release</Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

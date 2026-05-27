import { useState, useEffect } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton } from '../components/Skeleton';
import { Modal } from '../components/Modal';
import { Button } from '../components/Button';
import { StatusDot } from '../components/StatusDot';
import { toast } from '../components/Toast';

interface KillSwitch {
  name: string;
  active: boolean;
  reason?: string;
  trippedBy?: string;
  trippedAt?: string;
}

export function KillSwitches() {
  const [switches, setSwitches] = useState<KillSwitch[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalSwitch, setModalSwitch] = useState<KillSwitch | null>(null);
  const [reason, setReason] = useState('');
  const [toggling, setToggling] = useState(false);

  function load() {
    api.get<{ switches: KillSwitch[] }>('/kill-switches')
      .then((d) => setSwitches(d.switches))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); }, []);

  async function toggle(s: KillSwitch) {
    setToggling(true);
    try {
      await api.post('/kill-switches', { name: s.name, active: !s.active, reason: reason || undefined });
      toast(`${s.name} ${!s.active ? 'tripped' : 'disarmed'}`, !s.active ? 'warning' : 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
    }
    setToggling(false);
    setModalSwitch(null);
    setReason('');
  }

  const DESCRIPTIONS: Record<string, string> = {
    agent_disabled: 'Blocks all agent processing across all surfaces',
    dashboard_read_disabled: 'Blocks dashboard read API endpoints',
    telegram_disabled: 'Disables Telegram message processing',
    slack_disabled: 'Disables Slack message processing',
    web_search_disabled: 'Prevents agents from performing web searches',
    tool_use_disabled: 'Prevents agents from executing tools',
    memory_write_disabled: 'Prevents new memories from being written',
    schedule_disabled: 'Prevents scheduled tasks from executing',
    cost_cap_breached: 'Triggered when daily cost cap is exceeded',
  };

  return (
    <div>
      <div class="mb-6">
        <h1 class="text-display-sm text-primary font-bold">Kill Switches</h1>
        <p class="text-body-sm text-secondary mt-1">Circuit breakers for emergency control</p>
      </div>

      <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {loading
          ? Array.from({ length: 6 }).map((_, i) => (
              <div key={i} class="bg-surface border border-border rounded-xl p-5">
                <Skeleton height="16px" width="60%" class="mb-3" />
                <Skeleton height="12px" width="80%" class="mb-4" />
                <Skeleton height="32px" width="80px" />
              </div>
            ))
          : switches.map((s) => (
              <div
                key={s.name}
                class={`bg-surface border rounded-xl p-5 transition-colors
                  ${s.active ? 'border-danger/40 bg-danger/5' : 'border-border'}`}
              >
                <div class="flex items-start justify-between mb-2">
                  <h3 class="text-body font-semibold text-primary">{s.name.replace(/_/g, ' ')}</h3>
                  <StatusDot status={s.active ? 'error' : 'active'} />
                </div>
                <p class="text-caption text-secondary mb-4">
                  {DESCRIPTIONS[s.name] ?? 'Controls a system behavior.'}
                </p>
                {s.active && s.reason && (
                  <p class="text-caption text-danger mb-3 italic">Reason: {s.reason}</p>
                )}
                <Button
                  variant={s.active ? 'primary' : 'danger'}
                  size="sm"
                  onClick={() => { setModalSwitch(s); setReason(''); }}
                >
                  {s.active ? 'Disarm' : 'Trip'}
                </Button>
              </div>
            ))}
      </div>

      <Modal
        open={!!modalSwitch}
        onClose={() => setModalSwitch(null)}
        title={modalSwitch?.active ? `Disarm: ${modalSwitch.name}` : `Trip: ${modalSwitch?.name ?? ''}`}
        danger={!modalSwitch?.active}
      >
        {modalSwitch && (
          <div class="space-y-4">
            <p class="text-body-sm text-secondary">
              {modalSwitch.active
                ? `This will re-enable the behavior controlled by "${modalSwitch.name}".`
                : `This will immediately disable the behavior controlled by "${modalSwitch.name}". All affected operations will be blocked.`}
            </p>
            <div>
              <label class="block text-caption text-secondary font-medium mb-1">Reason (optional)</label>
              <input
                value={reason}
                onInput={(e) => setReason((e.target as HTMLInputElement).value)}
                placeholder="Why are you changing this?"
                class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50"
                autoFocus
              />
            </div>
            <div class="flex gap-3 justify-end">
              <Button variant="secondary" onClick={() => setModalSwitch(null)}>Cancel</Button>
              <Button
                variant={modalSwitch.active ? 'primary' : 'danger'}
                loading={toggling}
                onClick={() => toggle(modalSwitch)}
              >
                {modalSwitch.active ? 'Disarm Switch' : 'Trip Switch'}
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

import { useState, useEffect, useRef } from 'preact/hooks';
import { api } from '../lib/api';
import { Skeleton } from '../components/Skeleton';
import { Modal } from '../components/Modal';
import { Button } from '../components/Button';
import { toast } from '../components/Toast';

interface KillSwitch {
  name: string;
  active: boolean;
  reason?: string;
  description?: string;
  category?: string;
  setBy?: string;
}

type ToggleState = 'idle' | 'pending' | 'propagating';

const EMERGENCY_SWITCHES = ['bedrock_global', 'cost_cap_per_day'];

export function KillSwitches() {
  const [switches, setSwitches] = useState<KillSwitch[]>([]);
  const [loading, setLoading] = useState(true);
  const [modalSwitch, setModalSwitch] = useState<KillSwitch | null>(null);
  const [reason, setReason] = useState('');
  const [toggling, setToggling] = useState(false);
  const [search, setSearch] = useState('');
  const [toggleStates, setToggleStates] = useState<Record<string, ToggleState>>({});
  const [countdowns, setCountdowns] = useState<Record<string, number>>({});
  const timersRef = useRef<Record<string, ReturnType<typeof setInterval>>>({});

  function load() {
    api.get<{ switches: KillSwitch[] }>('/kill-switches')
      .then((d) => setSwitches(d.switches))
      .catch(() => {})
      .finally(() => setLoading(false));
  }

  useEffect(() => { load(); return () => { Object.values(timersRef.current).forEach(clearInterval); }; }, []);

  async function toggle(s: KillSwitch) {
    setToggling(true);
    setToggleStates((prev) => ({ ...prev, [s.name]: 'pending' }));
    try {
      await api.post('/kill-switches', { name: s.name, active: !s.active, reason: reason || undefined });
      setToggleStates((prev) => ({ ...prev, [s.name]: 'propagating' }));
      setCountdowns((prev) => ({ ...prev, [s.name]: 30 }));

      const timer = setInterval(() => {
        setCountdowns((prev) => {
          const next = (prev[s.name] ?? 0) - 1;
          if (next <= 0) {
            clearInterval(timer);
            delete timersRef.current[s.name];
            setToggleStates((ts) => ({ ...ts, [s.name]: 'idle' }));
            load();
            return { ...prev, [s.name]: 0 };
          }
          return { ...prev, [s.name]: next };
        });
      }, 1000);
      timersRef.current[s.name] = timer;

      toast(`${s.name} ${!s.active ? 'tripped' : 'disarmed'}`, !s.active ? 'warning' : 'success');
      load();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed', 'error');
      setToggleStates((prev) => ({ ...prev, [s.name]: 'idle' }));
    }
    setToggling(false);
    setModalSwitch(null);
    setReason('');
  }

  const filtered = switches.filter((s) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return s.name.toLowerCase().includes(q) || (s.description ?? '').toLowerCase().includes(q);
  });

  const categories = ['Cost Controls', 'Safety & Guardrails', 'Agent Behavior', 'Integrations', 'System'];
  const grouped = categories.map((cat) => ({
    category: cat,
    items: filtered.filter((s) => (s.category ?? 'System') === cat),
  })).filter((g) => g.items.length > 0);

  return (
    <div>
      <div class="flex items-center justify-between mb-6">
        <div>
          <h1 class="text-display-sm text-primary font-bold">Kill Switches</h1>
          <p class="text-body-sm text-secondary mt-1">Circuit breakers for emergency control. {switches.filter((s) => s.active).length} active.</p>
        </div>
      </div>

      <input
        type="text"
        value={search}
        onInput={(e) => setSearch((e.target as HTMLInputElement).value)}
        placeholder="Search switches by name or description..."
        class="w-full mb-6 px-3 py-2 bg-surface border border-border rounded-lg text-body-sm text-primary placeholder:text-muted focus:outline-none focus:ring-1 focus:ring-accent"
      />

      {loading
        ? <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} class="bg-surface border border-border rounded-xl p-5">
                <Skeleton height="16px" width="60%" class="mb-3" />
                <Skeleton height="12px" width="80%" class="mb-4" />
                <Skeleton height="32px" width="80px" />
              </div>
            ))}
          </div>
        : grouped.map((g) => (
            <div key={g.category} class="mb-8">
              <h2 class="text-heading-sm font-semibold text-secondary mb-4 uppercase tracking-wider">{g.category}</h2>
              <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                {g.items.map((s) => {
                  const state = toggleStates[s.name] ?? 'idle';
                  const countdown = countdowns[s.name] ?? 0;
                  const isEmergency = EMERGENCY_SWITCHES.includes(s.name);
                  return (
                    <div
                      key={s.name}
                      class={`bg-surface border rounded-xl p-5 transition-colors
                        ${s.active ? 'border-danger/40 bg-danger/5' : 'border-border'}`}
                    >
                      <div class="flex items-start justify-between mb-2">
                        <h3 class="text-body font-semibold text-primary">{s.name.replace(/_/g, ' ')}</h3>
                        <div class={`w-2.5 h-2.5 rounded-full ${
                          state === 'pending' ? 'bg-warning animate-pulse' :
                          state === 'propagating' ? 'bg-warning' :
                          s.active ? 'bg-danger' : 'bg-success'
                        }`} />
                      </div>
                      <p class="text-caption text-secondary mb-3">
                        {s.description || 'Controls a system behavior.'}
                      </p>
                      {s.active && s.reason && (
                        <p class="text-caption text-danger mb-3 italic">Reason: {s.reason}</p>
                      )}
                      {s.setBy && (
                        <p class="text-caption text-muted mb-3">Set by {s.setBy}</p>
                      )}
                      {state === 'propagating' && (
                        <div class={`text-caption mb-3 font-medium ${isEmergency ? 'text-warning' : 'text-muted'}`}>
                          {isEmergency
                            ? `Propagating to all workers... ${countdown}s`
                            : `Confirmed, propagating (~${countdown}s)`}
                        </div>
                      )}
                      <Button
                        variant={s.active ? 'primary' : 'danger'}
                        size="sm"
                        disabled={state !== 'idle'}
                        onClick={() => { setModalSwitch(s); setReason(''); }}
                      >
                        {state === 'pending' ? 'Saving...' : s.active ? 'Disarm' : 'Trip'}
                      </Button>
                    </div>
                  );
                })}
              </div>
            </div>
          ))
      }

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
            <p class="text-caption text-muted">
              Changes propagate to all workers within ~30 seconds.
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

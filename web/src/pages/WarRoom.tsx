import { useState, useEffect, useRef } from 'preact/hooks';
import { getToken, api } from '../lib/api';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { EmptyWarRoom } from '../components/Icons';
import { Badge } from '../components/Badge';

interface Room {
  id: string;
  topic?: string;
  agents: string[];
  status: 'live' | 'ended';
  createdAt?: string;
}

interface WRMessage {
  id: string;
  from: string;
  type: 'user' | 'agent' | 'system';
  text: string;
  ts: number;
}

export function WarRoom() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [selectedRoom, setSelectedRoom] = useState<string | null>(null);
  const [messages, setMessages] = useState<WRMessage[]>([]);
  const [input, setInput] = useState('');
  const [connected, setConnected] = useState(false);
  const [topic, setTopic] = useState('');
  const [selectedAgents, setSelectedAgents] = useState<string[]>(['main', 'ops']);
  const [availableAgents, setAvailableAgents] = useState<{ id: string; displayName: string }[]>([]);
  const [creating, setCreating] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  useEffect(() => {
    loadRooms();
    api.get<{ agents: { id: string; displayName: string }[] }>('/agents')
      .then((d) => setAvailableAgents(d.agents))
      .catch(() => {});
    return () => { eventSourceRef.current?.close(); };
  }, []);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  async function loadRooms() {
    try {
      const token = getToken();
      const res = await fetch('/api/warroom/rooms', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        setRooms(data.rooms ?? []);
      }
    } catch { /* war room might not have rooms endpoint yet */ }
  }

  function connectSSE(roomId: string) {
    eventSourceRef.current?.close();
    const token = getToken();
    const es = new EventSource(`/warroom/stream?room=${roomId}&token=${token}`);
    es.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        setMessages((prev) => [...prev, msg]);
      } catch { /* skip */ }
    };
    es.onerror = () => { setConnected(false); };
    es.onopen = () => { setConnected(true); };
    eventSourceRef.current = es;
    setSelectedRoom(roomId);
  }

  async function createRoom() {
    setCreating(true);
    try {
      const token = getToken();
      const res = await fetch('/api/warroom/create', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ topic, agents: selectedAgents }),
      });
      if (res.ok) {
        const data = await res.json();
        await loadRooms();
        if (data.roomId) connectSSE(data.roomId);
      }
    } catch { /* ignore */ }
    setCreating(false);
  }

  async function sendMessage() {
    if (!input.trim() || !selectedRoom) return;
    const token = getToken();
    await fetch('/api/warroom/send', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId: selectedRoom, text: input.trim() }),
    }).catch(() => {});
    setInput('');
  }

  return (
    <div class="flex flex-col h-[calc(100vh-var(--header-height)-3rem)]">
      <div class="mb-4">
        <h1 class="text-display-sm text-primary font-bold">War Room</h1>
        <p class="text-body-sm text-secondary mt-1">Multi-agent collaborative sessions</p>
      </div>

      <div class="flex-1 flex gap-4 min-h-0">
        <div class="w-72 bg-surface border border-border rounded-xl flex flex-col shrink-0">
          <div class="p-4 border-b border-border">
            <h3 class="text-heading-sm font-semibold mb-3">Rooms</h3>
            <div class="space-y-2">
              <input
                value={topic}
                onInput={(e) => setTopic((e.target as HTMLInputElement).value)}
                placeholder="Room topic..."
                class="w-full bg-bg-elevated border border-border rounded-lg px-3 py-1.5 text-body-sm outline-none focus:ring-2 focus:ring-primary/50 placeholder:text-muted"
              />
              <div class="flex flex-wrap gap-1.5 mb-1">
                {availableAgents.map((a) => {
                  const sel = selectedAgents.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      onClick={() => setSelectedAgents(sel ? selectedAgents.filter((x) => x !== a.id) : [...selectedAgents, a.id])}
                      class={`px-2 py-0.5 rounded-full text-caption font-medium transition-colors ${sel ? 'bg-primary text-inverse' : 'bg-bg-elevated text-secondary border border-border hover:border-primary'}`}
                    >
                      {a.displayName}
                    </button>
                  );
                })}
              </div>
              <Button variant="primary" size="sm" class="w-full" loading={creating} onClick={createRoom}>
                Create Room
              </Button>
            </div>
          </div>
          <div class="flex-1 overflow-y-auto p-2 space-y-1">
            {rooms.map((r) => (
              <button
                key={r.id}
                onClick={() => connectSSE(r.id)}
                class={`w-full text-left px-3 py-2.5 rounded-lg transition-colors text-body-sm
                  ${selectedRoom === r.id ? 'bg-primary/10 text-primary font-medium' : 'text-secondary hover:bg-surface-hover'}`}
              >
                <div class="flex items-center gap-2">
                  <Badge variant={r.status === 'live' ? 'success' : 'muted'}>{r.status}</Badge>
                  <span class="truncate">{r.topic ?? r.id}</span>
                </div>
                <p class="text-caption text-muted mt-0.5">{r.agents?.join(', ')}</p>
              </button>
            ))}
            {rooms.length === 0 && (
              <p class="text-caption text-muted text-center py-4">No rooms yet</p>
            )}
          </div>
        </div>

        <div class="flex-1 flex flex-col bg-surface border border-border rounded-xl min-w-0">
          {selectedRoom ? (
            <>
              <div class="px-4 py-3 border-b border-border flex items-center gap-2">
                <span class={`w-2 h-2 rounded-full ${connected ? 'bg-success' : 'bg-danger'}`} />
                <span class="text-body-sm font-medium text-primary">{selectedRoom}</span>
              </div>
              <div class="flex-1 overflow-y-auto p-4 space-y-3">
                {messages.map((m) => (
                  <div key={m.id ?? m.ts} class={`flex ${m.type === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div class={`max-w-[75%] rounded-xl px-4 py-3 text-body-sm
                      ${m.type === 'user'
                        ? 'bg-primary text-inverse rounded-br-sm'
                        : m.type === 'system'
                        ? 'bg-warning/10 text-warning border border-warning/20 rounded-bl-sm'
                        : 'bg-bg-sunken border border-border rounded-bl-sm'}`}>
                      {m.type !== 'user' && <p class="text-caption font-semibold mb-1">{m.from}</p>}
                      <pre class="whitespace-pre-wrap font-sans break-words">{m.text}</pre>
                    </div>
                  </div>
                ))}
                <div ref={messagesEndRef} />
              </div>
              <form
                onSubmit={(e) => { e.preventDefault(); sendMessage(); }}
                class="p-4 border-t border-border flex gap-3"
              >
                <input
                  value={input}
                  onInput={(e) => setInput((e.target as HTMLInputElement).value)}
                  placeholder="Type a message..."
                  class="flex-1 bg-bg-elevated border border-border rounded-lg px-3 py-2 text-body-sm outline-none focus:ring-2 focus:ring-primary/50 placeholder:text-muted"
                />
                <Button type="submit" disabled={!input.trim()}>Send</Button>
              </form>
            </>
          ) : (
            <div class="flex-1 flex items-center justify-center">
              <EmptyState
                icon={<EmptyWarRoom />}
                title="Select or create a room"
                description="War rooms enable real-time multi-agent collaboration."
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

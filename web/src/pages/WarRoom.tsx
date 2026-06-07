import { useState, useEffect, useRef } from 'preact/hooks';
import { getToken, api } from '../lib/api';
import { hasCapability } from '../lib/auth';
import { Button } from '../components/Button';
import { EmptyState } from '../components/EmptyState';
import { EmptyWarRoom } from '../components/Icons';
import { Badge } from '../components/Badge';
import { toast } from '../components/Toast';

// Pull a human-readable error out of a non-2xx fetch Response. Prefers the
// JSON { error } body the war room routes return, falls back to the status line.
async function responseError(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.clone().json();
    if (data && typeof data.error === 'string' && data.error) return data.error;
  } catch { /* not JSON */ }
  return res.statusText ? `${fallback} (${res.status} ${res.statusText})` : `${fallback} (${res.status})`;
}

interface Room {
  id: string;
  topic?: string;
  agents: string[];
  status: 'live' | 'ended';
  createdAt?: string;
}

// Wire shape of GET /warroom -> { meetings }. Mirrors Meeting in
// src/lib/warroom/meetings-repo.ts: the id is `meetingId`, the topic is
// `title`, participants are the agents, and status is 'active' | 'ended'.
interface Meeting {
  meetingId: string;
  title?: string;
  participants?: string[];
  status?: 'active' | 'ended';
  createdAt?: string;
}

function meetingToRoom(m: Meeting): Room {
  return {
    id: m.meetingId,
    topic: m.title,
    agents: m.participants ?? [],
    status: m.status === 'ended' ? 'ended' : 'live',
    createdAt: m.createdAt,
  };
}

interface WRMessage {
  id: string;
  from: string;
  type: 'user' | 'agent' | 'system';
  text: string;
  ts: number;
  /** True while an agent reply is still streaming in. */
  streaming?: boolean;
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
  const [ending, setEnding] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const eventSourceRef = useRef<EventSource | null>(null);

  // War Room mutations (create/turn/end) require agents:write server-side, so
  // the End Session control is hidden for principals who lack it (re-checked on
  // the backend regardless).
  const canWrite = hasCapability('agents:write');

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
      // Router is mounted at /api/warroom; GET / lists meetings.
      const res = await fetch('/api/warroom', {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        const meetings: Meeting[] = data.meetings ?? [];
        setRooms(meetings.map(meetingToRoom));
      } else if (res.status !== 404) {
        // 404 = endpoint genuinely absent (stay quiet); anything else is a real
        // failure the operator should see rather than an empty room list.
        toast('Could not load war rooms', 'error');
      }
    } catch { toast('Could not load war rooms', 'error'); }
  }

  // Insert or replace a message by id, so a streamed reply finalised by
  // agent_done and the same turn arriving later via /history never double up.
  function upsertMessage(msg: WRMessage) {
    setMessages((prev) => {
      const i = prev.findIndex((m) => m.id === msg.id);
      if (i === -1) return [...prev, msg];
      const next = prev.slice();
      next[i] = msg;
      return next;
    });
  }

  async function openRoom(roomId: string) {
    eventSourceRef.current?.close();
    setSelectedRoom(roomId);
    setMessages([]);
    const token = getToken();

    // ORDER MATTERS: attach the live stream FIRST, then load history. If we
    // loaded history first and attached the stream after, any turn emitted in
    // the gap between the history snapshot and the stream attaching would be
    // absent from history AND skipped by the stream (a no-cursor open resumes
    // from the current event tip), so it would vanish until a full reload.
    // Attaching first means the stream captures everything from the tip onward;
    // history below then fills in the past, merged by message id so nothing is
    // dropped or duplicated.
    //
    // Stream lives at /api/warroom/:id/stream and accepts the token as a query
    // param (EventSource cannot set an Authorization header). We open with NO
    // event cursor: the server starts from the current event tip. On a transient
    // drop, EventSource transparently reconnects and the browser sends the
    // Last-Event-ID header (the last EVENT seq it saw); the server resumes from
    // exactly that event seq. NOTE: /history is keyed by the persisted TURN seq,
    // a DIFFERENT counter from the channel EVENT seq, so we never feed a turn seq
    // into the stream cursor.
    const es = new EventSource(`/api/warroom/${roomId}/stream?token=${token}`);
    es.onmessage = (e) => {
      try {
        const event = JSON.parse(e.data);
        switch (event.type) {
          // The human turn. Agent turns arrive via agent_typing/chunk/done.
          case 'turn_start': {
            const speaker = String(event.speaker ?? 'user');
            upsertMessage({
              id: `s${event.turnId}`,
              from: speaker,
              type: speaker === 'system' ? 'system' : 'user',
              text: String(event.content ?? ''),
              ts: Date.parse(event.ts ?? '') || Date.now(),
            });
            break;
          }
          // An agent started composing — show a typing bubble.
          case 'agent_typing': {
            const agentId = String(event.agentId);
            setMessages((prev) =>
              prev.some((m) => m.id === `live:${agentId}`)
                ? prev
                : [...prev, { id: `live:${agentId}`, from: agentId, type: 'agent', text: '', ts: Date.now(), streaming: true }],
            );
            break;
          }
          // Streamed delta — append to that agent's live bubble.
          case 'agent_chunk': {
            const agentId = String(event.agentId);
            const delta = String(event.delta ?? '');
            setMessages((prev) => {
              const id = `live:${agentId}`;
              if (!prev.some((m) => m.id === id)) {
                return [...prev, { id, from: agentId, type: 'agent', text: delta, ts: Date.now(), streaming: true }];
              }
              return prev.map((m) => (m.id === id ? { ...m, text: m.text + delta } : m));
            });
            break;
          }
          // Reply finished — replace the live bubble with the committed turn.
          case 'agent_done': {
            const agentId = String(event.agentId);
            const text = String(event.text ?? '');
            const seq = Number(event.seq);
            setMessages((prev) => {
              const withoutLive = prev.filter((m) => m.id !== `live:${agentId}`);
              const committed: WRMessage = { id: `s${seq}`, from: agentId, type: 'agent', text, ts: Date.now() };
              const i = withoutLive.findIndex((m) => m.id === committed.id);
              if (i === -1) return [...withoutLive, committed];
              const next = withoutLive.slice();
              next[i] = committed;
              return next;
            });
            break;
          }
          case 'system_note': {
            setMessages((prev) => [...prev, { id: `sys${prev.length}-${Date.now()}`, from: 'system', type: 'system', text: String(event.text ?? ''), ts: Date.now() }]);
            break;
          }
          // Round finished — clear any leftover empty typing bubbles.
          case 'turn_complete': {
            setMessages((prev) => prev.filter((m) => !(m.streaming && !m.text)));
            break;
          }
          case 'meeting_ended': {
            setMessages((prev) => [...prev, { id: `ended-${Date.now()}`, from: 'system', type: 'system', text: 'Meeting ended.', ts: Date.now() }]);
            break;
          }
        }
      } catch { /* skip malformed event */ }
    };
    es.onerror = () => { setConnected(false); };
    es.onopen = () => { setConnected(true); };
    eventSourceRef.current = es;

    // Now load the past transcript and MERGE it under whatever live events the
    // stream may already have delivered (by message id, so a turn present in both
    // history and the live stream is never duplicated, and a live turn that
    // arrived during this fetch is never clobbered). Sorted by timestamp so the
    // merged transcript reads in order.
    try {
      const res = await fetch(`/api/warroom/${roomId}/history`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const data = await res.json();
        const turns: Array<{ seq: number; speaker: string; type: 'user' | 'agent' | 'system'; content: string; ts?: string; agentId?: string }> = data.turns ?? [];
        setMessages((prev) => {
          const byId = new Map(prev.map((m) => [m.id, m]));
          for (const t of turns) {
            const id = `s${t.seq}`;
            if (!byId.has(id)) {
              byId.set(id, {
                id,
                from: t.type === 'agent' ? (t.agentId || t.speaker) : t.speaker,
                type: t.type,
                text: t.content,
                ts: Date.parse(t.ts ?? '') || Date.now(),
              });
            }
          }
          return [...byId.values()].sort((a, b) => a.ts - b.ts);
        });
      } else if (res.status !== 404) {
        toast('Could not load the room transcript', 'error');
      }
    } catch { toast('Could not load the room transcript', 'error'); }
  }

  async function createRoom() {
    setCreating(true);
    try {
      const token = getToken();
      // POST / creates a meeting; body is { title, participants }. The created
      // Meeting (with meetingId) is returned directly.
      const res = await fetch('/api/warroom', {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: topic, participants: selectedAgents }),
      });
      if (res.ok) {
        const meeting: Meeting = await res.json();
        await loadRooms();
        if (meeting.meetingId) openRoom(meeting.meetingId);
      } else {
        const msg = await res.json().then((b) => b?.detail || b?.error || `HTTP ${res.status}`).catch(() => `HTTP ${res.status}`);
        toast(`Could not create room. ${msg}`, 'error');
      }
    } catch { toast('Could not create room. Network error', 'error'); }
    setCreating(false);
  }

  async function sendMessage() {
    if (!input.trim() || !selectedRoom) return;
    const token = getToken();
    const text = input.trim();
    // Turns are posted to /api/warroom/:id/turn with { speaker, content }. The
    // server echoes the turn back over the SSE stream, so we don't append here.
    // Surface failures (e.g. posting to an ended room 409s) instead of silently
    // dropping the message, and keep the input so the user can retry.
    try {
      const res = await fetch(`/api/warroom/${selectedRoom}/turn`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ speaker: 'dashboard', content: text }),
      });
      if (!res.ok) {
        const msg = await res.json().then((b) => b?.detail || b?.error || `HTTP ${res.status}`).catch(() => `HTTP ${res.status}`);
        toast(`Message not sent. ${msg}`, 'error');
        return;
      }
      setInput('');
    } catch {
      toast('Message not sent. Network error', 'error');
    }
  }

  // End the open room. POST /:id/end is gated agents:write server-side. On
  // success we refresh the list (so its badge flips to "ended") and re-open the
  // same room so the stream's meeting_ended note + the now-disabled composer
  // reflect the new state.
  async function endRoom() {
    if (!selectedRoom) return;
    setEnding(true);
    try {
      const res = await fetch(`/api/warroom/${selectedRoom}/end`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
      });
      if (res.ok) {
        toast('Session ended', 'success');
        const ended = selectedRoom;
        await loadRooms();
        openRoom(ended);
      } else {
        const msg = await responseError(res, 'Could not end session');
        toast(msg, 'error');
      }
    } catch {
      toast('Could not end session. Network error', 'error');
    }
    setEnding(false);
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
                onClick={() => openRoom(r.id)}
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
                <span class="text-body-sm font-medium text-primary truncate">
                  {rooms.find((r) => r.id === selectedRoom)?.topic || 'War Room'}
                </span>
                {(() => {
                  const agents = rooms.find((r) => r.id === selectedRoom)?.agents ?? [];
                  return agents.length > 0
                    ? <span class="text-caption text-muted truncate">· {agents.join(', ')}</span>
                    : null;
                })()}
                {(() => {
                  // End Session: only for principals with agents:write, and only
                  // while the room is still live (an ended room has nothing to end).
                  const room = rooms.find((r) => r.id === selectedRoom);
                  if (!canWrite || !room || room.status !== 'live') return null;
                  return (
                    <Button
                      variant="ghost"
                      size="sm"
                      class="ml-auto"
                      loading={ending}
                      onClick={endRoom}
                    >
                      End Session
                    </Button>
                  );
                })()}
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
                      {m.streaming && !m.text
                        ? <span class="text-caption text-muted animate-pulse">typing…</span>
                        : <pre class="whitespace-pre-wrap font-sans break-words">{m.text}</pre>}
                    </div>
                  </div>
                ))}
                <div ref={messagesEndRef} />
              </div>
              {(() => {
                const ags = rooms.find((r) => r.id === selectedRoom)?.agents ?? [];
                if (!ags.length) return null;
                return (
                  <div class="px-4 pt-3 -mb-1 flex flex-wrap items-center gap-1.5">
                    <span class="text-caption text-muted mr-1">Tag an agent to direct your question:</span>
                    {ags.map((a) => (
                      <button
                        key={a}
                        type="button"
                        onClick={() => setInput((v) => `${v.replace(/\s*$/, '')} @${a} `.replace(/^\s+/, ''))}
                        class="px-2 py-0.5 rounded-full text-caption font-medium bg-bg-elevated text-secondary border border-border hover:border-primary hover:text-primary transition-colors"
                      >
                        @{a}
                      </button>
                    ))}
                  </div>
                );
              })()}
              <form
                onSubmit={(e) => { e.preventDefault(); sendMessage(); }}
                class="p-4 border-t border-border flex gap-3"
              >
                <input
                  value={input}
                  onInput={(e) => setInput((e.target as HTMLInputElement).value)}
                  placeholder="Message the room, or @tag an agent..."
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

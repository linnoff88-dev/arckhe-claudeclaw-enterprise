import { Hono } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import {
  createMeeting,
  getMeeting,
  endMeeting,
  addParticipant,
  removeParticipant,
  listMyMeetings,
} from '../../lib/warroom/meetings-repo.js';
import { publishTurn, getHistory } from '../../lib/warroom/publisher.js';
import { getChannel } from '../../lib/warroom/events.js';
import { isKillSwitchActive } from '../../lib/state/kill-switches-repo.js';
import { writeAudit } from '../../lib/audit/audit-writer.js';

export function buildWarroomRouter(): Hono {
  const router = new Hono();

  router.use('*', async (c, next) => {
    const token = process.env.DASHBOARD_TOKEN;
    if (token && token !== 'REPLACE_ME') {
      const bearer = c.req.header('authorization')?.replace('Bearer ', '');
      const qToken = c.req.query('token');
      const provided = bearer || qToken || '';
      if (!provided || provided.length !== token.length) return c.json({ error: 'unauthorized' }, 401);
      try {
        if (!timingSafeEqual(Buffer.from(provided), Buffer.from(token))) return c.json({ error: 'unauthorized' }, 401);
      } catch { return c.json({ error: 'unauthorized' }, 401); }
    }
    const disabled = await isKillSwitchActive('warroom_disabled').catch(() => ({ active: false }));
    if (disabled.active) return c.json({ error: 'war room disabled' }, 503);
    await next();
  });

  router.post('/', async (c) => {
    const body = await c.req.json<{
      title?: string;
      createdBy?: string;
      participants?: string[];
      toolPolicyOverride?: Record<string, boolean>;
      importMemoriesFrom?: string[];
    }>();
    const meeting = await createMeeting({
      createdBy: body.createdBy ?? 'dashboard',
      title: body.title ?? 'War Room',
      participants: body.participants ?? [],
      toolPolicyOverride: body.toolPolicyOverride,
      importMemoriesFrom: body.importMemoriesFrom,
    });
    return c.json(meeting, 201);
  });

  router.get('/', async (c) => {
    const userId = c.req.query('mine') ?? 'dashboard';
    const meetings = await listMyMeetings(userId);
    return c.json({ meetings });
  });

  router.get('/:id', async (c) => {
    const meeting = await getMeeting(c.req.param('id'));
    if (!meeting) return c.json({ error: 'not found' }, 404);
    return c.json(meeting);
  });

  router.get('/:id/history', async (c) => {
    const meetingId = c.req.param('id');
    const meeting = await getMeeting(meetingId);
    if (!meeting) return c.json({ error: 'not found' }, 404);
    const sinceSeq = Number(c.req.query('sinceSeq') ?? '0');
    const turns = await getHistory(meetingId, sinceSeq);
    return c.json({ turns });
  });

  router.post('/:id/turn', async (c) => {
    const meetingId = c.req.param('id');
    const meeting = await getMeeting(meetingId);
    if (!meeting) return c.json({ error: 'not found' }, 404);
    if (meeting.status !== 'active') return c.json({ error: 'meeting ended' }, 409);

    const body = await c.req.json<{ speaker?: string; content?: string }>();
    if (!body.content) return c.json({ error: 'content required' }, 400);

    const turn = await publishTurn(
      meetingId,
      body.speaker ?? 'dashboard',
      'user',
      body.content,
    );

    const channel = getChannel(meetingId);
    channel.emit({
      type: 'turn_start',
      turnId: String(turn.seq),
      speaker: turn.speaker,
      content: turn.content,
      ts: turn.ts,
    });

    void writeAudit({
      action: 'warroom_turn',
      detail: { meetingId, seq: turn.seq, speaker: turn.speaker },
      result: 'ok',
    });

    return c.json(turn);
  });

  router.get('/:id/stream', async (c) => {
    const meetingId = c.req.param('id');
    const meeting = await getMeeting(meetingId);
    if (!meeting) return c.json({ error: 'not found' }, 404);

    const sinceSeq = Number(c.req.query('sinceSeq') ?? '0');
    const channel = getChannel(meetingId);

    const body = new ReadableStream({
      start(controller) {
        const enc = new TextEncoder();
        const send = (data: string, id: string) => {
          try { controller.enqueue(enc.encode(`id: ${id}\ndata: ${data}\n\n`)); } catch {}
        };

        for (const entry of channel.since(sinceSeq)) {
          send(JSON.stringify(entry.event), String(entry.seq));
        }

        const unsub = channel.subscribe((entry) => {
          send(JSON.stringify(entry.event), String(entry.seq));
        });

        const ping = setInterval(() => {
          send(JSON.stringify({ type: 'ping' }), String(channel.latestSeq));
        }, 15_000);

        c.req.raw.signal.addEventListener('abort', () => {
          clearInterval(ping);
          unsub();
          try { controller.close(); } catch {}
        });
      },
    });

    return new Response(body, {
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  });

  router.post('/:id/participants', async (c) => {
    const meetingId = c.req.param('id');
    const body = await c.req.json<{ action?: 'add' | 'remove'; userId?: string }>();
    if (!body.userId) return c.json({ error: 'userId required' }, 400);

    if (body.action === 'remove') {
      const version = await removeParticipant(meetingId, body.userId);
      void writeAudit({
        action: 'warroom_participant_revoked',
        detail: { meetingId, userId: body.userId, version },
        result: 'ok',
      });
      return c.json({ membershipVersion: version });
    }

    const version = await addParticipant(meetingId, body.userId);
    return c.json({ membershipVersion: version });
  });

  router.post('/:id/end', async (c) => {
    const meetingId = c.req.param('id');
    await endMeeting(meetingId);
    const channel = getChannel(meetingId);
    channel.emit({ type: 'meeting_ended', meetingId });
    return c.json({ status: 'ended' });
  });

  return router;
}

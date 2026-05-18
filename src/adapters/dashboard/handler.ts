/**
 * Dashboard read API — single-token bearer auth.
 *
 * Mounted at /api/* from server.ts. Routes:
 *   GET /api/agents              list configured agents + built-in defaults
 *   GET /api/sessions            recent sessions (per agent + chat)
 *   GET /api/usage?days=7        token usage rows from last N days
 *   GET /api/audit?days=1        audit log rows from last N days
 *   GET /api/kill-switches       current state of every kill switch
 *   POST /api/kill-switches      { name, active, reason }  — set a switch
 *
 * Auth: `Authorization: Bearer <DASHBOARD_TOKEN>` matched against the
 * value injected from the dashboard SecretsManager secret. Constant-time
 * compare to avoid timing oracles. The UI will land later; this API is
 * intentionally JSON-only so curl / Postman work today.
 */

import { Hono } from 'hono';
import { timingSafeEqual } from 'node:crypto';
import { QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from '../../lib/state/ddb.js';
import { logger, truncateForLog } from '../../observability/logger.js';
import { listKnownAgents, loadAgent } from '../../lib/config/agent-loader.js';
import {
  isKillSwitchActive,
  setKillSwitch,
  type KillSwitchName,
} from '../../lib/state/kill-switches-repo.js';
import { runAgentTurn, KillSwitchActiveError } from '../../agent/agent-loop.js';
import { runCommand } from '../../agent/commands.js';
import {
  appendTurns,
  getSession,
} from '../../lib/state/sessions-repo.js';
import { listMemoriesForChat } from '../../lib/state/memories-repo.js';

const TABLE_SESSIONS = process.env.TABLE_SESSIONS ?? 'claudeclaw-sessions';
const TABLE_TOKEN_USAGE = process.env.TABLE_TOKEN_USAGE ?? 'claudeclaw-token-usage';
const TABLE_AUDIT_LOG = process.env.TABLE_AUDIT_LOG ?? 'claudeclaw-audit-log';

const KILL_SWITCH_NAMES: KillSwitchName[] = [
  'bedrock_global',
  'tool_use',
  'memory_writes',
  'telegram_posting',
  'slack_posting',
];

function authorized(authHeader: string | undefined): boolean {
  const token = process.env.DASHBOARD_TOKEN;
  if (!token || token === 'REPLACE_ME') return false;
  if (!authHeader) return false;
  const expected = `Bearer ${token}`;
  if (authHeader.length !== expected.length) return false;
  try {
    return timingSafeEqual(Buffer.from(authHeader), Buffer.from(expected));
  } catch {
    return false;
  }
}

export function buildDashboardRouter(): Hono {
  const router = new Hono();

  router.use('*', async (c, next) => {
    if (!authorized(c.req.header('authorization'))) {
      return c.json({ error: 'unauthorized' }, 401);
    }
    await next();
  });

  router.get('/agents', async (c) => {
    const ids = listKnownAgents();
    const agents = await Promise.all(
      ids.map(async (id) => {
        const a = await loadAgent(id);
        return {
          id: a.agentId,
          displayName: a.displayName,
          model: a.model ?? null,
          personaPrefix: a.personaPrefix ?? null,
          systemPromptPreview: a.systemPrompt.slice(0, 200),
        };
      }),
    );
    return c.json({ agents });
  });

  router.get('/sessions', async (c) => {
    // Scan with a tight projection. Sessions have low cardinality at v1
    // scale; switch to a per-agent query when this grows past ~10k rows.
    const out = await ddb().send(
      new ScanCommand({
        TableName: TABLE_SESSIONS,
        ProjectionExpression: 'PK, SK, updatedAt, modelOverride',
        Limit: 100,
      }),
    );
    const rows = (out.Items ?? []).map((i) => ({
      agentId: String(i.PK ?? '').replace(/^AGENT#/, ''),
      chatId: String(i.SK ?? '').replace(/^CHAT#/, ''),
      updatedAt: i.updatedAt as number,
      modelOverride: (i.modelOverride as string | undefined) ?? null,
    }));
    rows.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return c.json({ sessions: rows.slice(0, 50) });
  });

  router.get('/usage', async (c) => {
    const days = Math.max(1, Math.min(30, Number(c.req.query('days') ?? 7)));
    const agentId = c.req.query('agentId') ?? 'main';
    const out = await collectAcrossDays(TABLE_TOKEN_USAGE, days, (day) => ({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `AGENT#${agentId}#DAY#${day}` },
    }));
    interface Totals {
      inputTokens: number;
      outputTokens: number;
      cacheReadInputTokens: number;
      cacheWriteInputTokens: number;
      costUsd: number;
      calls: number;
    }
    const totals: Totals = out.reduce<Totals>(
      (acc, r) => {
        acc.inputTokens += Number(r.inputTokens ?? 0);
        acc.outputTokens += Number(r.outputTokens ?? 0);
        acc.cacheReadInputTokens += Number(r.cacheReadInputTokens ?? 0);
        acc.cacheWriteInputTokens += Number(r.cacheWriteInputTokens ?? 0);
        acc.costUsd += Number(r.costUsd ?? 0);
        acc.calls += 1;
        return acc;
      },
      {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadInputTokens: 0,
        cacheWriteInputTokens: 0,
        costUsd: 0,
        calls: 0,
      },
    );
    return c.json({ days, agentId, totals, rows: out.slice(0, 200) });
  });

  router.get('/audit', async (c) => {
    const days = Math.max(1, Math.min(7, Number(c.req.query('days') ?? 1)));
    const rows = await collectAcrossDays(TABLE_AUDIT_LOG, days, (day) => ({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `DAY#${day}` },
    }));
    return c.json({ days, count: rows.length, rows: rows.slice(0, 200) });
  });

  router.get('/kill-switches', async (c) => {
    const switches = await Promise.all(
      KILL_SWITCH_NAMES.map(async (name) => {
        const state = await isKillSwitchActive(name);
        return { name, ...state };
      }),
    );
    return c.json({ switches });
  });

  // Server-side agent turn — no Telegram/Slack needed. Useful for
  // smoke tests, scripts, and the future dashboard chat panel. Same
  // memory + tool + audit + usage path as the surface adapters; just
  // with surface='dashboard'.
  router.post('/test-turn', async (c) => {
    const body = await c.req
      .json<{
        agentId?: string;
        chatId?: string;
        text: string;
        modelOverride?: string;
        persistTurns?: boolean;
      }>()
      .catch(() => null);
    if (!body || !body.text) {
      return c.json({ error: 'missing_text' }, 400);
    }
    const agentId = body.agentId ?? 'main';
    const chatId = body.chatId ?? `dashboard:${Date.now()}`;
    const persist = body.persistTurns ?? true;

    // Slash command path — handled inline.
    const cmd = await runCommand(agentId, chatId, body.text);
    if (cmd?.reply) {
      return c.json({ kind: 'command', agentId, chatId, reply: cmd.reply });
    }

    const session = await getSession(agentId, chatId);
    const history = session?.turns ?? [];
    const modelOverride = body.modelOverride ?? session?.modelOverride;

    try {
      const result = await runAgentTurn({
        agentId,
        chatId,
        userText: body.text,
        history,
        modelOverride,
        surface: 'dashboard',
      });
      if (persist) {
        const now = Math.floor(Date.now() / 1000);
        await appendTurns(agentId, chatId, [
          { role: 'user', text: body.text, ts: now },
          { role: 'assistant', text: result.text, ts: now },
        ]);
      }
      logger.info(
        {
          agentId,
          chatId,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
          costUsd: result.costUsd,
          toolCallCount: result.toolCallCount,
          text: truncateForLog(result.text, 100),
        },
        'test-turn complete',
      );
      return c.json({ kind: 'agent_turn', agentId, chatId, ...result });
    } catch (err) {
      if (err instanceof KillSwitchActiveError) {
        return c.json({ error: 'kill_switch_active', reason: err.reason }, 503);
      }
      const msg = err instanceof Error ? err.message : String(err);
      logger.error(
        { agentId, chatId, errMessage: msg },
        'test-turn failed',
      );
      return c.json({ error: 'turn_failed', detail: msg }, 500);
    }
  });

  router.get('/memories', async (c) => {
    const agentId = c.req.query('agentId') ?? 'main';
    const chatId = c.req.query('chatId');
    if (!chatId) {
      return c.json({ error: 'chatId_required' }, 400);
    }
    const rows = await listMemoriesForChat(agentId, chatId, 50);
    return c.json({ agentId, chatId, memories: rows });
  });

  router.post('/kill-switches', async (c) => {
    const body = await c.req.json<{
      name: KillSwitchName;
      active: boolean;
      reason?: string;
    }>();
    if (!KILL_SWITCH_NAMES.includes(body.name)) {
      return c.json({ error: 'unknown_switch', valid: KILL_SWITCH_NAMES }, 400);
    }
    await setKillSwitch(
      body.name,
      Boolean(body.active),
      body.reason ?? 'set via dashboard API',
      'dashboard',
    );
    logger.warn(
      { switch: body.name, active: body.active, reason: body.reason },
      'kill switch set',
    );
    return c.json({ ok: true, name: body.name, active: Boolean(body.active) });
  });

  return router;
}

interface DDBRow {
  [k: string]: unknown;
}

async function collectAcrossDays(
  table: string,
  days: number,
  buildExpr: (day: string) => {
    KeyConditionExpression: string;
    ExpressionAttributeValues: Record<string, unknown>;
  },
): Promise<DDBRow[]> {
  const today = new Date();
  const out: DDBRow[] = [];
  for (let i = 0; i < days; i++) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const day = d.toISOString().slice(0, 10);
    const expr = buildExpr(day);
    try {
      const resp = await ddb().send(
        new QueryCommand({
          TableName: table,
          KeyConditionExpression: expr.KeyConditionExpression,
          ExpressionAttributeValues: expr.ExpressionAttributeValues,
          ScanIndexForward: false,
          Limit: 200,
        }),
      );
      for (const r of resp.Items ?? []) out.push(r);
    } catch (err) {
      logger.warn(
        {
          table,
          day,
          errMessage: err instanceof Error ? err.message : String(err),
        },
        'dashboard query failed for day',
      );
    }
  }
  return out;
}

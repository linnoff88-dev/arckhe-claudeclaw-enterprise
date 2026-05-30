/**
 * Jarvis relay — HTTP sub-router mounted at /api/jarvis.
 *
 * Phase 0 (this file) is the TEXT proof-of-loop: an LLM-driven `POST
 * /text-turn` SSE endpoint that reuses the existing Bedrock Converse
 * tool-loop to drive the four read-only Jarvis tools, plus `GET /manifest`.
 * The live WebSocket voice relay (`attachJarvisWebSocket`) lands in Phase 1.
 *
 * Security wiring already in force at Phase 0:
 *   - fail-closed `isJarvisEnabled(principal)` admission gate (H7/H11);
 *   - the shared `authorizeRead` guard runs BEFORE any repo call (H3);
 *   - every model-bound `query` result passes through fail-closed
 *     `redactForModel` (H1);
 *   - `route-manifest.ts` is the sole route/resource authority (Ref. C);
 *   - navigate + query each write an immutable audit row (origin:'jarvis').
 */

import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { randomUUID } from 'node:crypto';
import {
  ConverseCommand,
  type ContentBlock,
  type Message,
  type Tool as BedrockTool,
  type ToolResultContentBlock,
  type ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime';
import { ScanCommand } from '@aws-sdk/lib-dynamodb';

import { logger } from '../../observability/logger.js';
import { writeAudit } from '../../lib/audit/audit-writer.js';
import { bedrockClient } from '../../lib/bedrock/client.js';
import { pickDefaultModel } from '../../lib/bedrock/models.js';
import {
  authenticateDashboardToken,
  extractBearerToken,
  type TokenPrincipal,
} from '../../lib/auth/dashboard-auth.js';
import { isJarvisEnabled, isJarvisLaunchEnabled } from '../../lib/jarvis/jarvis-flags.js';
import {
  buildManifestSlice,
  isRouteAllowed,
  type JarvisResource,
} from '../../lib/jarvis/route-manifest.js';
import { authorizeRead, type QueryParams } from '../../lib/jarvis/authorize-read.js';
import { redactForModel } from '../../lib/jarvis/safe-egress.js';
import { emitJarvisMetric } from '../../observability/emf-jarvis.js';

// Repo functions imported directly (H3 — the query executor never loops back
// through HTTP; a removed import is a compile error, R8).
import { listAgents } from '../../lib/state/agents-repo.js';
import { listKnownAgentsAsync, loadAgent } from '../../lib/config/agent-loader.js';
import { computeAgentHealth, collectAcrossDays } from './handler.js';
import { getDailyCostUsd, getUsageByDay } from '../../lib/usage/token-tracker.js';
import {
  isKillSwitchActive,
  ALL_KILL_SWITCHES,
  KILL_SWITCH_META,
} from '../../lib/state/kill-switches-repo.js';
import { listDocuments } from '../../lib/vectors/store.js';
import { listMissionsForAgent } from '../../lib/state/mission-tasks-repo.js';
import { listMemoriesForChat } from '../../lib/state/memories-repo.js';
import { listScheduledTasksForAgent } from '../../lib/state/scheduled-tasks-repo.js';
import { recentHive } from '../../lib/state/hive-mind-repo.js';
import { listAddons, addonConfigured } from '../../lib/addons/registry.js';
import { getEffectiveCostCap } from '../../lib/state/cost-cap-repo.js';
import { assembleStatusData } from '../status/data.js';
import { ddb } from '../../lib/state/ddb.js';

const TABLE_SESSIONS = process.env.TABLE_SESSIONS ?? 'claudeclaw-sessions';
const TABLE_TOKEN_USAGE = process.env.TABLE_TOKEN_USAGE ?? 'claudeclaw-token-usage';
const TABLE_AUDIT_LOG = process.env.TABLE_AUDIT_LOG ?? 'claudeclaw-audit-log';

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// ── Router ──────────────────────────────────────────────────────────
type JarvisEnv = { Variables: { principal: TokenPrincipal } };

export function buildJarvisRouter(): Hono<JarvisEnv> {
  const router = new Hono<JarvisEnv>();

  // Auth + fail-closed admission gate (H7). A missing item or DDB error in
  // isJarvisEnabled resolves to DISABLED — NOT the generic fail-open reader.
  router.use('*', async (c, next) => {
    const principal = await authenticateDashboardToken(
      extractBearerToken(c.req.header('authorization')),
    );
    if (!principal) return c.json({ error: 'unauthorized' }, 401);
    if (!(await isJarvisEnabled(principal))) {
      return c.json({ error: 'jarvis_disabled' }, 503);
    }
    c.set('principal', principal);
    await next();
  });

  router.get('/manifest', async (c) => {
    const principal = c.get('principal') as TokenPrincipal;
    const slice = buildManifestSlice(principal.role);
    // Display flag only. Fail-closed on a read error (treat as voice off).
    let voiceDisabled = false;
    try {
      voiceDisabled = (await isKillSwitchActive('jarvis_voice_disabled')).active;
    } catch {
      voiceDisabled = true;
    }
    return c.json({
      role: slice.role,
      generatedAt: new Date().toISOString(),
      routes: slice.routes,
      resources: slice.resources,
      jarvisEnabled: true, // passed the fail-closed middleware gate
      voiceEnabled: isJarvisLaunchEnabled() && !voiceDisabled,
    });
  });

  router.post('/text-turn', async (c) => {
    const principal = c.get('principal') as TokenPrincipal;
    const body = await c.req.json<{ text?: string }>().catch(() => null);
    const text = (body?.text ?? '').trim();
    if (!text) return c.json({ error: 'missing_text' }, 400);
    return streamSSE(c, (stream) => runTextTurn(stream, principal, text));
  });

  return router;
}

// ── Text turn (LLM-driven brain over the existing Converse path) ────
interface SSEStream {
  writeSSE(message: { event?: string; data: string }): Promise<void>;
}

const MAX_TOOL_TURNS = 6;

async function runTextTurn(
  stream: SSEStream,
  principal: TokenPrincipal,
  userText: string,
): Promise<void> {
  const sessionId = randomUUID();
  const startedAt = Date.now();
  const counts = { turnCount: 0, queryCount: 0, navigateCount: 0 };

  void writeAudit({
    action: 'jarvis_session_start',
    surface: 'dashboard',
    userId: principal.hashPrefix16,
    operatorLabel: principal.label,
    result: 'ok',
    detail: { origin: 'jarvis', sessionId, mode: 'text', role: principal.role, voiceEnabled: false },
  });
  emitJarvisMetric('JarvisSessionOpen', 1, { dimensions: { Mode: 'text' } });

  let endResult: 'ok' | 'error' = 'ok';
  try {
    const modelId = pickDefaultModel(process.env);
    if (!modelId) {
      endResult = 'error';
      await stream.writeSSE({ event: 'error', data: 'no_model_configured' });
      return;
    }

    const slice = buildManifestSlice(principal.role);
    const tools = buildJarvisTools(slice);
    const system = [{ text: buildSystemPrompt(principal, slice) }];
    const messages: Message[] = [{ role: 'user', content: [{ text: userText }] }];

    for (let i = 0; i < MAX_TOOL_TURNS; i++) {
      let out;
      try {
        out = await bedrockClient().send(
          new ConverseCommand({
            modelId,
            system,
            messages,
            inferenceConfig: { maxTokens: 1024, temperature: 0.3 },
            toolConfig: { tools },
          }),
        );
      } catch (err) {
        endResult = 'error';
        logger.warn({ err: errMsg(err), sessionId }, 'jarvis text-turn: converse failed');
        await stream.writeSSE({ event: 'error', data: 'model_error' });
        break;
      }

      const assistantContent = out.output?.message?.content ?? [];
      const assistantText = assistantContent
        .map((b) => ('text' in b && b.text ? b.text : ''))
        .join('')
        .trim();
      if (assistantText) {
        counts.turnCount += 1;
        await stream.writeSSE({
          event: 'transcript',
          data: JSON.stringify({ text: assistantText, role: 'assistant', final: true }),
        });
      }

      messages.push({ role: 'assistant', content: assistantContent });

      const toolUses = assistantContent.filter(
        (b): b is { toolUse: ToolUseBlock } => 'toolUse' in b,
      );
      if (toolUses.length === 0 || out.stopReason !== 'tool_use') break;

      const toolResults: ContentBlock[] = [];
      for (const block of toolUses) {
        const tu = block.toolUse;
        const dispatch = await dispatchTool(stream, principal, sessionId, counts, {
          toolUseId: tu.toolUseId ?? '',
          name: tu.name ?? '',
          input: (tu.input ?? {}) as Record<string, unknown>,
        });
        toolResults.push({
          toolResult: {
            toolUseId: tu.toolUseId ?? '',
            content: dispatch.content,
            status: dispatch.status,
          },
        });
      }
      messages.push({ role: 'user', content: toolResults });
    }
  } catch (err) {
    endResult = 'error';
    logger.error({ err: errMsg(err), sessionId }, 'jarvis text-turn failed');
    await stream.writeSSE({ event: 'error', data: 'internal_error' });
  } finally {
    void writeAudit({
      action: 'jarvis_session_end',
      surface: 'dashboard',
      userId: principal.hashPrefix16,
      operatorLabel: principal.label,
      result: endResult,
      detail: {
        origin: 'jarvis',
        sessionId,
        mode: 'text',
        durationSeconds: Math.round((Date.now() - startedAt) / 1000),
        turnCount: counts.turnCount,
        queryCount: counts.queryCount,
        navigateCount: counts.navigateCount,
      },
    });
    emitJarvisMetric('JarvisSessionClose', 1, { dimensions: { Mode: 'text' } });
    await stream.writeSSE({ event: 'done', data: endResult });
  }
}

interface ToolDispatchResult {
  content: ToolResultContentBlock[];
  status: 'success' | 'error';
}

function toolResult(obj: unknown, status: 'success' | 'error' = 'success'): ToolDispatchResult {
  return { content: [{ text: JSON.stringify(obj) }], status };
}

async function dispatchTool(
  stream: SSEStream,
  principal: TokenPrincipal,
  sessionId: string,
  counts: { turnCount: number; queryCount: number; navigateCount: number },
  tu: { toolUseId: string; name: string; input: Record<string, unknown> },
): Promise<ToolDispatchResult> {
  const t0 = Date.now();
  try {
    switch (tu.name) {
      case 'navigate': {
        const route = String(tu.input.route ?? '');
        const allowed = isRouteAllowed(principal.role, route);
        counts.navigateCount += 1;
        void writeAudit({
          action: 'jarvis_navigate',
          surface: 'dashboard',
          userId: principal.hashPrefix16,
          operatorLabel: principal.label,
          result: allowed ? 'ok' : 'blocked',
          detail: { origin: 'jarvis', sessionId, route, allowed },
        });
        if (!allowed) return toolResult({ error: 'ROUTE_FORBIDDEN', route }, 'error');
        // Tell the browser to setLocation. (Browser also re-validates.)
        await stream.writeSSE({
          event: 'tool_call',
          data: JSON.stringify({ toolUseId: tu.toolUseId, toolName: 'navigate', input: { route } }),
        });
        return toolResult({ ok: true, route });
      }

      case 'highlight': {
        const target = String(tu.input.target ?? '');
        await stream.writeSSE({
          event: 'tool_call',
          data: JSON.stringify({ toolUseId: tu.toolUseId, toolName: 'highlight', input: { target } }),
        });
        return toolResult({ ok: true });
      }

      case 'read_view': {
        // Phase 0 is a one-way SSE turn, so the browser summary cannot be fed
        // back into THIS model loop — that round-trip is the Phase-1 WS path.
        // We still tell the browser to surface the view.
        await stream.writeSSE({
          event: 'tool_call',
          data: JSON.stringify({ toolUseId: tu.toolUseId, toolName: 'read_view', input: {} }),
        });
        return toolResult({ ok: true, note: 'on-screen reading is available in the voice console' });
      }

      case 'query': {
        const resource = tu.input.resource;
        const params = (tu.input.params ?? {}) as QueryParams;
        const result = await executeQueryTool(principal, resource, params);
        counts.queryCount += 1;

        if (!result.ok) {
          void writeAudit({
            action: 'jarvis_query',
            surface: 'dashboard',
            userId: principal.hashPrefix16,
            operatorLabel: principal.label,
            result: result.code === 'QUERY_ERROR' ? 'error' : 'blocked',
            detail: { origin: 'jarvis', sessionId, resource: String(resource), code: result.code },
          });
          emitJarvisMetric('JarvisQueryBlocked', 1, { dimensions: { Code: result.code } });
          return toolResult({ error: result.code, ...(result.param ? { param: result.param } : {}) }, 'error');
        }

        // H1: redact every model-bound result, fail-closed.
        const redaction = await redactForModel(result.result);
        void writeAudit({
          action: 'jarvis_query',
          surface: 'dashboard',
          userId: principal.hashPrefix16,
          operatorLabel: principal.label,
          result: 'ok',
          detail: {
            origin: 'jarvis',
            sessionId,
            resource: String(resource),
            withheld: redaction.withheld,
            matchCount: redaction.matchCount,
          },
        });
        emitJarvisMetric('JarvisQuery', 1, { dimensions: { Resource: String(resource) } });
        // Feed the redacted text straight through (already a JSON string or the
        // withheld placeholder). Coalesce an empty result to '{}' — Bedrock
        // rejects an empty text content block on the next turn.
        return { content: [{ text: redaction.text || '{}' }], status: 'success' };
      }

      default:
        return toolResult({ error: 'UNKNOWN_TOOL', tool: tu.name }, 'error');
    }
  } catch (err) {
    logger.warn({ err: errMsg(err), tool: tu.name, sessionId }, 'jarvis tool dispatch failed');
    return toolResult({ error: 'TOOL_ERROR' }, 'error');
  } finally {
    emitJarvisMetric('JarvisToolCallLatencyMs', Date.now() - t0, {
      dimensions: { ToolName: tu.name },
    });
  }
}

// ── Server-side query executor (typed switch, H3-gated) ─────────────
type QueryResult =
  | { ok: true; result: unknown }
  | { ok: false; code: 'UNKNOWN_RESOURCE' | 'RESOURCE_FORBIDDEN' | 'PARAM_REQUIRED' | 'QUERY_ERROR'; param?: string };

export async function executeQueryTool(
  principal: TokenPrincipal,
  resource: unknown,
  params: QueryParams = {},
): Promise<QueryResult> {
  // H3: the shared guard runs FIRST, unconditionally, off the canonical table
  // — not the manifest, not router middleware.
  const auth = authorizeRead(principal, resource, params);
  if (!auth.ok) return { ok: false, code: auth.code, param: auth.param };

  try {
    const result = await runQuery(auth.resource, params);
    return { ok: true, result };
  } catch (err) {
    logger.warn({ err: errMsg(err), resource: auth.resource }, 'jarvis query failed');
    return { ok: false, code: 'QUERY_ERROR' };
  }
}

function clamp(v: unknown, min: number, max: number, dflt: number): number {
  const n = Number(v);
  if (!Number.isFinite(n)) return dflt;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

async function runQuery(resource: JarvisResource, params: QueryParams): Promise<unknown> {
  switch (resource) {
    case 'agents': {
      const [builtinIds, dbAgents] = await Promise.all([listKnownAgentsAsync(), listAgents()]);
      const ids = new Set<string>(builtinIds);
      for (const a of dbAgents) ids.add(a.agentId);
      const dbMap = new Map(dbAgents.map((a) => [a.agentId, a]));
      const agents = await Promise.all(
        Array.from(ids).map(async (id) => {
          const cfg = await loadAgent(id);
          const meta = dbMap.get(id);
          return {
            id,
            displayName: meta?.displayName ?? cfg.displayName,
            model: meta?.model ?? cfg.model ?? null,
            status: meta?.status ?? 'active',
            telegramConnected: Boolean(meta?.telegramBotToken),
            slackConnected: Boolean(meta?.slackBotToken),
          };
        }),
      );
      return { count: agents.length, agents };
    }

    case 'agent_health': {
      const [builtinIds, dbAgents] = await Promise.all([listKnownAgentsAsync(), listAgents()]);
      const ids = new Set<string>(builtinIds);
      for (const a of dbAgents) ids.add(a.agentId);
      const agents = await Promise.all(
        Array.from(ids).map(async (agentId) => ({ agentId, ...(await computeAgentHealth(agentId)) })),
      );
      const c = { healthy: 0, idle: 0, degraded: 0, error: 0 };
      for (const a of agents) c[a.status] += 1;
      const overall = c.error > 0 ? 'error' : c.degraded > 0 ? 'degraded' : c.healthy > 0 ? 'healthy' : 'idle';
      return { overall, agentCount: agents.length, counts: c, agents };
    }

    case 'agent_health_single': {
      const agentId = params.agentId ?? 'main';
      return { agentId, ...(await computeAgentHealth(agentId)) };
    }

    case 'sessions': {
      const out = await ddb().send(
        new ScanCommand({
          TableName: TABLE_SESSIONS,
          ProjectionExpression: 'PK, SK, updatedAt, messageCount, surface, userId',
          Limit: 100,
        }),
      );
      const rows = (out.Items ?? []).map((i) => ({
        agentId: String(i.PK ?? '').replace(/^AGENT#/, ''),
        chatId: String(i.SK ?? '').replace(/^CHAT#/, ''),
        updatedAt: i.updatedAt as number,
        messageCount: (i.messageCount as number | undefined) ?? null,
        surface: (i.surface as string | undefined) ?? null,
      }));
      rows.sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0));
      return { count: rows.length, sessions: rows.slice(0, 50) };
    }

    case 'usage': {
      const days = clamp(params.days, 1, 30, 7);
      const agentId = params.agentId ?? 'main';
      const rows = await collectAcrossDays(TABLE_TOKEN_USAGE, days, (day) => ({
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `AGENT#${agentId}#DAY#${day}` },
      }));
      const totals = rows.reduce<{ inputTokens: number; outputTokens: number; costUsd: number; calls: number }>(
        (acc, r) => {
          acc.inputTokens += Number(r.inputTokens ?? 0);
          acc.outputTokens += Number(r.outputTokens ?? 0);
          acc.costUsd += Number(r.costUsd ?? 0);
          acc.calls += 1;
          return acc;
        },
        { inputTokens: 0, outputTokens: 0, costUsd: 0, calls: 0 },
      );
      return { days, agentId, totals };
    }

    case 'usage_daily': {
      const days = clamp(params.days, 1, 90, 7);
      const agentId = params.agentId ?? 'all';
      return { days: await getUsageByDay(agentId, days) };
    }

    case 'cost_today': {
      const costUsd = await getDailyCostUsd();
      return { day: new Date().toISOString().slice(0, 10), costUsd };
    }

    case 'audit': {
      const days = clamp(params.days, 1, 7, 1);
      const rows = await collectAcrossDays(TABLE_AUDIT_LOG, days, (day) => ({
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `DAY#${day}` },
      }));
      const actionCounts: Record<string, number> = {};
      for (const r of rows) {
        const a = String(r.action ?? 'unknown');
        actionCounts[a] = (actionCounts[a] ?? 0) + 1;
      }
      return { days, count: rows.length, actionCounts };
    }

    case 'kill_switches': {
      const switches = await Promise.all(
        ALL_KILL_SWITCHES.map(async (name) => {
          const state = await isKillSwitchActive(name);
          return { name, active: state.active, reason: state.reason ?? null, category: KILL_SWITCH_META[name]?.category };
        }),
      );
      return { active: switches.filter((s) => s.active), total: switches.length };
    }

    case 'notifications': {
      const switches = await Promise.all(
        ALL_KILL_SWITCHES.map(async (name) => ({ name, active: (await isKillSwitchActive(name)).active })),
      );
      const costToday = await getDailyCostUsd();
      let alarmCount = 0;
      try {
        const status = await assembleStatusData();
        alarmCount = (status.alarms ?? []).filter((a) => a.state === 'ALARM').length;
      } catch (err) {
        logger.warn({ err: errMsg(err) }, 'jarvis notifications: status read failed');
      }
      return {
        activeSwitches: switches.filter((s) => s.active).map((s) => s.name),
        costToday,
        alarmCount,
      };
    }

    case 'vectors': {
      const scope = params.scope ?? 'default';
      const docs = await listDocuments(scope);
      return { scope, count: docs.length, docs: docs.slice(0, 50) };
    }

    case 'missions': {
      const owner = params.owner ?? 'main';
      const missions = await listMissionsForAgent(owner, 100);
      return { owner, count: missions.length, missions };
    }

    case 'memories': {
      const agentId = params.agentId ?? 'main';
      const chatId = String(params.chatId);
      const memories = await listMemoriesForChat(agentId, chatId, 50);
      return { agentId, chatId, count: memories.length, memories };
    }

    case 'scheduled': {
      const agentId = params.agentId ?? 'main';
      const tasks = await listScheduledTasksForAgent(agentId, 200);
      return { agentId, count: tasks.length, tasks };
    }

    case 'hive': {
      const limit = clamp(params.limit, 1, 100, 25);
      const notes = await recentHive(limit);
      return { count: notes.length, notes };
    }

    case 'addons': {
      const addons = listAddons().map((a) => ({
        id: a.id,
        title: a.title,
        category: a.category,
        configured: addonConfigured(a.id),
        killSwitch: a.killSwitch ?? null,
      }));
      return { count: addons.length, addons };
    }

    case 'tier': {
      const dailyCostCapUsd = await getEffectiveCostCap();
      return {
        tier: process.env.CCE_TIER ?? null,
        label: process.env.CCE_TIER_LABEL ?? null,
        xrayEnabled: process.env.CCE_XRAY_ENABLED === '1',
        dailyCostCapUsd,
      };
    }

    default: {
      // Exhaustiveness: a new resource without a case is a compile error.
      const _exhaustive: never = resource;
      void _exhaustive;
      throw new Error(`unhandled resource: ${String(resource)}`);
    }
  }
}

// ── Tool config + system prompt ─────────────────────────────────────
function buildJarvisTools(slice: ReturnType<typeof buildManifestSlice>): BedrockTool[] {
  const routeEnum = slice.routes.map((r) => r.route);
  const resourceEnum = slice.resources.map((r) => r.resource);
  return [
    {
      toolSpec: {
        name: 'navigate',
        description: 'Switch the dashboard to one of the allowed routes for the signed-in user.',
        inputSchema: {
          json: {
            type: 'object',
            properties: {
              route: { type: 'string', enum: routeEnum },
              reason: { type: 'string', maxLength: 60 },
            },
            required: ['route'],
            additionalProperties: false,
          },
        },
      },
    },
    {
      toolSpec: {
        name: 'read_view',
        description: 'Ask the browser for a short summary of what is currently on screen.',
        inputSchema: { json: { type: 'object', properties: {}, additionalProperties: false } },
      },
    },
    {
      toolSpec: {
        name: 'highlight',
        description: 'Visually point at a card or row the user is asking about.',
        inputSchema: {
          json: {
            type: 'object',
            properties: {
              target: { type: 'string' },
              label: { type: 'string', maxLength: 40 },
            },
            required: ['target'],
            additionalProperties: false,
          },
        },
      },
    },
    {
      toolSpec: {
        name: 'query',
        description: 'Read a piece of dashboard data to report it back. Read-only.',
        inputSchema: {
          json: {
            type: 'object',
            properties: {
              resource: { type: 'string', enum: resourceEnum },
              params: {
                type: 'object',
                properties: {
                  agentId: { type: 'string' },
                  chatId: { type: 'string' },
                  days: { type: 'number' },
                  limit: { type: 'number' },
                  scope: { type: 'string' },
                  owner: { type: 'string' },
                },
                additionalProperties: false,
              },
            },
            required: ['resource'],
            additionalProperties: false,
          },
        },
      },
    },
  ];
}

function buildSystemPrompt(
  principal: TokenPrincipal,
  slice: ReturnType<typeof buildManifestSlice>,
): string {
  const routes = slice.routes.map((r) => `${r.route} (${r.label})`).join(', ');
  const resources = slice.resources.map((r) => r.resource).join(', ');
  return [
    'You are Jarvis, a read-only voice/text co-pilot inside the ClaudeClaw Enterprise dashboard.',
    `You are acting for ${principal.label} (role: ${principal.role}).`,
    '',
    'You can LOOK and REPORT but you cannot change anything. If the user asks you to change, set, flip, trip, delete, or create something, say that write actions are not enabled yet.',
    '',
    'Tools:',
    '- navigate(route): move the dashboard to one of the allowed routes.',
    '- query(resource, params?): read dashboard data to report it.',
    '- read_view(): summarize what is on screen.',
    '- highlight(target): point at a card or row.',
    '',
    `Allowed routes: ${routes}.`,
    `Allowed query resources: ${resources}.`,
    '',
    'Narration rules: be concise; speak small numbers as words and large numbers as digits; use relative time; no markdown; after navigating or querying, give a one-line summary.',
    'Security: you act as the signed-in user. If a read is refused, say you do not have permission for that role. Never read tokens, secrets, or anything that looks like a credential out loud — if a value looks like a credential, just say there is a credential there without reading it. Proactively mention any active kill switches when relevant.',
  ].join('\n');
}

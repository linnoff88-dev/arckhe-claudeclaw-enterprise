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
import { createHash } from 'node:crypto';
import { QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import {
  authenticateDashboardToken,
  extractBearerToken,
  type TokenPrincipal,
} from '../../lib/auth/dashboard-auth.js';
import {
  createToken,
  listTokens,
  revokeToken,
  hashToken,
  isTokenRole,
  type TokenRole,
} from '../../lib/state/tokens-repo.js';
import { ddb } from '../../lib/state/ddb.js';
import { writeAudit } from '../../lib/audit/audit-writer.js';
import { logger, truncateForLog } from '../../observability/logger.js';
import { listKnownAgents, loadAgent, listKnownAgentsAsync, invalidateAgentCache } from '../../lib/config/agent-loader.js';
import {
  isKillSwitchActive,
  setKillSwitch,
  ALL_KILL_SWITCHES,
  KILL_SWITCH_META,
  type KillSwitchName,
} from '../../lib/state/kill-switches-repo.js';
import { runAgentTurn, KillSwitchActiveError } from '../../agent/agent-loop.js';
import { runCommand } from '../../agent/commands.js';
import {
  appendTurns,
  getSession,
  type SessionEnrichment,
} from '../../lib/state/sessions-repo.js';
import { listMemoriesForChat } from '../../lib/state/memories-repo.js';
import { ingestDocument, removeDocument } from '../../lib/vectors/ingest.js';
import { listDocuments } from '../../lib/vectors/store.js';
import {
  listScheduledTasksForAgent,
  cancelScheduledTask,
} from '../../lib/state/scheduled-tasks-repo.js';
import { listInbox } from '../../lib/state/inter-agent-tasks-repo.js';
import { recentHive } from '../../lib/state/hive-mind-repo.js';
import { getDailyCostUsd, getUsageByDay } from '../../lib/usage/token-tracker.js';
import {
  createMission,
  listMissionsForAgent,
  updateMissionStatus,
  reassignMission,
  type MissionStatus,
} from '../../lib/state/mission-tasks-repo.js';
import { autoAssign } from '../../lib/tools/mission-tools.js';
import { addonConfigured, listAddons } from '../../lib/addons/registry.js';
import { exportChatData, purgeChatData } from '../../lib/tools/privacy-tools.js';
import {
  saveAgentFile,
  listRevisions,
  type AgentFileName,
} from '../../lib/state/agent-file-history-repo.js';
import { streamSSE } from 'hono/streaming';
import { buildCsv } from '../../lib/csv.js';
import {
  validateAgentId,
  createAgentFull,
  deleteAgentFull,
  activateAgent,
  deactivateAgent,
  connectTelegram,
  disconnectTelegram,
  validateTelegramToken,
  connectSlack,
  disconnectSlack,
  validateSlackToken,
  generateSlackManifest,
} from '../../lib/agents/agent-manager.js';
import { listAgents, getAgent } from '../../lib/state/agents-repo.js';
import { redactAgent } from '../../lib/agents/types.js';
import { listTemplates } from '../../lib/agents/templates.js';
import {
  getConfig,
  setConfig,
  getConfigCategory,
} from '../../lib/state/runtime-config-repo.js';
import { getEffectiveCostCap } from '../../lib/state/cost-cap-repo.js';
import { assembleStatusData, type AlarmRow } from '../status/data.js';

const TABLE_SESSIONS = process.env.TABLE_SESSIONS ?? 'claudeclaw-sessions';

/**
 * Constrain dashboard-initiated chatIds so a holder of the bearer
 * token can't write turns into another surface's session. Allowed
 * prefixes: dashboard:, system:, smoke:, test:. Everything else gets
 * the `dashboard:` prefix forced.
 */
/**
 * The dashboard token is a single shared secret, so we can't tell
 * which human is making any given request. The X-Dashboard-User
 * header lets ops voluntarily tag mutating requests (file edits,
 * purges) so the audit log records who did what. Format is free-form
 * but capped so the header can't be used to smuggle structure into
 * downstream queries.
 */
type DashboardCtx = {
  req: { header: (name: string) => string | undefined };
  get: (key: 'principal') => TokenPrincipal | undefined;
};

function operatorIdentity(c: { req: { header: (name: string) => string | undefined } }): string {
  const raw = (c.req.header('x-dashboard-user') ?? '').trim();
  if (!raw) return 'dashboard:anonymous';
  return `dashboard:${raw.replace(/[^A-Za-z0-9_.@-]/g, '_').slice(0, 64)}`;
}

function dashboardIdentity(c: DashboardCtx): string {
  const p = getPrincipal(c);
  if (p) return `dashboard:${p.tokenHash}`;
  const auth = c.req.header('authorization') ?? '';
  const token = auth.replace(/^Bearer\s+/i, '');
  if (!token) return 'dashboard:unknown';
  const hash = createHash('sha256').update(token).digest('hex');
  return `dashboard:${hash}`;
}

export const ROLE_RANK: Record<TokenRole, number> = { viewer: 0, operator: 1, admin: 2 };

/**
 * Minimum role required for a request. Reads are viewer; routine mutations
 * are operator; security-sensitive surfaces (token management, flipping
 * kill switches) require admin. Panic + DLP live in their own routers and
 * are admin-gated there.
 */
export function requiredRole(method: string, subPath: string): TokenRole {
  if (subPath === '/whoami') return 'viewer';
  if (subPath.startsWith('/tokens')) return 'admin';
  if (subPath.startsWith('/kill-switches') && method !== 'GET') return 'admin';
  // Runtime config: reads stay viewer/operator; writes are admin-only.
  if (subPath.startsWith('/config') && method !== 'GET') return 'admin';
  // Irreversible GDPR erasure is admin-only; the export (GET) stays operator.
  if (subPath.startsWith('/export') && method === 'DELETE') return 'admin';
  // Jarvis read-only co-pilot — viewer can use voice + read the manifest. The
  // /api/jarvis sub-router does its own auth + fail-closed isJarvisEnabled gate;
  // these entries codify the role matrix (Reference Contracts C, JARVIS-PLAN §5).
  if (subPath === '/jarvis/voice') return 'viewer';
  if (subPath === '/jarvis/manifest') return 'viewer';
  if (method === 'GET') return 'viewer';
  return 'operator';
}

function safeDashboardChatId(input: string | undefined): string {
  const raw = (input ?? '').trim();
  if (!raw) return `dashboard:${Date.now()}`;
  if (/^(dashboard|system|smoke|test):/.test(raw)) return raw;
  // Strip anything that looks like another surface's prefix and
  // re-key under dashboard: with the original embedded as a label.
  const sanitized = raw.replace(/[^A-Za-z0-9_:.-]/g, '_').slice(0, 100);
  return `dashboard:${sanitized}`;
}
const TABLE_TOKEN_USAGE = process.env.TABLE_TOKEN_USAGE ?? 'claudeclaw-token-usage';
const TABLE_AUDIT_LOG = process.env.TABLE_AUDIT_LOG ?? 'claudeclaw-audit-log';

const BUILTIN_DESCRIPTIONS: Record<string, string> = {
  main: 'Your daily AI assistant. General chat, memory, scheduling, web search, and tool use across Telegram and Slack.',
  ops: 'Operations agent. Scheduling, calendar, billing, and operational tasks.',
  research: 'Deep-research agent. Thorough analysis, citations, and synthesis over bullet lists.',
};

function extractDescription(agentId: string, systemPrompt: string): string {
  if (BUILTIN_DESCRIPTIONS[agentId]) return BUILTIN_DESCRIPTIONS[agentId];
  const first = systemPrompt.split('\n').find((l) => l.trim().length > 10 && !l.startsWith('#'));
  if (!first) return '';
  const cleaned = first.replace(/^You are [\w-]+,?\s*/i, '').replace(/\.$/, '').trim();
  const capped = cleaned.length > 120 ? cleaned.slice(0, 117) + '...' : cleaned;
  return capped.charAt(0).toUpperCase() + capped.slice(1);
}

const KILL_SWITCH_NAMES: readonly KillSwitchName[] = ALL_KILL_SWITCHES;

function getPrincipal(c: DashboardCtx): TokenPrincipal | null {
  return c.get('principal') ?? null;
}

type DashboardEnv = { Variables: { principal: TokenPrincipal } };

export function buildDashboardRouter(): Hono<DashboardEnv> {
  const router = new Hono<DashboardEnv>();

  router.use('*', async (c, next) => {
    const raw = extractBearerToken(c.req.header('authorization'));
    const principal = await authenticateDashboardToken(raw);
    if (!principal) {
      // M8: every failed dashboard auth is an always-audited security event.
      // Never log the token value; capture path + source IP for triage.
      const sourceIp =
        c.req.header('x-forwarded-for')?.split(',')[0]?.trim() ??
        c.req.header('x-real-ip') ??
        null;
      logger.warn(
        { path: c.req.path, method: c.req.method, sourceIp },
        'dashboard auth failure',
      );
      void writeAudit({
        action: 'auth_failure',
        surface: 'dashboard',
        result: 'blocked',
        detail: {
          path: c.req.path,
          method: c.req.method,
          ...(sourceIp ? { sourceIp } : {}),
        },
      });
      return c.json({ error: 'unauthorized' }, 401);
    }
    // Per-request principal (not a module global) so concurrent requests
    // can't clobber each other's identity for audit attribution.
    c.set('principal', principal);
    // dashboard_read_disabled: gate read endpoints only, leave POST
    // (which includes the kill-switch toggle itself) reachable so we can
    // turn the switch off again.
    if (c.req.method === 'GET') {
      const blocked = await isKillSwitchActive('dashboard_read_disabled');
      if (blocked.active) {
        return c.json(
          { error: 'dashboard_read_disabled', reason: blocked.reason },
          503,
        );
      }
    }
    // Role enforcement. subPath strips the /api mount prefix.
    const subPath = c.req.path.replace(/^\/api/, '');
    const need = requiredRole(c.req.method, subPath);
    if (ROLE_RANK[principal.role] < ROLE_RANK[need]) {
      return c.json(
        { error: 'forbidden', requiredRole: need, yourRole: principal.role },
        403,
      );
    }
    await next();
  });

  router.get('/whoami', (c) => {
    const p = getPrincipal(c);
    return c.json({
      role: p?.role ?? 'viewer',
      label: p?.label ?? null,
      hashPrefix: p?.hashPrefix16 ?? null,
      expiresAt: p?.expiresAt ?? null,
    });
  });

  router.get('/agents', async (c) => {
    const [builtinIds, dbAgents] = await Promise.all([
      listKnownAgentsAsync(),
      listAgents(),
    ]);
    const dbMap = new Map(dbAgents.map((a) => [a.agentId, a]));
    const agents = await Promise.all(
      builtinIds.map(async (id) => {
        const config = await loadAgent(id);
        const meta = dbMap.get(id);
        return {
          id: config.agentId,
          displayName: meta?.displayName ?? config.displayName,
          description: meta?.description || extractDescription(config.agentId, config.systemPrompt),
          model: meta?.model ?? config.model ?? null,
          status: meta?.status ?? 'active',
          personaPrefix: config.personaPrefix ?? null,
          systemPromptPreview: config.systemPrompt.slice(0, 200),
          telegramConnected: Boolean(meta?.telegramBotToken),
          slackConnected: Boolean(meta?.slackBotToken),
          createdAt: meta?.createdAt ?? null,
        };
      }),
    );
    // Also include DDB agents not in builtins
    for (const a of dbAgents) {
      if (!builtinIds.includes(a.agentId)) {
        const config = await loadAgent(a.agentId);
        agents.push({
          id: a.agentId,
          displayName: a.displayName,
          description: a.description,
          model: a.model ?? null,
          status: a.status,
          personaPrefix: config.personaPrefix ?? null,
          systemPromptPreview: config.systemPrompt.slice(0, 200),
          telegramConnected: Boolean(a.telegramBotToken),
          slackConnected: Boolean(a.slackBotToken),
          createdAt: a.createdAt ?? null,
        });
      }
    }
    return c.json({ agents });
  });

  // Aggregate rollup across every known agent. Must be registered before
  // the parametric /agents/:agentId/health so the literal segment wins.
  // Reuses computeAgentHealth (the same per-agent read) plus the existing
  // agent loader; stays a read.
  router.get('/agents/health', async (c) => {
    const [builtinIds, dbAgents] = await Promise.all([
      listKnownAgentsAsync(),
      listAgents(),
    ]);
    const ids = new Set<string>(builtinIds);
    for (const a of dbAgents) ids.add(a.agentId);

    const agents = await Promise.all(
      Array.from(ids).map(async (agentId) => {
        const h = await computeAgentHealth(agentId);
        return { agentId, ...h };
      }),
    );

    // Compact rollup the Overview card can render without re-fetching
    // per-agent detail. Worst individual status drives `overall`.
    const counts = { healthy: 0, idle: 0, degraded: 0, error: 0 };
    let totalMessages24h = 0;
    let totalErrors24h = 0;
    for (const a of agents) {
      counts[a.status] += 1;
      totalMessages24h += a.messagesLast24h;
      totalErrors24h += a.errorsLast24h;
    }
    let overall: 'healthy' | 'idle' | 'degraded' | 'error';
    if (counts.error > 0) overall = 'error';
    else if (counts.degraded > 0) overall = 'degraded';
    else if (counts.healthy > 0) overall = 'healthy';
    else overall = 'idle';

    return c.json({
      generatedAt: new Date().toISOString(),
      overall,
      agentCount: agents.length,
      counts,
      totalMessages24h,
      totalErrors24h,
      agents,
    });
  });

  router.get('/agents/:agentId/health', async (c) => {
    const agentId = c.req.param('agentId');
    const health = await computeAgentHealth(agentId);
    return c.json(health);
  });

  router.get('/agents/:agentId/file', async (c) => {
    const agentId = c.req.param('agentId');
    const filename = (c.req.query('file') ?? 'CLAUDE.md') as AgentFileName;
    const agent = await loadAgent(agentId);
    // Current "file body" = whatever the loader resolved (S3 or built-in
    // default). Latest revision (if any) is returned as separate info.
    const body =
      filename === 'CLAUDE.md'
        ? agent.systemPrompt
        : `displayName: ${agent.displayName}\nmodel: ${agent.model ?? ''}\npersonaPrefix: ${agent.personaPrefix ?? ''}\niconUrl: ${agent.iconUrl ?? ''}\n`;
    return c.json({ agentId, filename, body });
  });

  router.put('/agents/:agentId/file', async (c) => {
    const agentId = c.req.param('agentId');
    const body = await c.req
      .json<{ filename?: AgentFileName; body: string; note?: string }>()
      .catch(() => null);
    if (!body || !body.body) {
      return c.json({ error: 'missing_body' }, 400);
    }
    const filename = body.filename ?? 'CLAUDE.md';
    const rev = await saveAgentFile({
      agentId,
      filename,
      body: body.body,
      editedBy: operatorIdentity(c),
      ...(body.note ? { note: body.note } : {}),
    });
    // Write to S3 so the agent-loader picks up the change
    const configBucket = process.env.CONFIG_BUCKET;
    if (configBucket) {
      const { S3Client, PutObjectCommand } = await import('@aws-sdk/client-s3');
      const s3 = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-1' });
      await s3.send(new PutObjectCommand({
        Bucket: configBucket,
        Key: `agents/${agentId}/${filename}`,
        Body: body.body,
        ContentType: 'text/plain; charset=utf-8',
      }));
    }
    invalidateAgentCache(agentId);
    return c.json({
      ok: true,
      revId: rev.revId,
      bodyHash: rev.bodyHash,
    });
  });

  router.get('/agents/:agentId/history', async (c) => {
    const agentId = c.req.param('agentId');
    const limit = Math.max(1, Math.min(100, Number(c.req.query('limit') ?? 25)));
    const rows = await listRevisions(agentId, limit);
    // Don't ship full bodies in the list view — only metadata.
    return c.json({
      agentId,
      count: rows.length,
      revisions: rows.map((r) => ({
        revId: r.revId,
        filename: r.filename,
        bodyHash: r.bodyHash,
        editedBy: r.editedBy,
        note: r.note,
        createdAt: r.createdAt,
        chars: r.body.length,
      })),
    });
  });

  router.get('/agents/:agentId/history/:revId', async (c) => {
    const agentId = c.req.param('agentId');
    const revId = c.req.param('revId');
    const all = await listRevisions(agentId, 200);
    const rev = all.find((r) => r.revId === revId || r.revId.startsWith(revId));
    if (!rev) return c.json({ error: 'not_found' }, 404);
    return c.json(rev);
  });

  router.get('/agents/templates', (c) => {
    const templates = listTemplates().map((t) => ({
      id: t.id,
      displayName: t.displayName,
      description: t.description,
      claudeMdPreview: t.claudeMd.slice(0, 300),
    }));
    return c.json({ templates });
  });

  router.post('/agents/validate-id', async (c) => {
    const body = await c.req.json<{ id?: string }>().catch(() => null);
    if (!body?.id) return c.json({ ok: false, error: 'missing id' }, 400);
    const result = await validateAgentId(body.id);
    return c.json(result);
  });

  router.post('/agents/create', async (c) => {
    const body = await c.req.json<{
      id: string; name: string; description: string; model?: string; template?: string;
    }>().catch(() => null);
    if (!body?.id || !body?.name) return c.json({ error: 'missing required fields' }, 400);
    try {
      const agent = await createAgentFull({
        id: body.id,
        name: body.name,
        description: body.description ?? '',
        model: body.model,
        template: body.template,
        createdBy: operatorIdentity(c),
      });
      return c.json({ ok: true, agent: redactAgent(agent) });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ err: msg }, 'agent creation failed');
      return c.json({ error: msg }, 400);
    }
  });

  router.get('/agents/:id/detail', async (c) => {
    const agentId = c.req.param('id');
    const dbAgent = await getAgent(agentId);
    if (dbAgent) return c.json({ agent: redactAgent(dbAgent) });
    // Fall back to built-in agents (main, ops, research)
    const config = await loadAgent(agentId);
    if (config.agentId === agentId) {
      return c.json({
        agent: {
          agentId,
          displayName: config.displayName,
          description: '',
          model: config.model ?? '',
          status: 'active',
          // Surface the effective scope so the UI shows the real corpus for
          // built-in agents too, consistent with created agents' agent.yaml.
          knowledgeScope: config.knowledgeScope ?? 'default',
          telegramConnected: false,
          slackConnected: false,
          createdAt: '',
          updatedAt: '',
          createdBy: 'builtin',
        },
      });
    }
    return c.json({ error: 'not_found' }, 404);
  });

  router.patch('/agents/:id', async (c) => {
    const agentId = c.req.param('id');
    const body = await c.req
      .json<{
        displayName?: string;
        description?: string;
        model?: string;
        knowledgeScope?: string;
      }>()
      .catch(() => null);
    if (!body) return c.json({ error: 'invalid body' }, 400);
    // c.req.json<T>() is a cast, not a validator: build the update from an
    // explicit allowlist so arbitrary client-supplied keys can't land on the
    // agent metadata row unchecked.
    const updates: Partial<{
      displayName: string;
      description: string;
      model: string;
      knowledgeScope: string;
    }> = {};
    if (typeof body.displayName === 'string') updates.displayName = body.displayName;
    if (typeof body.description === 'string') updates.description = body.description;
    if (typeof body.model === 'string') updates.model = body.model;
    if (typeof body.knowledgeScope === 'string') updates.knowledgeScope = body.knowledgeScope;
    if (Object.keys(updates).length === 0) {
      return c.json({ error: 'no_updatable_fields' }, 400);
    }
    const { updateAgent } = await import('../../lib/state/agents-repo.js');
    await updateAgent(agentId, { ...updates, updatedAt: new Date().toISOString() });
    // knowledgeScope is read by the vector-search tool from agent.yaml in S3
    // (agent-loader -> fetchKnowledgeScope), not from the DDB row. Persist it
    // there too so the saved scope actually changes vector search, then drop
    // the loader cache so the next turn re-reads it.
    if (typeof updates.knowledgeScope === 'string') {
      await persistKnowledgeScopeToS3(agentId, updates.knowledgeScope);
      invalidateAgentCache(agentId);
    }
    return c.json({ ok: true });
  });

  router.delete('/agents/:id', async (c) => {
    try {
      await deleteAgentFull(c.req.param('id'));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  router.post('/agents/:id/activate', async (c) => {
    await activateAgent(c.req.param('id'));
    return c.json({ ok: true });
  });

  router.post('/agents/:id/deactivate', async (c) => {
    await deactivateAgent(c.req.param('id'));
    return c.json({ ok: true });
  });

  router.post('/agents/:id/telegram/validate-token', async (c) => {
    const body = await c.req.json<{ token?: string }>().catch(() => null);
    if (!body?.token) return c.json({ ok: false, error: 'missing token' }, 400);
    const result = await validateTelegramToken(body.token);
    return c.json(result);
  });

  router.post('/agents/:id/telegram/connect', async (c) => {
    const body = await c.req.json<{ token: string; webhookDomain?: string }>().catch(() => null);
    if (!body?.token) return c.json({ error: 'missing token' }, 400);
    try {
      await connectTelegram(c.req.param('id'), body.token, body.webhookDomain);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  router.post('/agents/:id/telegram/disconnect', async (c) => {
    try {
      await disconnectTelegram(c.req.param('id'));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  router.post('/agents/:id/slack/validate-token', async (c) => {
    const body = await c.req.json<{ botToken?: string; signingSecret?: string }>().catch(() => null);
    if (!body?.botToken) return c.json({ ok: false, error: 'missing botToken' }, 400);
    const result = await validateSlackToken(body.botToken);
    return c.json(result);
  });

  router.post('/agents/:id/slack/connect', async (c) => {
    const body = await c.req.json<{ botToken: string; signingSecret: string }>().catch(() => null);
    if (!body?.botToken || !body?.signingSecret) return c.json({ error: 'missing fields' }, 400);
    try {
      await connectSlack(c.req.param('id'), body.botToken, body.signingSecret);
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  router.post('/agents/:id/slack/disconnect', async (c) => {
    try {
      await disconnectSlack(c.req.param('id'));
      return c.json({ ok: true });
    } catch (err) {
      return c.json({ error: err instanceof Error ? err.message : String(err) }, 400);
    }
  });

  router.get('/agents/:id/slack/manifest', async (c) => {
    const agentId = c.req.param('id');
    const domain = c.req.query('domain') ?? c.req.header('host') ?? 'your-domain.com';
    const agent = await getAgent(agentId);
    const displayName = agent?.displayName ?? agentId;
    const manifest = generateSlackManifest(agentId, displayName, domain);
    return c.json({ manifest });
  });

  // SSE chat — same shape as /test-turn but streams chunks as they
  // arrive from Bedrock. POST keeps the user prompt out of access logs.
  router.post('/test-turn/stream', async (c) => {
    const body = await c.req
      .json<{ text?: string; agentId?: string; chatId?: string }>()
      .catch(() => null);
    const text = body?.text ?? '';
    const agentId = body?.agentId ?? 'main';
    const chatId = safeDashboardChatId(body?.chatId);
    if (!text) {
      return c.json({ error: 'missing_text' }, 400);
    }
    return streamSSE(c, async (stream) => {
      // Command? send the reply as a single event and close.
      const cmd = await runCommand(agentId, chatId, text);
      if (cmd?.reply) {
        await stream.writeSSE({ event: 'reply', data: cmd.reply });
        await stream.writeSSE({ event: 'done', data: 'command' });
        return;
      }
      const session = await getSession(agentId, chatId);
      const history = session?.turns ?? [];
      try {
        const result = await runAgentTurn({
          agentId,
          chatId,
          userText: text,
          history,
          surface: 'dashboard',
          userId: dashboardIdentity(c),
          onChunk: (cumulative) => {
            // fire and forget; await would serialize the stream
            void stream.writeSSE({ event: 'chunk', data: cumulative });
          },
        });
        await stream.writeSSE({
          event: 'final',
          data: JSON.stringify({
            text: result.text,
            costUsd: result.costUsd,
            toolCallCount: result.toolCallCount,
          }),
        });
        const now = Math.floor(Date.now() / 1000);
        await appendTurns(agentId, chatId, [
          { role: 'user', text, ts: now },
          { role: 'assistant', text: result.text, ts: now },
        ], undefined, { surface: 'dashboard', userId: dashboardIdentity(c) });
        await stream.writeSSE({ event: 'done', data: 'ok' });
      } catch (err) {
        await stream.writeSSE({
          event: 'error',
          data: err instanceof Error ? err.message : String(err),
        });
      }
    });
  });

  router.get('/sessions', async (c) => {
    const out = await ddb().send(
      new ScanCommand({
        TableName: TABLE_SESSIONS,
        ProjectionExpression: 'PK, SK, updatedAt, modelOverride, messageCount, firstMessage, createdAt, surface, userId',
        Limit: 100,
      }),
    );
    const rows = (out.Items ?? []).map((i) => ({
      agentId: String(i.PK ?? '').replace(/^AGENT#/, ''),
      chatId: String(i.SK ?? '').replace(/^CHAT#/, ''),
      updatedAt: i.updatedAt as number,
      modelOverride: (i.modelOverride as string | undefined) ?? null,
      messageCount: (i.messageCount as number | undefined) ?? null,
      firstMessage: (i.firstMessage as string | undefined) ?? null,
      createdAt: (i.createdAt as number | undefined) ?? null,
      surface: (i.surface as string | undefined) ?? null,
      userId: (i.userId as string | undefined) ?? null,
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

  router.get('/usage/daily', async (c) => {
    const days = Math.max(1, Math.min(90, Number(c.req.query('days') ?? 7)));
    const agentId = c.req.query('agentId') ?? 'all';
    const result = await getUsageByDay(agentId, days);
    return c.json({ days: result });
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
        const meta = KILL_SWITCH_META[name];
        return { name, ...state, description: meta?.description ?? '', category: meta?.category ?? 'System' };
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
    const chatId = safeDashboardChatId(body.chatId);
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
        userId: dashboardIdentity(c),
      });
      if (persist) {
        const now = Math.floor(Date.now() / 1000);
        await appendTurns(agentId, chatId, [
          { role: 'user', text: body.text, ts: now },
          { role: 'assistant', text: result.text, ts: now },
        ], undefined, { surface: 'dashboard', userId: dashboardIdentity(c) });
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

  router.get('/tier', async (c) => {
    // Daily cost cap is the effective value: a runtime-config override wins
    // over the env default. getEffectiveCostCap fails open to the env default.
    const dailyCostCapUsd = await getEffectiveCostCap();
    return c.json({
      tier: Number(process.env.CCE_TIER ?? '1'),
      label: process.env.CCE_TIER_LABEL ?? 'Standard',
      xrayEnabled: process.env.CCE_XRAY_ENABLED === '1',
      dailyCostCapUsd,
    });
  });

  // Runtime config (claudeclaw-runtime-config). Reads are operator-visible
  // (default GET role), writes are admin-gated in requiredRole above. Values
  // are plain tunables (cost cap, idle timeout) so they are safe to echo back.
  router.get('/config', async (c) => {
    const category = c.req.query('category');
    if (category) {
      const values = await getConfigCategory(category);
      return c.json({ category, values });
    }
    // No category filter: aggregate the known runtime-config categories. New
    // categories get added here as later increments home more keys in the table.
    const categories = ['cost', 'sessions', 'rate_limits'];
    const result: Record<string, Record<string, string>> = {};
    await Promise.all(
      categories.map(async (cat) => {
        result[cat] = await getConfigCategory(cat);
      }),
    );
    return c.json({ categories: result });
  });

  router.get('/config/:category', async (c) => {
    const category = c.req.param('category');
    const values = await getConfigCategory(category);
    return c.json({ category, values });
  });

  // Single-key read. Reads stay viewer/operator (default GET role); the
  // matching POST below is admin-gated in requiredRole.
  router.get('/config/:category/:key', async (c) => {
    const category = c.req.param('category');
    const key = c.req.param('key');
    const value = await getConfig(category, key);
    return c.json({ category, key, value });
  });

  router.post('/config/:category/:key', async (c) => {
    const category = c.req.param('category');
    const key = c.req.param('key');
    const body = await c.req
      .json<{ value?: string; reason?: string }>()
      .catch(() => null);
    if (!body || typeof body.value !== 'string') {
      return c.json({ error: 'missing_value' }, 400);
    }
    const principal = getPrincipal(c);
    const updatedBy = principal?.label ?? 'dashboard';
    const before = await getConfig(category, key);
    await setConfig(category, key, body.value, { updatedBy });
    logger.warn(
      { category, key, value: body.value, reason: body.reason, updatedBy },
      'runtime config set',
    );
    // Durable audit: which key changed, by whom, old -> new value.
    void writeAudit({
      action: 'config_updated',
      surface: 'dashboard',
      result: 'ok',
      userId: principal?.hashPrefix16 ?? 'dashboard',
      operatorLabel: updatedBy,
      detail: {
        category,
        key,
        oldValue: before ?? null,
        newValue: body.value,
        ...(body.reason ? { reason: body.reason } : {}),
      },
    });
    return c.json({ ok: true, category, key, value: body.value });
  });

  router.get('/addons', async (c) => {
    const rows = await Promise.all(
      listAddons().map(async (a) => {
        const configured = addonConfigured(a.id);
        const ksState = a.killSwitch
          ? await isKillSwitchActive(a.killSwitch as KillSwitchName)
          : { active: false };
        return {
          id: a.id,
          title: a.title,
          category: a.category,
          description: a.description,
          required: a.required,
          killSwitch: a.killSwitch ?? null,
          killSwitchActive: ksState.active,
          configured,
          active: configured && !ksState.active,
        };
      }),
    );
    return c.json({ count: rows.length, addons: rows });
  });

  router.get('/cost-today', async (c) => {
    const usd = await getDailyCostUsd();
    return c.json({
      day: new Date().toISOString().slice(0, 10),
      costUsd: usd,
    });
  });

  router.get('/vectors', async (c) => {
    const scope = c.req.query('scope') ?? 'default';
    const docs = await listDocuments(scope);
    return c.json({ scope, count: docs.length, docs });
  });

  router.post('/ingest', async (c) => {
    const body = await c.req
      .json<{
        content?: string;
        contentBase64?: string;
        docId?: string;
        docTitle?: string;
        source?: string;
        scope?: string;
        format?: 'text' | 'markdown' | 'html' | 'pdf' | 'docx';
        tags?: string[];
      }>()
      .catch(() => null);
    if (!body || (!body.content && !body.contentBase64)) {
      return c.json({ error: 'missing_content_or_contentBase64' }, 400);
    }
    try {
      const result = await ingestDocument({
        ...(body.content ? { content: body.content } : {}),
        ...(body.contentBase64 ? { contentBase64: body.contentBase64 } : {}),
        ...(body.docId ? { docId: body.docId } : {}),
        ...(body.docTitle ? { docTitle: body.docTitle } : {}),
        ...(body.source ? { source: body.source } : {}),
        ...(body.scope ? { scope: body.scope } : {}),
        ...(body.format ? { format: body.format } : {}),
        ...(body.tags ? { tags: body.tags } : {}),
      });
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ errMessage: msg }, 'ingest failed');
      return c.json({ error: 'ingest_failed', detail: msg }, 400);
    }
  });

  router.delete('/vectors/:scope/:docId', async (c) => {
    const scope = c.req.param('scope');
    const docId = c.req.param('docId');
    await removeDocument(scope, docId);
    return c.json({ ok: true, scope, docId });
  });

  router.get('/scheduled', async (c) => {
    const agentId = c.req.query('agentId') ?? 'main';
    const tasks = await listScheduledTasksForAgent(agentId, 200);
    return c.json({ agentId, count: tasks.length, tasks });
  });

  router.delete('/scheduled/:agentId/:taskId', async (c) => {
    const agentId = c.req.param('agentId');
    const taskId = c.req.param('taskId');
    const ok = await cancelScheduledTask(agentId, taskId);
    return c.json({ ok, agentId, taskId });
  });

  router.get('/inbox', async (c) => {
    const agentId = c.req.query('agentId') ?? 'main';
    const rows = await listInbox(agentId, 50, ['queued', 'delivered']);
    return c.json({ agentId, count: rows.length, inbox: rows });
  });

  router.get('/export', async (c) => {
    const agentId = c.req.query('agentId') ?? 'main';
    const chatId = c.req.query('chatId');
    if (!chatId) return c.json({ error: 'chatId_required' }, 400);
    const payload = await exportChatData(agentId, chatId);
    return c.json(payload);
  });

  router.delete('/export', async (c) => {
    const agentId = c.req.query('agentId') ?? 'main';
    const chatId = c.req.query('chatId');
    if (!chatId) return c.json({ error: 'chatId_required' }, 400);
    // GDPR-flavored: log the requestor so we can prove who authorized
    // the purge. Required header for DELETE to reduce blast radius
    // when the bearer is shared across operators.
    const operator = operatorIdentity(c);
    if (operator === 'dashboard:anonymous') {
      return c.json(
        {
          error: 'operator_required',
          hint: 'Set X-Dashboard-User header on destructive ops.',
        },
        400,
      );
    }
    const report = await purgeChatData(agentId, chatId, operator);
    return c.json(report);
  });

  router.get('/missions', async (c) => {
    const owner = c.req.query('owner') ?? 'main';
    const rows = await listMissionsForAgent(owner, 100);
    return c.json({ owner, count: rows.length, missions: rows });
  });

  // Create a mission. Body: { prompt, agentId?, title? }. When agentId is
  // omitted we reuse the same Haiku auto-assign the create_mission tool uses,
  // falling back to 'main' if no agents can be picked. Returns the created
  // mission (with assignmentReason + dueAt when present). The Missions UI and
  // the mission CLI both call this route.
  router.post('/missions', async (c) => {
    const body = await c.req
      .json<{ prompt?: string; agentId?: string; title?: string }>()
      .catch(() => null);
    const prompt = body?.prompt?.trim();
    if (!prompt) {
      return c.json({ error: 'missing_prompt' }, 400);
    }
    // Title defaults to the first line of the prompt, capped so the headline
    // stays short.
    const title =
      body?.title?.trim() ||
      prompt.split('\n')[0].trim().slice(0, 80) ||
      'Untitled mission';

    let owner: string;
    let assignmentReason: string;
    const explicit = body?.agentId?.trim();
    if (explicit) {
      const known = listKnownAgents();
      if (!known.includes(explicit)) {
        return c.json(
          { error: 'unknown_agent', agentId: explicit, valid: known },
          400,
        );
      }
      owner = explicit;
      assignmentReason = 'explicit assignment';
    } else {
      try {
        const assign = await autoAssign(title, prompt);
        owner = assign.owner;
        assignmentReason = assign.reason;
      } catch (err) {
        logger.warn(
          { errMessage: err instanceof Error ? err.message : String(err) },
          'mission auto-assign failed; defaulting to main',
        );
        owner = 'main';
        assignmentReason = 'auto-assign failed; defaulted to main';
      }
    }

    const mission = await createMission({
      ownerAgent: owner,
      createdByAgent: 'dashboard',
      createdByChat: dashboardIdentity(c),
      title,
      body: prompt,
      assignmentReason,
    });
    return c.json({ mission }, 201);
  });

  router.post('/missions/:owner/:id/status', async (c) => {
    const owner = c.req.param('owner');
    const id = c.req.param('id');
    const body = await c.req
      .json<{ status: MissionStatus }>()
      .catch(() => null);
    if (!body || !body.status) {
      return c.json({ error: 'missing_status' }, 400);
    }
    const ok = await updateMissionStatus(owner, id, body.status);
    return c.json({ ok, owner, id, status: body.status });
  });

  // Reassign a mission to a different owner agent. Owner is part of the
  // mission PK, so the repo moves the row across partitions. Body:
  // { ownerAgent }. The Missions detail modal's Reassign action calls this.
  router.post('/missions/:owner/:id/reassign', async (c) => {
    const owner = c.req.param('owner');
    const id = c.req.param('id');
    const body = await c.req
      .json<{ ownerAgent?: string }>()
      .catch(() => null);
    const newOwner = body?.ownerAgent?.trim();
    if (!newOwner) {
      return c.json({ error: 'missing_ownerAgent' }, 400);
    }
    const known = listKnownAgents();
    if (!known.includes(newOwner)) {
      return c.json(
        { error: 'unknown_agent', agentId: newOwner, valid: known },
        400,
      );
    }
    const mission = await reassignMission(owner, id, newOwner);
    if (!mission) {
      return c.json({ error: 'not_found', owner, id }, 404);
    }
    return c.json({ ok: true, mission });
  });

  router.get('/hive', async (c) => {
    const limit = Math.max(1, Math.min(100, Number(c.req.query('limit') ?? 25)));
    const notes = await recentHive(limit);
    return c.json({ count: notes.length, notes });
  });

  router.get('/notifications', async (c) => {
    const notifications: { id: string; type: string; title: string; detail: string; ts: string }[] = [];
    const now = Date.now();

    const ks = await Promise.all(
      KILL_SWITCH_NAMES.map(async (name) => {
        const state = await isKillSwitchActive(name);
        return { name, ...state };
      }),
    );
    for (const s of ks) {
      if (s.active && s.setAt) {
        const setTime = new Date(s.setAt).getTime();
        if (now - setTime < 86400000) {
          notifications.push({
            id: `ks-${s.name}`,
            type: 'kill_switch',
            title: `Kill switch active: ${s.name.replace(/_/g, ' ')}`,
            detail: s.reason ?? 'No reason given',
            ts: s.setAt,
          });
        }
      }
    }

    const cap = Number(process.env.CCE_DAILY_COST_CAP_USD ?? '50');
    const spend = await getDailyCostUsd();
    if (spend / cap > 0.8) {
      notifications.push({
        id: `cost-${new Date().toISOString().slice(0, 10)}`,
        type: 'cost_warning',
        title: `Spend at ${Math.round((spend / cap) * 100)}% of daily cap`,
        detail: `$${spend.toFixed(2)} of $${cap.toFixed(2)} cap`,
        ts: new Date().toISOString(),
      });
    }

    // Reuse the status assembler (CloudWatch DescribeAlarms, prefix-scoped,
    // fail-soft) instead of issuing our own SDK call. Any alarm in ALARM
    // is a health_change. This is the same read /api/posture/observability
    // and the status page rely on, so no duplicate describe call shape.
    try {
      const status = await assembleStatusData();
      const firing = status.alarms.filter((a: AlarmRow) => a.state === 'ALARM');
      for (const a of firing) {
        notifications.push({
          id: `alarm-${a.name}`,
          type: 'health_change',
          title: `Alarm firing: ${a.name}`,
          detail: a.reason ?? 'CloudWatch alarm is in ALARM state',
          ts: a.updatedAt ?? new Date().toISOString(),
        });
      }

      // Best-effort auth-anomaly signal. We do not have a cheap dedicated
      // counter at request time, so we derive it from the dashboard auth
      // failure alarm when it is firing (the AuthFailedAlarm wired to the
      // ops topic). This keeps the read to the single alarm describe above.
      const authAlarm = firing.find((a: AlarmRow) => /auth/i.test(a.name));
      if (authAlarm) {
        notifications.push({
          id: 'auth-anomaly',
          type: 'auth_anomaly',
          title: 'Elevated dashboard auth failures',
          detail:
            authAlarm.reason ??
            'Dashboard authentication failures crossed the alert threshold',
          ts: authAlarm.updatedAt ?? new Date().toISOString(),
        });
      }
    } catch (err) {
      logger.warn(
        { errMessage: err instanceof Error ? err.message : String(err) },
        'notifications: alarm read failed',
      );
    }

    return c.json({ notifications });
  });

  router.get('/tokens', async (c) => {
    const tokens = await listTokens();
    return c.json({
      tokens: tokens.map((t) => ({
        hashPrefix: t.tokenHash.slice(0, 16),
        label: t.label,
        createdAt: t.createdAt,
        lastUsedAt: t.lastUsedAt,
        createdBy: t.createdBy,
        active: t.active,
        role: t.role,
        expiresAt: t.expiresAt ?? null,
      })),
    });
  });

  router.post('/tokens', async (c) => {
    const body = await c.req
      .json<{ label?: string; role?: TokenRole; expiresInDays?: number }>()
      .catch(() => null);
    if (!body?.label) return c.json({ error: 'label_required' }, 400);
    if (body.role !== undefined && !isTokenRole(body.role)) {
      return c.json({ error: 'invalid_role', valid: ['viewer', 'operator', 'admin'] }, 400);
    }
    const role: TokenRole = body.role ?? 'operator';
    const expiresInDays =
      typeof body.expiresInDays === 'number' && body.expiresInDays > 0
        ? Math.min(3650, Math.floor(body.expiresInDays))
        : undefined;
    const identity = dashboardIdentity(c);
    const { raw, record } = await createToken(body.label, identity, role, expiresInDays);
    // A4: audit token creation. Record the label/role/hashPrefix only —
    // never the raw token value.
    const principal = getPrincipal(c);
    void writeAudit({
      action: 'token_created',
      surface: 'dashboard',
      result: 'ok',
      userId: principal?.hashPrefix16 ?? 'dashboard',
      operatorLabel: principal?.label ?? 'dashboard',
      detail: {
        label: record.label,
        role: record.role,
        hashPrefix: record.tokenHash.slice(0, 16),
        ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      },
    });
    return c.json({
      token: raw,
      hashPrefix: record.tokenHash.slice(0, 16),
      label: record.label,
      role: record.role,
      expiresAt: record.expiresAt ?? null,
    }, 201);
  });

  router.delete('/tokens/:hashPrefix', async (c) => {
    const prefix = c.req.param('hashPrefix');
    const tokens = await listTokens();
    const match = tokens.find((t) => t.tokenHash.startsWith(prefix));
    if (!match) return c.json({ error: 'token_not_found' }, 404);
    const ok = await revokeToken(match.tokenHash);
    // A4: audit token revocation. Label/role/hashPrefix only, no token value.
    const principal = getPrincipal(c);
    void writeAudit({
      action: 'token_revoked',
      surface: 'dashboard',
      result: ok ? 'ok' : 'error',
      userId: principal?.hashPrefix16 ?? 'dashboard',
      operatorLabel: principal?.label ?? 'dashboard',
      detail: {
        label: match.label,
        role: match.role,
        hashPrefix: match.tokenHash.slice(0, 16),
      },
    });
    return c.json({ ok, hashPrefix: prefix });
  });

  router.get('/audit/export', async (c) => {
    const days = Math.max(1, Math.min(30, Number(c.req.query('days') ?? 7)));
    const rows = await collectAllPages(TABLE_AUDIT_LOG, days, (day) => ({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `DAY#${day}` },
    }), 10_000);
    const today = new Date().toISOString().slice(0, 10);
    const truncated = rows.length >= 10_000;
    const headers = ['timestamp', 'action', 'agentId', 'chatId', 'userId', 'operatorLabel', 'surface', 'modelId', 'costUsd', 'latencyMs', 'result', 'detail'];
    const csvRows = rows.map((r) => [
      String(r.ts ?? ''), String(r.action ?? ''), String(r.agentId ?? ''),
      String(r.chatId ?? ''), String(r.userId ?? ''), String(r.operatorLabel ?? ''),
      String(r.surface ?? ''), String(r.modelId ?? ''),
      String(r.costUsd ?? ''), String(r.latencyMs ?? ''),
      String(r.result ?? ''), r.detail ? JSON.stringify(r.detail) : '',
    ]);
    const csv = buildCsv(headers, csvRows);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="audit-log-${today}.csv"`);
    c.header('X-Export-Row-Count', String(csvRows.length));
    c.header('X-Export-Truncated', String(truncated));
    if (truncated) c.header('X-Export-Cap', '10000');
    return c.body(csv);
  });

  router.get('/usage/export', async (c) => {
    const days = Math.max(1, Math.min(30, Number(c.req.query('days') ?? 7)));
    const agentId = c.req.query('agentId') ?? 'main';
    const rows = await collectAllPages(TABLE_TOKEN_USAGE, days, (day) => ({
      KeyConditionExpression: 'PK = :pk',
      ExpressionAttributeValues: { ':pk': `AGENT#${agentId}#DAY#${day}` },
    }), 10_000);
    const today = new Date().toISOString().slice(0, 10);
    const truncated = rows.length >= 10_000;
    const headers = ['timestamp', 'agentId', 'chatId', 'surface', 'modelId', 'inputTokens', 'outputTokens', 'costUsd', 'latencyMs', 'userId'];
    const csvRows = rows.map((r) => [
      String(r.ts ?? ''), String(r.agentId ?? ''), String(r.chatId ?? ''),
      String(r.surface ?? ''), String(r.modelId ?? ''),
      String(r.inputTokens ?? ''), String(r.outputTokens ?? ''),
      String(r.costUsd ?? ''), String(r.latencyMs ?? ''), String(r.userId ?? ''),
    ]);
    const csv = buildCsv(headers, csvRows);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="usage-${agentId}-${today}.csv"`);
    c.header('X-Export-Row-Count', String(csvRows.length));
    c.header('X-Export-Truncated', String(truncated));
    if (truncated) c.header('X-Export-Cap', '10000');
    return c.body(csv);
  });

  router.get('/sessions/export', async (c) => {
    const allItems: DDBRow[] = [];
    let exclusiveStartKey: Record<string, unknown> | undefined;
    do {
      const out = await ddb().send(
        new ScanCommand({
          TableName: TABLE_SESSIONS,
          ProjectionExpression: 'PK, SK, updatedAt, modelOverride, messageCount, firstMessage, createdAt, surface, userId',
          ExclusiveStartKey: exclusiveStartKey,
        }),
      );
      for (const item of out.Items ?? []) allItems.push(item);
      exclusiveStartKey = out.LastEvaluatedKey;
      if (allItems.length >= 10_000) break;
    } while (exclusiveStartKey);
    const truncated = allItems.length >= 10_000;
    const today = new Date().toISOString().slice(0, 10);
    const headers = ['agentId', 'chatId', 'updatedAt', 'createdAt', 'surface', 'userId', 'messageCount', 'firstMessage', 'modelOverride'];
    const csvRows = allItems.map((i) => [
      String(i.PK ?? '').replace(/^AGENT#/, ''),
      String(i.SK ?? '').replace(/^CHAT#/, ''),
      String(i.updatedAt ?? ''), String(i.createdAt ?? ''),
      String(i.surface ?? ''), String(i.userId ?? ''),
      String(i.messageCount ?? ''), String(i.firstMessage ?? ''),
      String(i.modelOverride ?? ''),
    ]);
    const csv = buildCsv(headers, csvRows);
    c.header('Content-Type', 'text/csv; charset=utf-8');
    c.header('Content-Disposition', `attachment; filename="sessions-${today}.csv"`);
    c.header('X-Export-Row-Count', String(csvRows.length));
    c.header('X-Export-Truncated', String(truncated));
    if (truncated) c.header('X-Export-Cap', '10000');
    return c.body(csv);
  });

  router.post('/kill-switches', async (c) => {
    const body = await c.req.json<{
      name: KillSwitchName;
      active: boolean;
      reason?: string;
    }>();
    if (!KILL_SWITCH_NAMES.includes(body.name)) {
      return c.json(
        { error: 'unknown_switch', valid: [...KILL_SWITCH_NAMES] },
        400,
      );
    }
    // C1: attribution comes from the authenticated principal, never the
    // client. Capture the prior value so the audit records old -> new.
    const principal = getPrincipal(c);
    const operatorLabel = principal?.label ?? 'dashboard';
    const newValue = Boolean(body.active);
    const before = await isKillSwitchActive(body.name);
    await setKillSwitch(
      body.name,
      newValue,
      body.reason ?? 'set via dashboard API',
      operatorLabel,
    );
    logger.warn(
      { switch: body.name, active: newValue, reason: body.reason, operatorLabel },
      'kill switch set',
    );
    // C2: durable audit of which switch flipped, by whom, old -> new.
    void writeAudit({
      action: 'kill_switch_set',
      surface: 'dashboard',
      result: 'ok',
      userId: principal?.hashPrefix16 ?? 'dashboard',
      operatorLabel,
      detail: {
        switch: body.name,
        oldValue: before.active,
        newValue,
        ...(body.reason ? { reason: body.reason } : {}),
      },
    });
    return c.json({ ok: true, name: body.name, active: newValue });
  });

  return router;
}

/**
 * Upsert the `knowledgeScope:` line in an agent's agent.yaml in S3. The
 * vector-search tool resolves an agent's scope by reading this file (via
 * agent-loader's fetchKnowledgeScope), so persisting only to the DDB row would
 * leave vector search unchanged. Reads the current yaml (flat `key: value`
 * lines), replaces the knowledgeScope line if present or appends it, and writes
 * it back. No-op when CONFIG_BUCKET is unset (local/dev).
 */
async function persistKnowledgeScopeToS3(
  agentId: string,
  scope: string,
): Promise<void> {
  const configBucket = process.env.CONFIG_BUCKET;
  if (!configBucket) return;
  const { S3Client, GetObjectCommand, PutObjectCommand, NoSuchKey } = await import(
    '@aws-sdk/client-s3'
  );
  const s3 = new S3Client({ region: process.env.AWS_REGION ?? 'us-east-1' });
  const key = `agents/${agentId}/agent.yaml`;

  let existing = '';
  try {
    const obj = await s3.send(
      new GetObjectCommand({ Bucket: configBucket, Key: key }),
    );
    existing = (await obj.Body?.transformToString()) ?? '';
  } catch (err) {
    const name = (err as { name?: string }).name ?? '';
    if (!(err instanceof NoSuchKey) && name !== 'NoSuchKey' && name !== 'NotFound') {
      throw err;
    }
    // Missing yaml is expected for CLAUDE.md-only agents; start from blank.
  }

  const line = `knowledgeScope: ${scope}`;
  const lines = existing ? existing.split('\n') : [];
  let replaced = false;
  const next = lines.map((l) => {
    const sep = l.indexOf(':');
    if (sep > 0 && l.slice(0, sep).trim() === 'knowledgeScope') {
      replaced = true;
      return line;
    }
    return l;
  });
  if (!replaced) {
    // Drop a trailing blank line if present, then append.
    while (next.length > 0 && next[next.length - 1].trim() === '') next.pop();
    next.push(line);
  }

  await s3.send(
    new PutObjectCommand({
      Bucket: configBucket,
      Key: key,
      Body: next.join('\n') + '\n',
      ContentType: 'text/yaml; charset=utf-8',
    }),
  );
}

export interface DDBRow {
  [k: string]: unknown;
}

async function collectAllPages(
  table: string,
  days: number,
  buildExpr: (day: string) => {
    KeyConditionExpression: string;
    ExpressionAttributeValues: Record<string, unknown>;
  },
  cap: number,
): Promise<DDBRow[]> {
  const today = new Date();
  const out: DDBRow[] = [];
  for (let i = 0; i < days; i++) {
    if (out.length >= cap) break;
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const day = d.toISOString().slice(0, 10);
    const expr = buildExpr(day);
    try {
      let exclusiveStartKey: Record<string, unknown> | undefined;
      do {
        const resp = await ddb().send(
          new QueryCommand({
            TableName: table,
            KeyConditionExpression: expr.KeyConditionExpression,
            ExpressionAttributeValues: expr.ExpressionAttributeValues,
            ScanIndexForward: false,
            ExclusiveStartKey: exclusiveStartKey,
          }),
        );
        for (const r of resp.Items ?? []) {
          out.push(r);
          if (out.length >= cap) break;
        }
        exclusiveStartKey = resp.LastEvaluatedKey;
      } while (exclusiveStartKey && out.length < cap);
    } catch (err) {
      logger.warn(
        { table, day, errMessage: err instanceof Error ? err.message : String(err) },
        'export query failed for day',
      );
    }
  }
  return out;
}

export interface AgentHealth {
  lastMessageAt: string | null;
  messagesLast24h: number;
  errorsLast24h: number;
  avgLatencyMs: number;
  errorRate: number;
  status: 'healthy' | 'idle' | 'degraded' | 'error';
}

/**
 * Per-agent last-activity / error signal over the rolling 24h window.
 * Reads token-usage (volume + latency) and the audit-log GSI (errors).
 * Both reads fail soft so one bad partition does not break the rollup.
 */
export async function computeAgentHealth(agentId: string): Promise<AgentHealth> {
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(now - 86400000).toISOString().slice(0, 10);

  let messagesLast24h = 0;
  let totalLatency = 0;
  let lastMessageAt: string | null = null;

  for (const day of [today, yesterday]) {
    let startKey: Record<string, unknown> | undefined;
    try {
      do {
        const out = await ddb().send(
          new QueryCommand({
            TableName: TABLE_TOKEN_USAGE,
            KeyConditionExpression: 'PK = :pk',
            ExpressionAttributeValues: { ':pk': `AGENT#${agentId}#DAY#${day}` },
            ProjectionExpression: 'ts, latencyMs',
            ExclusiveStartKey: startKey,
          }),
        );
        for (const item of out.Items ?? []) {
          const ts = String(item.ts ?? '');
          const rowTime = new Date(ts).getTime();
          if (now - rowTime > 86400000) continue;
          messagesLast24h += 1;
          totalLatency += Number(item.latencyMs ?? 0);
          if (!lastMessageAt || ts > lastMessageAt) lastMessageAt = ts;
        }
        startKey = out.LastEvaluatedKey;
      } while (startKey);
    } catch (err) {
      logger.warn(
        { agentId, day, errMessage: err instanceof Error ? err.message : String(err) },
        'agent-health usage read failed',
      );
    }
  }

  let errorsLast24h = 0;
  try {
    const errOut = await ddb().send(
      new QueryCommand({
        TableName: TABLE_AUDIT_LOG,
        IndexName: 'GSI1',
        KeyConditionExpression: 'GSI1PK = :pk',
        ExpressionAttributeValues: { ':pk': `AGENT#${agentId}` },
        // No server-side FilterExpression: the row-level filter below counts
        // agent_turn_error OR result==='error', which a single action= filter
        // could not express. (A prior version referenced an undefined :act and
        // the whole query was rejected, silently leaving errorsLast24h at 0.)
        ScanIndexForward: false,
        Limit: 200,
      }),
    );
    for (const item of errOut.Items ?? []) {
      if (String(item.action) !== 'agent_turn_error' && String(item.result) !== 'error') continue;
      const ts = String(item.ts ?? '');
      if (now - new Date(ts).getTime() <= 86400000) errorsLast24h += 1;
    }
  } catch { /* GSI may not exist */ }

  const errorRate = messagesLast24h > 0 ? errorsLast24h / messagesLast24h : 0;
  const avgLatencyMs = messagesLast24h > 0 ? Math.round(totalLatency / messagesLast24h) : 0;

  let status: AgentHealth['status'];
  if (messagesLast24h === 0 && errorsLast24h === 0) status = 'idle';
  else if (errorRate > 0.2) status = 'error';
  else if (errorRate >= 0.05) status = 'degraded';
  else status = 'healthy';

  return {
    lastMessageAt,
    messagesLast24h,
    errorsLast24h,
    avgLatencyMs,
    errorRate: Math.round(errorRate * 100) / 100,
    status,
  };
}

export async function collectAcrossDays(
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

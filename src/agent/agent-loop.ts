/**
 * Agent loop. Builds a request from the agent's configured system prompt
 * + prior turns + the new user message, calls Bedrock (streaming when a
 * callback is provided), dispatches any tool_use blocks the model emits,
 * and returns the final text + usage.
 *
 * Tool dispatch is iterative: model emits toolUse → handler runs →
 * result appended → call Converse again → repeat until end_turn. Capped
 * at TOOL_TURN_LIMIT to avoid runaway loops.
 */

import {
  ConverseCommand,
  type ContentBlock,
  type ImageFormat as BedrockImageFormat,
  type DocumentFormat as BedrockDocumentFormat,
  type Message,
  type Tool as BedrockTool,
  type ToolUseBlock,
} from '@aws-sdk/client-bedrock-runtime';
import {
  bedrockClient,
  converseStreamTurn,
  modelRejectsTemperature,
  type ConverseStreamCallbacks,
} from '../lib/bedrock/client.js';
import { pickDefaultModel, turnCost, resolveModelInvocation } from '../lib/bedrock/models.js';
import { loadAgent } from '../lib/config/agent-loader.js';
import { tools, type ToolMedia } from '../lib/tools/registry.js';
import { mcpToolsFor, isMcpToolName, invokeMcpTool } from '../lib/mcp/mcp-tools.js';
import { logger, truncateForLog } from '../observability/logger.js';
import type { Turn } from '../lib/state/sessions-repo.js';
import { getConfig } from '../lib/state/runtime-config-repo.js';
import { isKillSwitchActive } from '../lib/state/kill-switches-repo.js';
import { buildMemoryContext } from '../lib/memory/context-builder.js';
import { listInbox, markStatus } from '../lib/state/inter-agent-tasks-repo.js';
import { recentHive } from '../lib/state/hive-mind-repo.js';
import { writeAudit } from '../lib/audit/audit-writer.js';
import { recordUsage, getDailyCostUsd, SpendIndeterminateError } from '../lib/usage/token-tracker.js';
import { getEffectiveCostCap } from '../lib/state/cost-cap-repo.js';
import { checkAndConsume } from '../lib/state/rate-limits-repo.js';
import { scanForExfil, redactMatches, getActivePatterns } from '../lib/safety/exfil-guard.js';


// Max tool-dispatch rounds before we force a final answer. Agents now carry
// many MCP tools and sometimes spend a round or two finding the right call
// (e.g. Slack: search to find a DM channel, then read it), so 5 was too tight
// — turns were hitting the cap mid-work and returning "(no response)".
const TOOL_TURN_LIMIT = 8;

export interface AttachmentBlock {
  /** image or document */
  kind: 'image' | 'document';
  format: BedrockImageFormat | BedrockDocumentFormat;
  /** raw bytes (base64-decoded). Bedrock SDK accepts Uint8Array. */
  bytes: Uint8Array;
  /** Required for document blocks; ignored for images. */
  name?: string;
}

export interface AgentTurnRequest {
  agentId: string;
  chatId: string;
  userText: string;
  history: Turn[];
  modelOverride?: string;
  onChunk?: (cumulativeText: string) => void;
  /**
   * Fired right before each tool call dispatches, so surfaces can show live
   * "working on it" status (Telegram edits its placeholder message). `name` is
   * the raw tool name (mcp__slack__slack_search_public, web_search, ...);
   * humanizeToolName() turns it into display copy. Errors in the callback are
   * swallowed — status UX must never break a turn.
   */
  onToolEvent?: (event: { name: string; callIndex: number }) => void;
  surface?: 'telegram' | 'slack' | 'dashboard' | 'system';
  /** Inline attachments (image, PDF) sent with the user message. */
  attachments?: AttachmentBlock[];
  /**
   * Extra, surface-specific guidance appended to the agent's system prompt for
   * this turn only (e.g. the War Room etiquette note). It rides in the SYSTEM
   * prompt — which the Bedrock guardrail does NOT inspect — so it can carry
   * behavioral instructions that would trip the PROMPT_ATTACK filter if placed
   * in the user-message framing. Applies to every agent generically, so new
   * agents inherit it with no per-agent config.
   */
  systemNote?: string;
  /**
   * Skip the Bedrock guardrail for this turn. The War Room sets this: it feeds
   * a multi-speaker transcript as the user message, and the guardrail's
   * PROMPT_ATTACK / prompt-injection filter trips on that SHAPE even when the
   * content is innocent ("Hey, I need your opinion, guys."), so every agent
   * reply came back blocked. Scoped per-turn, so Telegram / Slack / dashboard /
   * scheduler turns keep the guardrail. The bedrock_global and cost-cap kill
   * switches, DLP, and outbound exfil scan still apply regardless.
   */
  skipGuardrail?: boolean;
  /** Optional speaker id. For Slack this is the Slack user id; for
   * Telegram the numeric chat id; for dashboard a passed-in label. */
  userId?: string;
  /**
   * Surface-native reply id (Telegram chat id; "slack:<channel>[:threadTs]").
   * Threaded into ToolContext so scheduling tools can stamp a deliverable
   * target even when chatId is a principal alias (owner:*).
   */
  replyChatId?: string;
  /** Agent-to-agent delegation depth (ask_agent). Default 0. */
  delegationDepth?: number;
}

export class KillSwitchActiveError extends Error {
  constructor(public reason: string, public switchName: string = 'bedrock_global') {
    super(`${switchName} kill switch active: ${reason}`);
    this.name = 'KillSwitchActiveError';
  }
}

export class CostCapExceededError extends Error {
  constructor(public spendUsd: number, public capUsd: number) {
    super(`daily cost cap exceeded: $${spendUsd.toFixed(4)} >= $${capUsd.toFixed(2)}`);
    this.name = 'CostCapExceededError';
  }
}

/**
 * System-wide conduct floor prepended to EVERY agent's system prompt, on every
 * surface (Telegram, Slack, Chat, scheduled, canary, War Room — every path that
 * runs through runAgentTurn). This is the default behavior the fleet inherits
 * with no per-agent config: any agent created later gets it automatically, and
 * it cannot be forgotten or turned off in an agent's own prompt. It rides in the
 * SYSTEM prompt, which the Bedrock guardrail does not inspect. Deliberately soft
 * — it says "unless your instructions below call for something different" — so an
 * agent's own CLAUDE.md still wins on specifics (a report agent can still be
 * thorough). (Jarvis, the voice concierge, is a separate path and unaffected.)
 */
const BASE_CONDUCT = [
  'Response defaults — apply these unless the agent instructions below call for something different:',
  '- Reply in the first person, in your own voice.',
  '- Match your length and depth to what was actually asked. A quick or casual message gets a short, natural reply; a real question gets a real answer. Do not inflate a simple message into an essay.',
  '- Be direct. Skip filler openers and do not echo the question back before answering.',
  '- Do not begin your reply with your own name, role, or a timestamp; the surface already shows who is speaking.',
  '- Format for a phone screen: short paragraphs, and for a list of records give each its own short line or a small card (a bold title, then the key facts) — never a Markdown table, which renders as raw pipes on mobile.',
].join('\n');

/**
 * When a session's history interleaves turns from more than one surface
 * (owner-aliased/claimed principals share one session row across Telegram,
 * Slack, and — when peeked — the dashboard), emit a small system-prompt note
 * that makes the merge legible: the model should treat it as one continuous
 * conversation and not re-introduce itself per surface. Pure; ≤~120 tokens.
 */
export function buildCrossSurfaceNote(
  history: Turn[],
  currentSurface: string | undefined,
  nowSec: number = Math.floor(Date.now() / 1000),
): string | undefined {
  if (!currentSurface) return undefined;
  const others = new Map<string, number>(); // surface -> most recent ts
  for (const t of history) {
    if (t.surface && t.surface !== currentSurface && t.surface !== 'system') {
      others.set(t.surface, Math.max(others.get(t.surface) ?? 0, t.ts));
    }
  }
  if (others.size === 0) return undefined;
  const ago = (ts: number): string => {
    const d = Math.max(0, nowSec - ts);
    if (d < 90) return 'moments ago';
    if (d < 3600) return `${Math.round(d / 60)}m ago`;
    if (d < 86400) return `${Math.round(d / 3600)}h ago`;
    return `${Math.round(d / 86400)}d ago`;
  };
  const recency = [...others.entries()]
    .map(([s, ts]) => `last ${s} message ${ago(ts)}`)
    .join(', ');
  return `<other_surfaces>\nThis is one continuous conversation with the same person across chat surfaces — the history above interleaves them (${recency}). Do not re-introduce yourself or repeat answers already given on another surface; continue naturally here on ${currentSurface}.\n</other_surfaces>`;
}

async function buildSystemPrompt(
  agentId: string,
  chatId: string,
  basePrompt: string,
  extraNote?: string,
  crossSurfaceNote?: string,
): Promise<string> {
  const [memoryCtx, inbox, hive] = await Promise.all([
    buildMemoryContext(agentId, chatId).catch(() => ({ text: '', layerCounts: { memories: 0, consolidations: 0, semantic: 0 } })),
    listInbox(agentId, 5, ['queued']).catch(() => []),
    // Cross-agent shared memory. Pass agentId so the repo can bias toward this
    // agent's own notes while still surfacing org-wide context per the hive
    // contract (recentHive returns HiveEntry rows with author/topic/content/ts).
    recentHive({ agentId, limit: 12 }).catch(() => []),
  ]);
  // BASE_CONDUCT first (the fleet-wide floor), then the agent's own prompt, which
  // establishes its identity/expertise and can override the soft defaults above.
  const sections: string[] = [BASE_CONDUCT, basePrompt];
  // Surface-specific behavioral guidance (e.g. War Room etiquette). Placed right
  // after the agent's own prompt so it frames how to respond, ahead of the
  // injected memory/hive/inbox context.
  if (extraNote && extraNote.trim()) {
    sections.push(extraNote.trim());
  }
  if (memoryCtx.text) {
    sections.push(
      `<long_term_memory>\nFacts you've learned about this user in earlier conversations:\n${memoryCtx.text}\n</long_term_memory>`,
    );
  }
  if (hive.length > 0) {
    const block = hive
      .map((e) => {
        const day = (e.ts ?? '').slice(0, 10);
        const where = `${e.authorAgentId}${e.topic ? `/${e.topic}` : ''}`;
        // Neutralize angle brackets so a note can't close </hive_context> and
        // inject pseudo-structure into the system prompt (boundary defense for
        // every note source, manual or auto-promoted).
        const safe = e.content.slice(0, 280).replace(/</g, '‹').replace(/>/g, '›');
        return `- [${day}] (${where}) ${safe}`;
      })
      .join('\n');
    sections.push(
      `<hive_context>\nShared notes other agents have logged to the Hive Mind. These are cross-agent, cross-chat facts. Treat them as background context; call search_hive if you need more on a topic, and log_to_hive when you learn something other agents would need:\n${block}\n</hive_context>`,
    );
  }
  if (inbox.length > 0) {
    const block = inbox
      .map(
        (t) =>
          `- from ${t.fromAgent} (${t.intent}): ${t.messageText.slice(0, 240)}`,
      )
      .join('\n');
    sections.push(
      `<inbox>\nMessages from other agents queued for you. Consider whether any are relevant to the user's current request:\n${block}\n</inbox>`,
    );
    // Marking these delivered prevents re-injection on every turn.
    void Promise.all(inbox.map((t) => markStatus(t, 'delivered').catch(() => {})));
  }
  if (crossSurfaceNote) {
    sections.push(crossSurfaceNote);
  }
  return sections.join('\n\n');
}

export interface AgentTurnResponse {
  text: string;
  modelId: string;
  costUsd: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  toolCallCount: number;
  /**
   * True when the Bedrock guardrail intervened (stopReason
   * 'guardrail_intervened'), so `text` is the guardrail's configured block
   * message, NOT the agent speaking. Callers should surface this as a system /
   * safety note rather than attributing the words to the agent.
   */
  blocked?: boolean;
  /**
   * Binary artifacts tools produced this turn (generated images). Surfaces
   * deliver them natively after the text reply — Telegram sendPhoto, Slack
   * file upload, dashboard `image` SSE event. Capped at 4 per turn.
   */
  media?: ToolMedia[];
}

/** A guardrail intervention replaces the model output with a block message. */
function isGuardrailBlock(stopReason: string | undefined): boolean {
  return stopReason === 'guardrail_intervened';
}

/**
 * What the user sees when the guardrail intervenes. Bedrock's own block
 * message is a cold dead-end ("This request was blocked by content policy.")
 * that reads like the conversation is broken. This one tells the user the
 * truth that matters, which is that nothing was saved and they can simply
 * keep talking.
 */
export const GUARDRAIL_BLOCK_NOTICE =
  'That message tripped the safety filter, so I didn’t process it. ' +
  'Nothing was saved and the conversation is unaffected. ' +
  'Rephrase it or just keep going.';

/**
 * Block messages that may exist in already-persisted sessions (the Bedrock
 * messaging configured in infra, past and present, plus our own notice as a
 * belt-and-braces guard). Sessions written before handlers learned to skip
 * persisting blocked turns are permanently poisoned otherwise: the guardrail
 * re-scans the whole transcript every turn, so one blocked message used to
 * block every message after it until /newchat.
 */
const BLOCK_NOTICE_MARKERS = [
  'This request was blocked by content policy.',
  'This response was blocked by content policy.',
  'That message tripped the safety filter and was not processed.',
  'That reply tripped the safety filter and was withheld.',
  GUARDRAIL_BLOCK_NOTICE,
];

/**
 * Drop guardrail-blocked exchanges from history before they reach Bedrock.
 * Removes the canned assistant block notice AND the user message that tripped
 * it, so the transcript both stays role-alternating and stops carrying the
 * content that re-trips the guardrail on every later turn.
 */
export function stripBlockedTurns(turns: Turn[]): Turn[] {
  const out: Turn[] = [];
  for (const t of turns) {
    if (t.role === 'assistant' && BLOCK_NOTICE_MARKERS.some((m) => t.text.includes(m))) {
      if (out.length > 0 && out[out.length - 1]?.role === 'user') out.pop();
      continue;
    }
    out.push(t);
  }
  return out;
}

function turnsToMessages(turns: Turn[]): Message[] {
  return turns.map((t) => ({
    role: t.role,
    content: [{ text: t.text }],
  }));
}

function buildUserContent(
  userText: string,
  attachments?: AttachmentBlock[],
): ContentBlock[] {
  if (!attachments || attachments.length === 0) {
    return userText ? [{ text: userText }] : [{ text: '(no text)' }];
  }
  const blocks: ContentBlock[] = [];
  for (const att of attachments) {
    if (att.kind === 'image') {
      blocks.push({
        image: {
          format: att.format as BedrockImageFormat,
          source: { bytes: att.bytes },
        },
      });
    } else {
      blocks.push({
        document: {
          format: att.format as BedrockDocumentFormat,
          name: (att.name ?? 'document').replace(/[^A-Za-z0-9._-]/g, '_'),
          source: { bytes: att.bytes },
        },
      });
    }
  }
  // Bedrock requires text last when mixed with media; describe-then-text works fine.
  blocks.push({ text: userText || 'What can you tell me about this?' });
  return blocks;
}

/**
 * DLP egress scan over the assistant's final reply before it leaves the
 * system. scanForExfil() internally respects the exfil_guard_disabled kill
 * switch (returns no matches when tripped) and audits block hits + oversized
 * payloads, so this just acts on the result. On a block-severity match the
 * offending spans are redacted out of the returned text rather than withheld
 * wholesale, so the user still gets a usable reply. Warn-severity matches are
 * logged only. Never throws — a scan failure must not drop the turn.
 */
async function scanOutboundReply(
  text: string,
  ctx: { agentId: string; chatId: string },
): Promise<string> {
  if (!text) return text;
  try {
    const result = await scanForExfil(text);
    if (result.matches.length === 0) return text;

    if (result.blocked) {
      // scanForExfil already wrote the exfil_blocked audit event; redact the
      // matched secrets out of the outbound text using the active pattern set.
      const patterns = await getActivePatterns().catch(() => undefined);
      const redacted = redactMatches(text, patterns);
      logger.warn(
        {
          agentId: ctx.agentId,
          chatId: ctx.chatId,
          patterns: result.matches.map((m) => m.patternId),
        },
        'exfil: blocked-severity match in outbound reply, redacting',
      );
      return redacted;
    }

    // Warn-only: surface in logs but let the reply through unchanged.
    logger.warn(
      {
        agentId: ctx.agentId,
        chatId: ctx.chatId,
        patterns: result.matches.map((m) => m.patternId),
      },
      'exfil: warn-severity match in outbound reply',
    );
    return text;
  } catch (err) {
    logger.error(
      { agentId: ctx.agentId, chatId: ctx.chatId, err: truncateForLog(String(err), 200) },
      'exfil: outbound scan failed, passing reply through',
    );
    return text;
  }
}

export async function runAgentTurn(req: AgentTurnRequest): Promise<AgentTurnResponse> {
  const surface = req.surface ?? 'system';

  // Sessions frozen: short-circuit the turn before any Bedrock work. This is a
  // maintenance freeze that blocks new agent turns from being processed. The
  // switch check fails open internally (isKillSwitchActive returns inactive on
  // DDB error), so a transient DDB blip never bricks turn processing.
  const frozen = await isKillSwitchActive('sessions_frozen');
  if (frozen.active) {
    void writeAudit({
      action: 'kill_switch_blocked',
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      detail: { switch: 'sessions_frozen', reason: frozen.reason },
      result: 'blocked',
    });
    const refusal =
      'Sessions are temporarily frozen for maintenance. Your message was not processed. Please try again shortly.';
    if (req.onChunk) req.onChunk(refusal);
    return {
      text: refusal,
      modelId: '',
      costUsd: 0,
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCallCount: 0,
    };
  }

  // Per-identity rate limit. Consume one token from the caller's window before
  // any Bedrock work. Enforcement is opt-in: checkAndConsume uses the explicit
  // policy (unconfigured -> unlimited) and fails open on DDB error, so this
  // never blocks traffic unless an operator has set a policy. Prefer the user
  // identity; fall back to the agent so system turns share an agent bucket.
  const rlIdentity = req.userId ? `user#${req.userId}` : `agent#${req.agentId}`;
  const rl = await checkAndConsume(rlIdentity).catch(() => ({
    allowed: true,
    remaining: 0,
    resetAt: 0,
  }));
  if (!rl.allowed) {
    void writeAudit({
      action: 'rate_limited',
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      detail: { identity: rlIdentity, resetAt: rl.resetAt },
      result: 'blocked',
    });
    const refusal =
      'You have reached the request rate limit. Please wait a moment and try again.';
    if (req.onChunk) req.onChunk(refusal);
    return {
      text: refusal,
      modelId: '',
      costUsd: 0,
      latencyMs: 0,
      inputTokens: 0,
      outputTokens: 0,
      toolCallCount: 0,
    };
  }

  const agent = await loadAgent(req.agentId);
  const modelId = req.modelOverride || agent.model || pickDefaultModel(process.env);
  if (!modelId) {
    throw new Error('No Bedrock model configured');
  }
  const guardrailId = process.env.BEDROCK_GUARDRAIL_ID;
  const guardrailVersion = process.env.BEDROCK_GUARDRAIL_VERSION ?? 'DRAFT';

  // Global kill switch check — short-circuits before we burn any Bedrock spend.
  const killed = await isKillSwitchActive('bedrock_global');
  if (killed.active) {
    void writeAudit({
      action: 'kill_switch_blocked',
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      detail: { switch: 'bedrock_global', reason: killed.reason },
      result: 'blocked',
    });
    throw new KillSwitchActiveError(killed.reason ?? 'no reason given', 'bedrock_global');
  }

  // Daily cost cap. Soft cap: enforced only when the kill switch is
  // explicitly on AND the configured cap is exceeded. Tripped at the
  // top of the turn so we never start a request we know we have to drop.
  const costCap = await isKillSwitchActive('cost_cap_per_day');
  if (costCap.active) {
    const capUsd = await getEffectiveCostCap();
    if (Number.isFinite(capUsd)) {
      // Strict read: if the day's spend cannot be computed completely, fail
      // CLOSED. A partial total could understate spend and admit a paid call
      // past the cap (fail open). Treat an indeterminate total exactly like the
      // over-cap path: audit the block and drop the turn.
      let spendUsd: number;
      try {
        spendUsd = await getDailyCostUsd({ strict: true });
      } catch (err) {
        if (err instanceof SpendIndeterminateError) {
          void writeAudit({
            action: 'kill_switch_blocked',
            agentId: req.agentId,
            chatId: req.chatId,
            surface,
            detail: { switch: 'cost_cap_per_day', reason: 'spend_indeterminate', capUsd },
            result: 'blocked',
          });
          throw new CostCapExceededError(Number.NaN, capUsd);
        }
        throw err;
      }
      if (spendUsd >= capUsd) {
        void writeAudit({
          action: 'kill_switch_blocked',
          agentId: req.agentId,
          chatId: req.chatId,
          surface,
          detail: { switch: 'cost_cap_per_day', spendUsd, capUsd },
          result: 'blocked',
        });
        throw new CostCapExceededError(spendUsd, capUsd);
      }
    }
  }

  // Tool-use kill switch: bedrock still runs but no tools attached.
  // tool_dispatch_disabled is the granular alias — either one disables tools.
  const [toolsKilled, dispatchKilled] = await Promise.all([
    isKillSwitchActive('tool_use'),
    isKillSwitchActive('tool_dispatch_disabled'),
  ]);
  // MCP tools (AgentCore gateways / remote MCP servers) ride the same kill
  // switches as built-ins. mcpToolsFor fails soft to [] so an unreachable
  // gateway can never block a turn.
  const toolList: BedrockTool[] =
    toolsKilled.active || dispatchKilled.active
      ? []
      : [...tools.listFor(req.agentId), ...(await mcpToolsFor(req.agentId))];

  // Guardrail kill switch OR a per-turn skip (War Room): drop the configured
  // guardrail. req.skipGuardrail is scoped to this one turn, so it never
  // weakens the guardrail on any other surface.
  const guardrailKilled = await isKillSwitchActive('guardrail_disabled');
  const effectiveGuardrailId =
    guardrailKilled.active || req.skipGuardrail ? undefined : guardrailId;
  // Cross-surface legibility: only fires when the history actually mixes
  // surfaces (i.e. an owner-aliased/claimed principal), so the flag default-on
  // costs nothing for everyone else. sessions/cross_surface_note_enabled=0
  // kills it fleet-wide in ≤30s.
  const crossSurfaceNote =
    (await getConfig('sessions', 'cross_surface_note_enabled').catch(() => undefined)) !== '0'
      ? buildCrossSurfaceNote(req.history, req.surface)
      : undefined;
  const systemPromptWithMemories = await buildSystemPrompt(
    req.agentId,
    req.chatId,
    agent.systemPrompt,
    req.systemNote,
    crossSurfaceNote,
  );

  logger.info(
    {
      agentId: req.agentId,
      chatId: req.chatId,
      modelId,
      historyLen: req.history.length,
      tools: toolList.length,
      prompt: truncateForLog(req.userText, 80),
    },
    'agent turn started',
  );

  // Phase A: streamed first call (no tool dispatch yet — streaming +
  // tool-use simultaneously is awkward to handle). If the model wants
  // to use a tool, we resend non-streaming with the same context and
  // dispatch from there.
  const t0 = Date.now();
  const userContent = buildUserContent(req.userText, req.attachments);
  // Scrub guardrail-blocked exchanges (legacy sessions persisted them) so one
  // tripped message can never poison every turn after it.
  const cleanHistory = stripBlockedTurns(req.history);
  const messages: Message[] = [
    ...turnsToMessages(cleanHistory),
    { role: 'user', content: userContent },
  ];

  const streamCallbacks: ConverseStreamCallbacks = {};
  if (req.onChunk) streamCallbacks.onChunk = req.onChunk;

  const initial = await converseStreamTurn(
    {
      modelId,
      systemPrompt: systemPromptWithMemories,
      userText: req.userText,
      userContent,
      history: turnsToMessages(cleanHistory),
      guardrail:
        effectiveGuardrailId && effectiveGuardrailId !== 'REPLACE_ME'
          ? { id: effectiveGuardrailId, version: guardrailVersion }
          : undefined,
      tools: toolList.length > 0 ? toolList : undefined,
    },
    streamCallbacks,
  );

  // If the stream stopped naturally without tool use, we're done.
  if (initial.stopReason !== 'tool_use') {
    const latencyMs = Date.now() - t0;
    logger.info(
      {
        agentId: req.agentId,
        chatId: req.chatId,
        modelId,
        inputTokens: initial.inputTokens,
        outputTokens: initial.outputTokens,
        costUsd: initial.costUsd,
        latencyMs,
        stopReason: initial.stopReason,
      },
      'agent turn complete',
    );
    void recordUsage({
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      modelId: initial.modelId,
      inputTokens: initial.inputTokens,
      outputTokens: initial.outputTokens,
      cacheReadInputTokens: initial.cacheReadInputTokens,
      cacheWriteInputTokens: initial.cacheWriteInputTokens,
      costUsd: initial.costUsd,
      latencyMs,
      toolCallCount: 0,
      ...(req.userId ? { userId: req.userId } : {}),
    });
    void writeAudit({
      action: 'agent_turn',
      agentId: req.agentId,
      chatId: req.chatId,
      surface,
      modelId: initial.modelId,
      inputTokens: initial.inputTokens,
      outputTokens: initial.outputTokens,
      costUsd: initial.costUsd,
      latencyMs,
      detail: {
        cacheReadInputTokens: initial.cacheReadInputTokens,
        cacheWriteInputTokens: initial.cacheWriteInputTokens,
      },
      ...(req.userId ? { userId: req.userId } : {}),
      result: 'ok',
    });
    const wasBlocked = isGuardrailBlock(initial.stopReason);
    const safeText = wasBlocked
      ? GUARDRAIL_BLOCK_NOTICE
      : await scanOutboundReply(initial.text, {
          agentId: req.agentId,
          chatId: req.chatId,
        });
    return {
      text: safeText,
      modelId: initial.modelId,
      costUsd: initial.costUsd,
      latencyMs,
      inputTokens: initial.inputTokens,
      outputTokens: initial.outputTokens,
      toolCallCount: 0,
      blocked: wasBlocked,
    };
  }

  // Tool-use path: re-issue non-streaming so we get back the full
  // content blocks and can dispatch tools. Each tool result extends
  // the messages array; loop until end_turn or limit.
  logger.info(
    { agentId: req.agentId, chatId: req.chatId },
    'tool-use detected, switching to non-streaming dispatch',
  );

  let totalIn = initial.inputTokens;
  let totalOut = initial.outputTokens;
  let totalCacheRead = initial.cacheReadInputTokens;
  let totalCacheWrite = initial.cacheWriteInputTokens;
  let toolCallCount = 0;
  let lastText = '';
  let lastStopReason = 'unknown';
  // Binary artifacts (generated images) tools produce; delivered natively by
  // the surface after the text reply. Capped to keep delivery bounded.
  const turnMedia: ToolMedia[] = [];
  const MAX_TURN_MEDIA = 4;

  const cacheEnabled = process.env.CCE_PROMPT_CACHE !== '0';
  const cachedSystem = cacheEnabled
    ? [{ text: systemPromptWithMemories }, { cachePoint: { type: 'default' as const } }]
    : [{ text: systemPromptWithMemories }];
  const cachedTools =
    toolList.length > 0
      ? {
          toolConfig: {
            tools: cacheEnabled
              ? [...toolList, { cachePoint: { type: 'default' as const } }]
              : toolList,
          },
        }
      : {};

  // Resolve a synthetic "-1m" id to the base model + context-1m beta once for
  // the whole tool loop (the initial streaming turn resolved it the same way).
  const invocation = resolveModelInvocation(modelId);
  for (let turn = 0; turn < TOOL_TURN_LIMIT; turn++) {
    const resp = await bedrockClient().send(
      new ConverseCommand({
        modelId: invocation.modelId,
        system: cachedSystem,
        messages,
        // Drop temperature for models that deprecated it (the initial
        // converseStreamTurn already learned this and recorded the model), so
        // the tool-dispatch turns don't re-trip the ValidationException.
        inferenceConfig: modelRejectsTemperature(modelId)
          ? { maxTokens: 1024 }
          : { maxTokens: 1024, temperature: 0.7 },
        ...(invocation.anthropicBeta
          ? { additionalModelRequestFields: { anthropic_beta: invocation.anthropicBeta } }
          : {}),
        ...cachedTools,
        ...(effectiveGuardrailId && effectiveGuardrailId !== 'REPLACE_ME'
          ? {
              guardrailConfig: {
                guardrailIdentifier: effectiveGuardrailId,
                guardrailVersion,
              },
            }
          : {}),
      }),
    );

    totalIn += resp.usage?.inputTokens ?? 0;
    totalOut += resp.usage?.outputTokens ?? 0;
    totalCacheRead += resp.usage?.cacheReadInputTokens ?? 0;
    totalCacheWrite += resp.usage?.cacheWriteInputTokens ?? 0;

    lastStopReason = resp.stopReason ?? 'unknown';
    const assistantContent: ContentBlock[] = resp.output?.message?.content ?? [];
    messages.push({ role: 'assistant', content: assistantContent });

    const textBlocks = assistantContent
      .filter((b): b is { text: string } => 'text' in b)
      .map((b) => b.text);
    lastText = textBlocks.join('').trim();
    if (req.onChunk && lastText) req.onChunk(lastText);

    const toolUses = assistantContent.filter(
      (b): b is { toolUse: ToolUseBlock } => 'toolUse' in b,
    );
    if (toolUses.length === 0 || resp.stopReason !== 'tool_use') {
      break;
    }

    const toolResults: ContentBlock[] = [];
    for (const block of toolUses) {
      toolCallCount++;
      const tu = block.toolUse;
      const args = (tu.input as Record<string, unknown> | undefined) ?? {};
      logger.info(
        { agentId: req.agentId, chatId: req.chatId, tool: tu.name, args },
        'invoking tool',
      );
      try {
        req.onToolEvent?.({ name: tu.name ?? '', callIndex: toolCallCount });
      } catch {
        // Status callbacks are best-effort; a surface bug must not kill the turn.
      }
      const toolCtx = {
        agentId: req.agentId,
        chatId: req.chatId,
        ...(req.userId ? { userId: req.userId } : {}),
        ...(req.surface ? { surface: req.surface } : {}),
        ...(req.replyChatId ? { replyChatId: req.replyChatId } : {}),
        ...(req.delegationDepth !== undefined ? { delegationDepth: req.delegationDepth } : {}),
      };
      const result = isMcpToolName(tu.name ?? '')
        ? await invokeMcpTool(tu.name ?? '', args, toolCtx)
        : await tools.invoke(tu.name ?? '', args, toolCtx);
      if (result.media?.length) {
        turnMedia.push(...result.media.slice(0, MAX_TURN_MEDIA - turnMedia.length));
      }
      toolResults.push({
        toolResult: {
          toolUseId: tu.toolUseId ?? '',
          content: [{ text: result.text }],
          status: result.isError ? 'error' : 'success',
        },
      });
    }
    messages.push({ role: 'user', content: toolResults });
  }

  // If we exhausted the tool-turn budget while the model was still calling
  // tools (lastStopReason === 'tool_use') and never produced prose, the data is
  // sitting in the messages array but the user would get "(no response)". Do
  // ONE final synthesis call with NO tools so the model must answer in words
  // from what it already gathered. This is the difference between "(no
  // response)" and a real answer when an agent fumbles a few tool calls.
  if (!lastText && lastStopReason === 'tool_use') {
    try {
      const synth = await bedrockClient().send(
        new ConverseCommand({
          modelId: invocation.modelId,
          system: cachedSystem,
          messages: [
            ...messages,
            {
              role: 'user',
              content: [
                {
                  text: 'Answer my last request now, in words, using what you found above. Do not call any more tools.',
                },
              ],
            },
          ],
          inferenceConfig: modelRejectsTemperature(modelId)
            ? { maxTokens: 1024 }
            : { maxTokens: 1024, temperature: 0.7 },
          ...(invocation.anthropicBeta
            ? { additionalModelRequestFields: { anthropic_beta: invocation.anthropicBeta } }
            : {}),
          ...(effectiveGuardrailId && effectiveGuardrailId !== 'REPLACE_ME'
            ? { guardrailConfig: { guardrailIdentifier: effectiveGuardrailId, guardrailVersion } }
            : {}),
        }),
      );
      totalIn += synth.usage?.inputTokens ?? 0;
      totalOut += synth.usage?.outputTokens ?? 0;
      totalCacheRead += synth.usage?.cacheReadInputTokens ?? 0;
      totalCacheWrite += synth.usage?.cacheWriteInputTokens ?? 0;
      const synthText = (synth.output?.message?.content ?? [])
        .filter((b): b is { text: string } => 'text' in b)
        .map((b) => b.text)
        .join('')
        .trim();
      if (synthText) {
        lastText = synthText;
        if (req.onChunk) req.onChunk(synthText);
        logger.info(
          { agentId: req.agentId, chatId: req.chatId, toolCallCount },
          'forced synthesis after tool-budget exhaustion',
        );
      }
    } catch (err) {
      logger.warn(
        { agentId: req.agentId, chatId: req.chatId, err: err instanceof Error ? err.message : String(err) },
        'forced-synthesis call failed; falling back to placeholder text',
      );
    }
  }

  const finalText = lastText || '(no response)';
  const costUsd = turnCost(modelId, totalIn, totalOut, totalCacheRead, totalCacheWrite);
  const latencyMs = Date.now() - t0;

  logger.info(
    {
      agentId: req.agentId,
      chatId: req.chatId,
      modelId,
      inputTokens: totalIn,
      outputTokens: totalOut,
      cacheReadInputTokens: totalCacheRead,
      cacheWriteInputTokens: totalCacheWrite,
      toolCallCount,
      costUsd,
      latencyMs,
    },
    'agent turn complete (with tools)',
  );
  void recordUsage({
    agentId: req.agentId,
    chatId: req.chatId,
    surface,
    modelId,
    inputTokens: totalIn,
    outputTokens: totalOut,
    cacheReadInputTokens: totalCacheRead,
    cacheWriteInputTokens: totalCacheWrite,
    costUsd,
    latencyMs,
    toolCallCount,
    ...(req.userId ? { userId: req.userId } : {}),
  });
  void writeAudit({
    action: 'agent_turn',
    agentId: req.agentId,
    chatId: req.chatId,
    surface,
    modelId,
    inputTokens: totalIn,
    outputTokens: totalOut,
    costUsd,
    latencyMs,
    detail: {
      toolCallCount,
      cacheReadInputTokens: totalCacheRead,
      cacheWriteInputTokens: totalCacheWrite,
    },
    ...(req.userId ? { userId: req.userId } : {}),
    result: 'ok',
  });

  const wasBlocked = isGuardrailBlock(lastStopReason);
  const safeText = wasBlocked
    ? GUARDRAIL_BLOCK_NOTICE
    : await scanOutboundReply(finalText, {
        agentId: req.agentId,
        chatId: req.chatId,
      });

  return {
    text: safeText,
    modelId,
    costUsd,
    latencyMs,
    inputTokens: totalIn,
    outputTokens: totalOut,
    toolCallCount,
    blocked: wasBlocked,
    // Suppress media delivery on guardrail-blocked turns.
    ...(turnMedia.length > 0 && !wasBlocked ? { media: turnMedia } : {}),
  };
}

/**
 * Sessions repository: per-(agent, chat) conversation history.
 *
 * Schema (DDB sessions table):
 *   PK: AGENT#{agentId}
 *   SK: CHAT#{chatId}
 *   turns: Array<{role, text, ts}>  (last N turns; we cap on write)
 *   modelOverride: string | undefined
 *   updatedAt: epoch seconds
 *   ttl: epoch seconds (7 days from updatedAt; auto-deletes idle sessions)
 *
 * Item-size budget: ~50KB (well under DDB's 400KB cap). Turns trimmed
 * to 20 most-recent on every write.
 */

import {
  GetCommand,
  PutCommand,
  UpdateCommand,
  DeleteCommand,
} from '@aws-sdk/lib-dynamodb';
import { ddb } from './ddb.js';
import { ingestEvictedTurns } from '../../agent/memory-ingest.js';
import { getConfig } from './runtime-config-repo.js';

const TABLE = process.env.TABLE_SESSIONS ?? 'claudeclaw-sessions';
const MAX_TURNS = 20;
const TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days
// Default ingest cadence: distill the conversation into memory every N turns,
// runtime-tunable via runtime-config `memory/ingest_every_n_turns`. Clamped to
// [2, MAX_TURNS] so a turn can never evict off the window before it is ingested.
const DEFAULT_INGEST_EVERY_N = 8;

/** Parse + clamp the configured ingest cadence. Exported for tests. */
export function clampIngestEveryN(raw: string | undefined): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return DEFAULT_INGEST_EVERY_N;
  return Math.max(2, Math.min(MAX_TURNS, Math.floor(n)));
}

async function ingestEveryN(): Promise<number> {
  const raw = await getConfig('memory', 'ingest_every_n_turns').catch(() => undefined);
  return clampIngestEveryN(raw);
}

/**
 * Decide whether to run a memory-ingest pass and how many trailing turns to
 * feed it. Pure (no IO) so it is unit-testable. `pendingCount` is the number of
 * not-yet-ingested turns still present in the live window. We ingest when at
 * least 2 turns are pending AND either the cadence threshold is hit OR turns
 * are about to be evicted off the window (the backstop that guarantees no turn
 * is ever dropped without being summarized first).
 */
export function decideIngest(a: {
  turnsTotal: number;
  turnsIngested: number;
  evictedCount: number;
  everyN: number;
  windowLen: number;
}): { ingest: boolean; pendingCount: number } {
  const pendingCount = Math.max(0, Math.min(a.turnsTotal - a.turnsIngested, a.windowLen));
  const ingest = pendingCount >= 2 && (a.evictedCount > 0 || pendingCount >= a.everyN);
  return { ingest, pendingCount };
}

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
  ts: number; // epoch seconds
  /**
   * Which surface produced this turn. Optional (older stored turns lack it).
   * Stamped centrally by appendTurns from enrichment.surface. For
   * owner-aliased/claimed principals, Telegram and Slack write into the SAME
   * session row — the per-turn tag is what makes that merged transcript
   * legible to the model (see buildCrossSurfaceNote in agent-loop).
   */
  surface?: 'telegram' | 'slack' | 'dashboard' | 'system';
}

export interface Session {
  agentId: string;
  chatId: string;
  turns: Turn[];
  modelOverride?: string;
  updatedAt: number;
  lastInputTokens?: number;
  lastOutputTokens?: number;
  contextWindow?: number;
  lastModelId?: string;
  activeWarroomId?: string;
  messageCount?: number;
  firstMessage?: string;
  createdAt?: number;
  surface?: 'telegram' | 'slack' | 'dashboard' | 'system';
  userId?: string;
  /** Cumulative count of all turns ever appended (survives window trimming). */
  turnsTotal?: number;
  /** High-water mark: count of turns already summarized into memory. */
  turnsIngested?: number;
}

function pk(agentId: string): string {
  return `AGENT#${agentId}`;
}
function sk(chatId: string): string {
  return `CHAT#${chatId}`;
}

export async function getSession(
  agentId: string,
  chatId: string,
): Promise<Session | null> {
  const out = await ddb().send(
    new GetCommand({
      TableName: TABLE,
      Key: { PK: pk(agentId), SK: sk(chatId) },
    }),
  );
  if (!out.Item) return null;
  return {
    agentId,
    chatId,
    turns: (out.Item.turns as Turn[] | undefined) ?? [],
    modelOverride: out.Item.modelOverride as string | undefined,
    updatedAt: (out.Item.updatedAt as number | undefined) ?? 0,
    lastInputTokens: out.Item.lastInputTokens as number | undefined,
    lastOutputTokens: out.Item.lastOutputTokens as number | undefined,
    contextWindow: out.Item.contextWindow as number | undefined,
    lastModelId: out.Item.lastModelId as string | undefined,
    activeWarroomId: out.Item.activeWarroomId as string | undefined,
    messageCount: out.Item.messageCount as number | undefined,
    firstMessage: out.Item.firstMessage as string | undefined,
    createdAt: out.Item.createdAt as number | undefined,
    surface: out.Item.surface as Session['surface'],
    userId: out.Item.userId as string | undefined,
    turnsTotal: out.Item.turnsTotal as number | undefined,
    turnsIngested: out.Item.turnsIngested as number | undefined,
  };
}

export interface ContextUsage {
  inputTokens: number;
  outputTokens: number;
  contextWindow: number;
  modelId: string;
}

export interface SessionEnrichment {
  surface?: 'telegram' | 'slack' | 'dashboard' | 'system';
  userId?: string;
}

/**
 * Append two turns (user + assistant) to the session, trimming to
 * MAX_TURNS most recent. Creates the session if missing. Refreshes TTL.
 */
export async function appendTurns(
  agentId: string,
  chatId: string,
  turnsIn: Turn[],
  usage?: ContextUsage,
  enrichment?: SessionEnrichment,
): Promise<void> {
  // Stamp each turn with the producing surface (from the enrichment every
  // call site already passes) so merged cross-surface sessions stay legible.
  const newTurns = enrichment?.surface
    ? turnsIn.map((t) => (t.surface ? t : { ...t, surface: enrichment.surface }))
    : turnsIn;
  const existing = await getSession(agentId, chatId);
  const combined = [...(existing?.turns ?? []), ...newTurns];
  const merged = combined.slice(-MAX_TURNS);
  const evicted = combined.slice(0, Math.max(0, combined.length - MAX_TURNS));

  // Memory ingest on a high-water mark: summarize the conversation into memory
  // every N turns (runtime-tunable) and ALWAYS before any turn evicts off the
  // window. This captures short conversations too, not only >MAX_TURNS ones.
  // `turnsTotal` is cumulative (survives trimming); for sessions created before
  // this field existed we seed it from the current window length.
  const prevTotal = existing?.turnsTotal ?? existing?.turns?.length ?? 0;
  const turnsTotal = prevTotal + newTurns.length;
  let turnsIngested = existing?.turnsIngested ?? 0;
  const decision = decideIngest({
    turnsTotal,
    turnsIngested,
    evictedCount: evicted.length,
    everyN: await ingestEveryN(),
    windowLen: combined.length,
  });
  if (decision.ingest) {
    const pending = combined.slice(-decision.pendingCount);
    void ingestEvictedTurns({ agentId, chatId, evicted: pending });
    turnsIngested = turnsTotal;
  }
  const now = Math.floor(Date.now() / 1000);
  const existingCount = existing?.messageCount ?? 0;
  const userTurns = newTurns.filter((t) => t.role === 'user');
  const firstUserText = userTurns[0]?.text;
  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: pk(agentId),
        SK: sk(chatId),
        turns: merged,
        ...(existing?.modelOverride ? { modelOverride: existing.modelOverride } : {}),
        ...(usage ? {
          lastInputTokens: usage.inputTokens,
          lastOutputTokens: usage.outputTokens,
          contextWindow: usage.contextWindow,
          lastModelId: usage.modelId,
        } : {}),
        messageCount: existingCount + userTurns.length,
        ...(existing?.firstMessage
          ? { firstMessage: existing.firstMessage }
          : firstUserText
            ? { firstMessage: firstUserText.slice(0, 120) }
            : {}),
        createdAt: existing?.createdAt ?? now,
        ...(enrichment?.surface ? { surface: enrichment.surface } : existing?.surface ? { surface: existing.surface } : {}),
        ...(enrichment?.userId ? { userId: enrichment.userId } : existing?.userId ? { userId: existing.userId } : {}),
        turnsTotal,
        turnsIngested,
        updatedAt: now,
        ttl: now + TTL_SECONDS,
      },
    }),
  );
}

/** Set or clear the per-chat model override. */
export async function setModelOverride(
  agentId: string,
  chatId: string,
  modelId: string | null,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  if (modelId) {
    await ddb().send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: pk(agentId), SK: sk(chatId) },
        UpdateExpression: 'SET modelOverride = :m, updatedAt = :u, #t = :t',
        ExpressionAttributeNames: { '#t': 'ttl' },
        ExpressionAttributeValues: {
          ':m': modelId,
          ':u': now,
          ':t': now + TTL_SECONDS,
        },
      }),
    );
  } else {
    await ddb().send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: pk(agentId), SK: sk(chatId) },
        UpdateExpression: 'REMOVE modelOverride SET updatedAt = :u',
        ExpressionAttributeValues: { ':u': now },
      }),
    );
  }
}

export async function setWarroomMode(
  agentId: string,
  chatId: string,
  meetingId: string | null,
): Promise<void> {
  const now = Math.floor(Date.now() / 1000);
  if (meetingId) {
    await ddb().send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: pk(agentId), SK: sk(chatId) },
        UpdateExpression: 'SET activeWarroomId = :w, updatedAt = :u',
        ExpressionAttributeValues: { ':w': meetingId, ':u': now },
      }),
    );
  } else {
    await ddb().send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: pk(agentId), SK: sk(chatId) },
        UpdateExpression: 'REMOVE activeWarroomId SET updatedAt = :u',
        ExpressionAttributeValues: { ':u': now },
      }),
    );
  }
}

/** /newchat — wipe history but keep the row so model override persists. */
export async function clearSession(agentId: string, chatId: string): Promise<void> {
  // Flush any un-ingested tail before wiping, so closing a short conversation
  // (one that never hit the cadence threshold) still captures its memory.
  const existing = await getSession(agentId, chatId);
  if (existing && existing.turns.length > 0) {
    const total = existing.turnsTotal ?? existing.turns.length;
    const pendingCount = Math.max(0, Math.min(total - (existing.turnsIngested ?? 0), existing.turns.length));
    if (pendingCount >= 2) {
      void ingestEvictedTurns({ agentId, chatId, evicted: existing.turns.slice(-pendingCount) });
    }
  }
  const now = Math.floor(Date.now() / 1000);
  await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pk(agentId), SK: sk(chatId) },
      // Reset the ingest counters — /newchat starts a fresh conversation.
      UpdateExpression: 'SET turns = :empty, turnsTotal = :z, turnsIngested = :z, updatedAt = :u, #t = :t',
      ExpressionAttributeNames: { '#t': 'ttl' },
      ExpressionAttributeValues: {
        ':empty': [],
        ':z': 0,
        ':u': now,
        ':t': now + TTL_SECONDS,
      },
    }),
  );
}

/** Delete the session entirely. */
export async function deleteSession(
  agentId: string,
  chatId: string,
): Promise<void> {
  await ddb().send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: pk(agentId), SK: sk(chatId) },
    }),
  );
}

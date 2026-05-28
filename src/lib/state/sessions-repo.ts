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

const TABLE = process.env.TABLE_SESSIONS ?? 'claudeclaw-sessions';
const MAX_TURNS = 20;
const TTL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
  ts: number; // epoch seconds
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
  newTurns: Turn[],
  usage?: ContextUsage,
  enrichment?: SessionEnrichment,
): Promise<void> {
  const existing = await getSession(agentId, chatId);
  const combined = [...(existing?.turns ?? []), ...newTurns];
  const merged = combined.slice(-MAX_TURNS);
  const evicted = combined.slice(0, Math.max(0, combined.length - MAX_TURNS));
  if (evicted.length >= 2) {
    void ingestEvictedTurns({ agentId, chatId, evicted });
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
  const now = Math.floor(Date.now() / 1000);
  await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: pk(agentId), SK: sk(chatId) },
      UpdateExpression: 'SET turns = :empty, updatedAt = :u, #t = :t',
      ExpressionAttributeNames: { '#t': 'ttl' },
      ExpressionAttributeValues: {
        ':empty': [],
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

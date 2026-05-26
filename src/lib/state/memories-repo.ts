/**
 * Memories repo — per-chat long-term recall.
 *
 * Schema:
 *   PK = AGENT#<agentId>
 *   SK = MEM#<chatId>#<isoTime>#<id>
 *   GSI1PK = AGENT#<agentId>           (for top-by-importance scans)
 *   GSI1SK = IMP#<padded>#<isoTime>
 *
 * Scope: each chat has its own memory namespace within an agent. Cross-
 * chat sharing happens later through a separate `hive_mind` table.
 *
 * Importance: 0-100. 50 default. Higher values bubble to the top of
 * the system-prompt injection window.
 */

import { randomUUID } from 'node:crypto';
import {
  DeleteCommand,
  PutCommand,
  QueryCommand,
  UpdateCommand,
} from '@aws-sdk/lib-dynamodb';
import { ddb } from './ddb.js';
import { logger } from '../../observability/logger.js';

const TABLE = process.env.TABLE_MEMORIES ?? 'claudeclaw-memories';

export interface Memory {
  id: string;
  agentId: string;
  chatId: string;
  content: string;
  tags: string[];
  importance: number;
  source: 'user' | 'agent' | 'ingest';
  createdAt: string;
  /** Speaker id at the time the memory was saved (for multi-user channels). */
  userId?: string;
}

interface MemoryItem {
  PK: string;
  SK: string;
  GSI1PK: string;
  GSI1SK: string;
  GSI2PK?: string;
  GSI2SK?: string;
  id: string;
  chatId: string;
  content: string;
  tags: string[];
  importance: number;
  source: 'user' | 'agent' | 'ingest';
  createdAt: string;
  userId?: string;
  consolidated?: number;
  claimedBy?: string;
  claimedAt?: string;
}

function pad(n: number): string {
  return String(Math.max(0, Math.min(100, Math.round(n)))).padStart(3, '0');
}

export async function addMemory(args: {
  agentId: string;
  chatId: string;
  content: string;
  tags?: string[];
  importance?: number;
  source?: 'user' | 'agent' | 'ingest';
  userId?: string;
}): Promise<Memory> {
  const id = randomUUID();
  const createdAt = new Date().toISOString();
  const importance = args.importance ?? 50;
  const item: MemoryItem = {
    PK: `AGENT#${args.agentId}`,
    SK: `MEM#${args.chatId}#${createdAt}#${id}`,
    GSI1PK: `AGENT#${args.agentId}`,
    GSI1SK: `IMP#${pad(importance)}#${createdAt}`,
    GSI2PK: `AGENT#${args.agentId}`,
    GSI2SK: `UNCON#${args.chatId}#${createdAt}#${id}`,
    id,
    chatId: args.chatId,
    content: args.content,
    tags: args.tags ?? [],
    importance,
    source: args.source ?? 'user',
    createdAt,
    consolidated: 0,
    ...(args.userId ? { userId: args.userId } : {}),
  };
  await ddb().send(new PutCommand({ TableName: TABLE, Item: item }));
  return {
    id,
    agentId: args.agentId,
    chatId: args.chatId,
    content: args.content,
    tags: item.tags,
    importance,
    source: item.source,
    createdAt,
    ...(args.userId ? { userId: args.userId } : {}),
  };
}

export async function listMemoriesForChat(
  agentId: string,
  chatId: string,
  limit = 50,
): Promise<Memory[]> {
  const out = await ddb().send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk AND begins_with(SK, :sk)',
      ExpressionAttributeValues: {
        ':pk': `AGENT#${agentId}`,
        ':sk': `MEM#${chatId}#`,
      },
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  return (out.Items ?? []).map((i) => toMemory(agentId, i as MemoryItem));
}

/** Top-N by importance (then recency) across all chats for an agent. */
export async function topMemoriesByImportance(
  agentId: string,
  chatId: string,
  limit = 10,
): Promise<Memory[]> {
  const recent = await listMemoriesForChat(agentId, chatId, 50);
  if (recent.length < 50) {
    return recent
      .sort((a, b) => b.importance - a.importance || b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
  // Memory count >= 50: use GSI1 (sorted by importance desc) so we don't
  // silently drop high-importance older memories beyond the recent-50 window.
  const out = await ddb().send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'gsi1',
      KeyConditionExpression: 'GSI1PK = :pk',
      ExpressionAttributeValues: {
        ':pk': `AGENT#${agentId}`,
        ':chat': chatId,
      },
      FilterExpression: 'chatId = :chat',
      ScanIndexForward: false,
      Limit: limit * 3,
    }),
  );
  const items = (out.Items ?? []) as MemoryItem[];
  return items
    .map((i) => toMemory(agentId, i))
    .slice(0, limit);
}

export async function forgetMemory(
  agentId: string,
  chatId: string,
  memoryId: string,
): Promise<boolean> {
  // SK contains the id at the end; we don't know the timestamp without a
  // lookup. Do a quick query bounded by chat scope.
  const items = await listMemoriesForChat(agentId, chatId, 100);
  const target = items.find((m) => m.id === memoryId);
  if (!target) return false;
  const sk = `MEM#${chatId}#${target.createdAt}#${memoryId}`;
  await ddb().send(
    new DeleteCommand({
      TableName: TABLE,
      Key: { PK: `AGENT#${agentId}`, SK: sk },
    }),
  );
  logger.info({ agentId, chatId, memoryId }, 'memory forgotten');
  return true;
}

export async function fetchUnconsolidated(
  agentId: string,
  chatId: string,
  limit = 100,
): Promise<Memory[]> {
  const out = await ddb().send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'gsi2-unconsolidated',
      KeyConditionExpression: 'GSI2PK = :pk AND begins_with(GSI2SK, :sk)',
      ExpressionAttributeValues: {
        ':pk': `AGENT#${agentId}`,
        ':sk': `UNCON#${chatId}#`,
      },
      Limit: limit,
    }),
  );
  return (out.Items ?? []).map((i) => toMemory(agentId, i as MemoryItem));
}

export async function markConsolidated(
  agentId: string,
  chatId: string,
  memoryId: string,
  createdAt: string,
): Promise<void> {
  const sk = `MEM#${chatId}#${createdAt}#${memoryId}`;
  await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: `AGENT#${agentId}`, SK: sk },
      UpdateExpression: 'SET consolidated = :c REMOVE GSI2PK, GSI2SK',
      ExpressionAttributeValues: { ':c': 1 },
    }),
  );
}

export async function claimForConsolidation(
  agentId: string,
  chatId: string,
  memoryId: string,
  createdAt: string,
  workerId: string,
): Promise<boolean> {
  const sk = `MEM#${chatId}#${createdAt}#${memoryId}`;
  try {
    await ddb().send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: `AGENT#${agentId}`, SK: sk },
        UpdateExpression: 'SET claimedBy = :w, claimedAt = :t',
        ConditionExpression: 'attribute_not_exists(claimedBy)',
        ExpressionAttributeValues: {
          ':w': workerId,
          ':t': new Date().toISOString(),
        },
      }),
    );
    return true;
  } catch (err) {
    const name = (err as { name?: string }).name ?? '';
    if (name === 'ConditionalCheckFailedException') return false;
    throw err;
  }
}

export async function releaseClaim(
  agentId: string,
  chatId: string,
  memoryId: string,
  createdAt: string,
): Promise<void> {
  const sk = `MEM#${chatId}#${createdAt}#${memoryId}`;
  await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: `AGENT#${agentId}`, SK: sk },
      UpdateExpression: 'REMOVE claimedBy, claimedAt',
    }),
  );
}

function toMemory(agentId: string, i: MemoryItem): Memory {
  return {
    id: i.id,
    agentId,
    chatId: i.chatId,
    content: i.content,
    tags: i.tags ?? [],
    importance: i.importance ?? 50,
    source: i.source ?? 'user',
    createdAt: i.createdAt,
    ...(i.userId ? { userId: i.userId } : {}),
  };
}

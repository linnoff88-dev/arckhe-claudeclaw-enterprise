/**
 * Hive Mind — cross-chat, cross-agent shared memory.
 *
 * Where `memories-repo` is scoped to (agent, chat), the hive mind is
 * shared across every agent and every chat. Useful for facts like
 * "the user's company is named X" or "the user prefers concise replies"
 * that any agent could benefit from on any future turn.
 *
 * Schema:
 *   PK = DATE#YYYYMMDD
 *   SK = TS#<ms>#AGENT#<agent>#ID#<ulid>
 *   GSI1PK = AGENT#<agent>
 *   GSI1SK = TS#<ms>#<id>
 *   GSI2PK = TOPIC#<topic>
 *   GSI2SK = TS#<ms>#<id>
 *
 * Importance + tags carry the same semantics as the per-chat memories.
 */

import { randomUUID } from 'node:crypto';
import { PutCommand, QueryCommand, ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './ddb.js';

const TABLE = process.env.TABLE_HIVE_MIND ?? 'claudeclaw-hive-mind';

export interface HiveNote {
  id: string;
  authorAgentId: string;
  authorChatId: string;
  content: string;
  topic?: string;
  tags: string[];
  importance: number;
  createdAt: string;
}

export async function logToHive(args: {
  authorAgentId: string;
  authorChatId: string;
  content: string;
  topic?: string;
  tags?: string[];
  importance?: number;
}): Promise<HiveNote> {
  const id = randomUUID();
  const createdAt = new Date();
  const dateKey = createdAt.toISOString().slice(0, 10).replace(/-/g, '');
  const tsMs = createdAt.getTime();
  const note: HiveNote = {
    id,
    authorAgentId: args.authorAgentId,
    authorChatId: args.authorChatId,
    content: args.content,
    ...(args.topic ? { topic: args.topic } : {}),
    tags: args.tags ?? [],
    importance: args.importance ?? 50,
    createdAt: createdAt.toISOString(),
  };
  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: `DATE#${dateKey}`,
        SK: `TS#${tsMs}#AGENT#${args.authorAgentId}#ID#${id}`,
        GSI1PK: `AGENT#${args.authorAgentId}`,
        GSI1SK: `TS#${tsMs}#${id}`,
        ...(args.topic
          ? { GSI2PK: `TOPIC#${args.topic}`, GSI2SK: `TS#${tsMs}#${id}` }
          : {}),
        ...note,
      },
    }),
  );
  return note;
}

export async function searchHiveByTopic(
  topic: string,
  limit = 10,
): Promise<HiveNote[]> {
  const out = await ddb().send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'gsi2-xagent',
      KeyConditionExpression: 'GSI2PK = :pk',
      ExpressionAttributeValues: { ':pk': `TOPIC#${topic}` },
      ScanIndexForward: false,
      Limit: limit,
    }),
  );
  return (out.Items ?? []).map((i) => toNote(i as Record<string, unknown>));
}

export async function recentHive(limit = 20): Promise<HiveNote[]> {
  // Walk back through the last 7 days of partitions until we have enough.
  const out: HiveNote[] = [];
  const today = new Date();
  for (let i = 0; i < 7 && out.length < limit; i++) {
    const d = new Date(today);
    d.setUTCDate(today.getUTCDate() - i);
    const key = d.toISOString().slice(0, 10).replace(/-/g, '');
    const resp = await ddb().send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'PK = :pk',
        ExpressionAttributeValues: { ':pk': `DATE#${key}` },
        ScanIndexForward: false,
        Limit: limit - out.length,
      }),
    );
    for (const item of resp.Items ?? []) {
      out.push(toNote(item as Record<string, unknown>));
    }
  }
  return out;
}

/**
 * Naive substring search for low-volume use. Swap to OpenSearch /
 * S3 Vectors once we cross ~10k notes.
 */
export async function searchHiveText(
  query: string,
  limit = 10,
): Promise<HiveNote[]> {
  const out = await ddb().send(
    new ScanCommand({
      TableName: TABLE,
      Limit: 500,
    }),
  );
  const lower = query.toLowerCase();
  const matches: HiveNote[] = [];
  for (const item of out.Items ?? []) {
    const content = String((item as Record<string, unknown>).content ?? '');
    if (content.toLowerCase().includes(lower)) {
      matches.push(toNote(item as Record<string, unknown>));
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

function toNote(i: Record<string, unknown>): HiveNote {
  return {
    id: String(i.id ?? ''),
    authorAgentId: String(i.authorAgentId ?? ''),
    authorChatId: String(i.authorChatId ?? ''),
    content: String(i.content ?? ''),
    ...(i.topic ? { topic: String(i.topic) } : {}),
    tags: Array.isArray(i.tags) ? (i.tags as string[]) : [],
    importance: Number(i.importance ?? 50),
    createdAt: String(i.createdAt ?? ''),
  };
}

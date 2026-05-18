/**
 * Token usage tracker — writes one row per Bedrock call.
 *
 * Schema:
 *   PK = AGENT#<agentId>#DAY#<YYYY-MM-DD>
 *   SK = <isoTime>#<id>
 *   GSI1PK = MODEL#<modelId>          (cross-agent by-model lookups)
 *   GSI1SK = <isoTime>#<id>
 *
 * 30-day TTL. Aggregations are out-of-band; v1 just stores rows.
 */

import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'node:crypto';
import { ddb } from '../state/ddb.js';
import { logger } from '../../observability/logger.js';

const TABLE = process.env.TABLE_TOKEN_USAGE ?? 'claudeclaw-token-usage';
const TTL_DAYS = 30;

export interface UsageRow {
  agentId: string;
  chatId: string;
  surface: 'telegram' | 'slack' | 'dashboard' | 'system';
  modelId: string;
  inputTokens: number;
  outputTokens: number;
  cacheReadInputTokens?: number;
  cacheWriteInputTokens?: number;
  costUsd: number;
  latencyMs: number;
  toolCallCount?: number;
}

export async function recordUsage(row: UsageRow): Promise<void> {
  const id = randomUUID();
  const ts = new Date().toISOString();
  const day = ts.slice(0, 10);
  const ttl = Math.floor(Date.now() / 1000) + TTL_DAYS * 86400;
  try {
    await ddb().send(
      new PutCommand({
        TableName: TABLE,
        Item: {
          PK: `AGENT#${row.agentId}#DAY#${day}`,
          SK: `${ts}#${id}`,
          GSI1PK: `MODEL#${row.modelId}`,
          GSI1SK: `${ts}#${id}`,
          id,
          ts,
          ttl,
          ...row,
        },
      }),
    );
  } catch (err) {
    logger.warn(
      {
        errMessage: err instanceof Error ? err.message : String(err),
        agentId: row.agentId,
      },
      'usage record write failed',
    );
  }
}

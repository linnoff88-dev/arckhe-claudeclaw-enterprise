/**
 * dynamodb_query tool — exposes a tiny safe subset of DDB to the model.
 *
 * The model picks a logical table name (we map to the real table), gives
 * us a PK + optional SK prefix, and gets back up to N rows. There is no
 * arbitrary KeyConditionExpression input — that would let the model
 * craft anything, including queries that scan an entire partition. By
 * forcing the shape into PK + SK prefix we keep cost and surface area
 * predictable.
 *
 * The allowlist is intentional. Adding a table requires a code change,
 * which forces a human to think about what data we're handing to the
 * model.
 */

import type { Tool as BedrockTool } from '@aws-sdk/client-bedrock-runtime';
import { QueryCommand } from '@aws-sdk/lib-dynamodb';
import { tools } from './registry.js';
import { ddb } from '../state/ddb.js';

interface AllowlistEntry {
  /** The actual env-resolved table name. */
  table: string;
  /** Per-table description shown to the model. */
  description: string;
  /** Default cap so the model can't drag in 10MB. */
  defaultLimit: number;
  hardLimit: number;
  /** Optional attributes to project; undefined = all. */
  attributes?: string[];
}

const ALLOWLIST: Record<string, AllowlistEntry> = {
  sessions: {
    table: process.env.TABLE_SESSIONS ?? 'claudeclaw-sessions',
    description: 'Per-(agent, chat) session rows. PK=AGENT#<id>, SK=CHAT#<chatId>.',
    defaultLimit: 10,
    hardLimit: 50,
  },
  memories: {
    table: process.env.TABLE_MEMORIES ?? 'claudeclaw-memories',
    description: 'Long-term memory rows. PK=AGENT#<id>, SK=MEM#<chatId>#<iso>#<uuid>.',
    defaultLimit: 25,
    hardLimit: 100,
  },
  audit_log: {
    table: process.env.TABLE_AUDIT_LOG ?? 'claudeclaw-audit-log',
    description: 'Audit events. PK=DAY#YYYY-MM-DD, SK=<iso>#<uuid>.',
    defaultLimit: 50,
    hardLimit: 200,
  },
  token_usage: {
    table: process.env.TABLE_TOKEN_USAGE ?? 'claudeclaw-token-usage',
    description: 'Per-call Bedrock usage rows. PK=AGENT#<id>#DAY#YYYY-MM-DD, SK=<iso>#<uuid>.',
    defaultLimit: 50,
    hardLimit: 200,
  },
  scheduled_tasks: {
    table: process.env.TABLE_SCHEDULED_TASKS ?? 'claudeclaw-scheduled-tasks',
    description: 'Scheduled-task rows. PK=AGENT#<id>, SK=TASK#<id>.',
    defaultLimit: 25,
    hardLimit: 100,
  },
  inter_agent_tasks: {
    table: process.env.TABLE_INTER_AGENT_TASKS ?? 'claudeclaw-inter-agent-tasks',
    description: 'Cross-agent inbox rows. PK=AGENT#<toAgent>, SK=TASK#<iso>#<id>.',
    defaultLimit: 25,
    hardLimit: 100,
  },
  hive_mind: {
    table: process.env.TABLE_HIVE_MIND ?? 'claudeclaw-hive-mind',
    description: 'Cross-agent shared notes. PK=DATE#YYYYMMDD, SK=TS#<ms>#AGENT#<agent>#ID#<id>.',
    defaultLimit: 25,
    hardLimit: 100,
  },
  mission_tasks: {
    table: process.env.TABLE_MISSION_TASKS ?? 'claudeclaw-mission-tasks',
    description: 'Mission tasks queue. PK=AGENT#<owner>, SK=MISSION#<iso>#<id>.',
    defaultLimit: 25,
    hardLimit: 100,
  },
};

function spec(name: string, description: string, schema: unknown): BedrockTool {
  return {
    toolSpec: {
      name,
      description,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      inputSchema: { json: schema as any },
    },
  };
}

tools.register('dynamodb_query', {
  spec: spec(
    'dynamodb_query',
    `Query one of the orchestrator's DynamoDB tables. Allowed tables: ${Object.entries(
      ALLOWLIST,
    )
      .map(([n, e]) => `${n} (${e.description})`)
      .join('; ')}. You must pass the partition key value. SK prefix optional.`,
    {
      type: 'object',
      required: ['table', 'pk'],
      properties: {
        table: {
          type: 'string',
          enum: Object.keys(ALLOWLIST),
          description: 'Logical table name (allowlisted).',
        },
        pk: {
          type: 'string',
          description: 'Exact partition key value (PK attribute). Example: "AGENT#main" or "DAY#2026-05-19".',
        },
        sk_prefix: {
          type: 'string',
          description: 'Optional sort-key prefix for begins_with filtering.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 200,
          description: 'Max rows to return; defaults to the per-table default. Capped at per-table hard limit.',
        },
        reverse: {
          type: 'boolean',
          description: 'Return newest-first (default true).',
        },
      },
    },
  ),
  async invoke(args) {
    const logical = String(args.table ?? '');
    const entry = ALLOWLIST[logical];
    if (!entry) {
      return {
        text: `Unknown table '${logical}'. Allowed: ${Object.keys(ALLOWLIST).join(', ')}.`,
        isError: true,
      };
    }
    const pk = String(args.pk ?? '').trim();
    if (!pk) return { text: 'pk is required', isError: true };
    const skPrefix = typeof args.sk_prefix === 'string' ? args.sk_prefix : undefined;
    const reverse = args.reverse !== false; // default true
    const requestedLimit = Number.isFinite(args.limit)
      ? Number(args.limit)
      : entry.defaultLimit;
    const limit = Math.min(entry.hardLimit, Math.max(1, requestedLimit));

    const condition = skPrefix
      ? 'PK = :pk AND begins_with(SK, :sk)'
      : 'PK = :pk';
    const values: Record<string, unknown> = { ':pk': pk };
    if (skPrefix) values[':sk'] = skPrefix;

    try {
      const out = await ddb().send(
        new QueryCommand({
          TableName: entry.table,
          KeyConditionExpression: condition,
          ExpressionAttributeValues: values,
          Limit: limit,
          ScanIndexForward: !reverse,
        }),
      );
      const rows = out.Items ?? [];
      if (rows.length === 0) {
        return { text: `0 rows in ${logical} for pk='${pk}'${skPrefix ? ` sk~'${skPrefix}'` : ''}.` };
      }
      const trimmed = rows.map(redact);
      return {
        text: `${rows.length} rows from ${logical}:\n${trimmed
          .map((r, i) => `[${i + 1}] ${JSON.stringify(r).slice(0, 500)}`)
          .join('\n')}`,
      };
    } catch (err) {
      return {
        text: `DDB query failed: ${err instanceof Error ? err.message : String(err)}`,
        isError: true,
      };
    }
  },
});

/**
 * Drop GSI partition keys + heavy fields from the returned rows so the
 * model isn't paying tokens on internal index columns.
 */
function redact(row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.startsWith('GSI')) continue;
    if (k === 'PK' || k === 'SK' || k === 'ttl') continue;
    out[k] = v;
  }
  return out;
}

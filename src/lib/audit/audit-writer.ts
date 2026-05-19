/**
 * Audit log writer — dual write to DDB + S3 audit-lock bucket.
 *
 * DDB is the hot lookup path (recent events queryable by day/agent).
 * S3 Object Lock is the cold immutable record (compliance, retention).
 *
 * Both writes are fire-and-forget from the hot path — we don't want
 * audit-log failure to block a user reply. Failures log a warning.
 */

import { PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { randomUUID } from 'node:crypto';
import { ddb } from '../state/ddb.js';
import { logger } from '../../observability/logger.js';
import { isKillSwitchActive } from '../state/kill-switches-repo.js';
import { captureAwsClient } from '../observability/xray.js';
import { redactSync, refreshPiiCache } from '../pii/redact.js';

const TABLE = process.env.TABLE_AUDIT_LOG ?? 'claudeclaw-audit-log';
const BUCKET = process.env.AUDIT_LOCK_BUCKET ?? '';
const region = process.env.AWS_REGION ?? 'us-east-1';

let _s3: S3Client | null = null;
function s3(): S3Client {
  if (!_s3) _s3 = captureAwsClient(new S3Client({ region }));
  return _s3;
}

export interface AuditEvent {
  action:
    | 'agent_turn'
    | 'tool_invoke'
    | 'memory_add'
    | 'memory_forget'
    | 'kill_switch_set'
    | 'kill_switch_blocked'
    | 'media_upload'
    | 'data_purged'
    | 'canary_fired'
    | 'agent_file_edited';
  agentId?: string;
  chatId?: string;
  /** Speaker id when known (Slack user, Telegram chat numeric, dashboard operator). */
  userId?: string;
  surface?: 'telegram' | 'slack' | 'dashboard' | 'system';
  modelId?: string;
  costUsd?: number;
  inputTokens?: number;
  outputTokens?: number;
  latencyMs?: number;
  toolName?: string;
  detail?: Record<string, unknown>;
  result?: 'ok' | 'error' | 'blocked';
  errMessage?: string;
}

export async function writeAudit(event: AuditEvent): Promise<void> {
  // Break-glass: dropping audit writes is itself an auditable action, so
  // we record the disable to stdout but skip the durable write.
  const killed = await isKillSwitchActive('audit_log_disabled').catch(() => ({
    active: false,
  }));
  if (killed.active) {
    logger.warn(
      { action: event.action, agentId: event.agentId },
      'audit_log_disabled kill switch active; dropping audit write',
    );
    return;
  }

  // Refresh the PII cache opportunistically so detail blobs get
  // redacted when the switch is on. The redactSync below uses whichever
  // value the cache landed at.
  void refreshPiiCache();

  const id = randomUUID();
  const ts = new Date().toISOString();
  const day = ts.slice(0, 10);

  // Run any string fields under `detail` through the redactor when the
  // switch is on. This is best-effort; the guardrail still handles the
  // model-facing path.
  const redactedDetail = event.detail
    ? Object.fromEntries(
        Object.entries(event.detail).map(([k, v]) => [
          k,
          typeof v === 'string' ? redactSync(v) : v,
        ]),
      )
    : undefined;
  const eventForWrite = {
    ...event,
    ...(redactedDetail ? { detail: redactedDetail } : {}),
  };

  const ddbPromise = ddb()
    .send(
      new PutCommand({
        TableName: TABLE,
        Item: {
          PK: `DAY#${day}`,
          SK: `${ts}#${id}`,
          GSI1PK: `AGENT#${event.agentId ?? 'system'}`,
          GSI1SK: `${ts}#${id}`,
          id,
          ts,
          ...eventForWrite,
        },
      }),
    )
    .catch((err) => {
      logger.warn(
        {
          errMessage: err instanceof Error ? err.message : String(err),
          action: event.action,
        },
        'audit ddb write failed',
      );
    });

  const s3Promise = BUCKET
    ? s3()
        .send(
          new PutObjectCommand({
            Bucket: BUCKET,
            Key: `audit/${day}/${ts.replace(/:/g, '-')}-${id}.json`,
            Body: JSON.stringify({ id, ts, ...eventForWrite }),
            ContentType: 'application/json',
          }),
        )
        .catch((err) => {
          logger.warn(
            {
              errMessage: err instanceof Error ? err.message : String(err),
              action: event.action,
            },
            'audit s3 write failed',
          );
        })
    : Promise.resolve();

  // Don't await — caller doesn't block on audit.
  void Promise.all([ddbPromise, s3Promise]);
}

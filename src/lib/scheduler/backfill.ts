/**
 * One-shot backfill: ensure every active scheduled_task row has a
 * paired EB Scheduler entry (A1).
 *
 * Runs once at boot when EB Scheduler is enabled. Idempotent — each
 * boot lists existing schedules and only creates the missing ones.
 * Safe to run repeatedly; safe to skip (the schedule_task tool wires
 * new rows correctly going forward).
 *
 * We scan only ACTIVE rows because cancelled / done rows shouldn't
 * fire. The scan is bounded — we list the whole table once across
 * partitions via a Scan call, since there's no GSI keyed on status
 * alone we can hit without already knowing an agent id.
 *
 * Scope: schedules with nextRunAt in the future (or up to 5 min in
 * the past — give the system a small recovery window for any tasks
 * that became due during downtime).
 */

import { ScanCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from '../state/ddb.js';
import { logger } from '../../observability/logger.js';
import {
  upsertSchedule,
  listExistingTaskIds,
  isEbSchedulerEnabled,
} from './eb-scheduler.js';

const TABLE = process.env.TABLE_SCHEDULED_TASKS ?? 'claudeclaw-scheduled-tasks';

interface ActiveRow {
  id: string;
  agentId: string;
  nextRunAt: number;
}

async function listActiveRows(): Promise<ActiveRow[]> {
  const out: ActiveRow[] = [];
  let cursor: Record<string, unknown> | undefined;
  do {
    const resp = await ddb().send(
      new ScanCommand({
        TableName: TABLE,
        FilterExpression: '#s = :active',
        ExpressionAttributeNames: { '#s': 'status' },
        ExpressionAttributeValues: { ':active': 'active' },
        ProjectionExpression: 'id, agentId, nextRunAt',
        Limit: 100,
        ...(cursor ? { ExclusiveStartKey: cursor } : {}),
      }),
    );
    for (const item of resp.Items ?? []) {
      if (typeof item.id === 'string' && typeof item.agentId === 'string') {
        out.push({
          id: item.id,
          agentId: item.agentId,
          nextRunAt: Number(item.nextRunAt ?? 0),
        });
      }
    }
    cursor = resp.LastEvaluatedKey;
  } while (cursor);
  return out;
}

/**
 * Backfill any missing EB schedules. Returns a small summary for the
 * boot log.
 */
export async function runScheduleBackfill(): Promise<{
  active: number;
  created: number;
  alreadyPresent: number;
  skipped: number;
}> {
  if (!isEbSchedulerEnabled()) {
    return { active: 0, created: 0, alreadyPresent: 0, skipped: 0 };
  }
  const [rows, existing] = await Promise.all([
    listActiveRows().catch((err) => {
      logger.warn(
        { errMessage: err instanceof Error ? err.message : String(err) },
        'scheduler backfill: scan failed; skipping',
      );
      return [] as ActiveRow[];
    }),
    listExistingTaskIds(),
  ]);
  const nowSec = Math.floor(Date.now() / 1000);
  let created = 0;
  let alreadyPresent = 0;
  let skipped = 0;
  for (const row of rows) {
    if (existing.has(row.id)) {
      alreadyPresent += 1;
      continue;
    }
    // Skip rows whose nextRunAt is in the past beyond a 5-minute
    // recovery window. Those will be picked up by markFired logic
    // when the agent next interacts (or by ops fixing them manually).
    if (row.nextRunAt < nowSec - 300) {
      skipped += 1;
      continue;
    }
    const ok = await upsertSchedule({
      taskId: row.id,
      agentId: row.agentId,
      nextRunAtUnixSec: Math.max(row.nextRunAt, nowSec + 5),
    });
    if (ok) created += 1;
  }
  logger.info(
    { active: rows.length, created, alreadyPresent, skipped },
    'scheduler backfill done',
  );
  return { active: rows.length, created, alreadyPresent, skipped };
}

/**
 * Panic state machine. A panic freeze is an emergency all-stop that
 * snapshots current kill-switch state before flipping everything on,
 * then allows controlled restore/repair/force-release.
 *
 * The `generation` counter is monotonically increasing: seed 0,
 * first acquire = 1. This prevents stale restore operations from
 * clobbering a newer panic cycle.
 */

import { GetCommand, PutCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './ddb.js';
import { logger } from '../../observability/logger.js';
import { ALL_KILL_SWITCHES, setKillSwitch, isKillSwitchActive, type KillSwitchName } from './kill-switches-repo.js';
import { writeAudit } from '../audit/audit-writer.js';

const TABLE = process.env.TABLE_KILL_SWITCHES ?? 'claudeclaw-kill-switches';
const PANIC_KEY = { PK: 'PANIC#GLOBAL', SK: 'STATE' };

export interface PanicState {
  active: boolean;
  generation: number;
  triggeredAt?: string;
  triggeredBy?: string;
  reason?: string;
  snapshot?: Record<string, boolean>;
}

export async function getCurrentPanicState(): Promise<PanicState> {
  const out = await ddb().send(new GetCommand({ TableName: TABLE, Key: PANIC_KEY }));
  if (!out.Item) return { active: false, generation: 0 };
  return out.Item as PanicState;
}

export async function tryAcquirePanic(
  reason: string,
  triggeredBy: string,
): Promise<{ acquired: boolean; state: PanicState }> {
  const current = await getCurrentPanicState();
  if (current.active) {
    return { acquired: false, state: current };
  }

  const snapshot: Record<string, boolean> = {};
  for (const name of ALL_KILL_SWITCHES) {
    const s = await isKillSwitchActive(name).catch(() => ({ active: false }));
    snapshot[name] = s.active;
  }

  const nextGen = current.generation + 1;
  const newState: PanicState & typeof PANIC_KEY = {
    ...PANIC_KEY,
    active: true,
    generation: nextGen,
    triggeredAt: new Date().toISOString(),
    triggeredBy,
    reason,
    snapshot,
  };

  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: newState,
      ConditionExpression: 'attribute_not_exists(PK) OR generation = :gen',
      ExpressionAttributeValues: { ':gen': current.generation },
    }),
  );

  for (const name of ALL_KILL_SWITCHES) {
    await setKillSwitch(name, true, `panic gen=${nextGen}: ${reason}`, triggeredBy).catch((err) => {
      logger.warn({ switch: name, err: err instanceof Error ? err.message : String(err) }, 'panic: failed to set switch');
    });
  }

  void writeAudit({
    action: 'panic_triggered',
    detail: { generation: nextGen, reason },
    userId: triggeredBy,
    result: 'ok',
  });

  return { acquired: true, state: newState };
}

export async function releasePanic(
  generation: number,
  releasedBy: string,
): Promise<PanicState> {
  const current = await getCurrentPanicState();
  if (!current.active || current.generation !== generation) {
    throw new Error(`generation mismatch: expected ${generation}, got ${current.generation}`);
  }

  if (current.snapshot) {
    for (const [name, wasActive] of Object.entries(current.snapshot)) {
      await setKillSwitch(
        name as KillSwitchName,
        wasActive,
        `restored from panic gen=${generation}`,
        releasedBy,
      ).catch(() => {});
    }
  }

  const nextGen = current.generation + 1;
  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        ...PANIC_KEY,
        active: false,
        generation: nextGen,
        releasedAt: new Date().toISOString(),
        releasedBy,
      },
    }),
  );

  void writeAudit({
    action: 'panic_restored',
    detail: { generation: nextGen },
    userId: releasedBy,
    result: 'ok',
  });

  return { active: false, generation: nextGen };
}

export async function forceReleasePanic(releasedBy: string): Promise<PanicState> {
  const current = await getCurrentPanicState();
  const nextGen = current.generation + 1;

  for (const name of ALL_KILL_SWITCHES) {
    await setKillSwitch(name, false, `force-release gen=${nextGen}`, releasedBy).catch(() => {});
  }

  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        ...PANIC_KEY,
        active: false,
        generation: nextGen,
        releasedAt: new Date().toISOString(),
        releasedBy,
        forceReleased: true,
      },
    }),
  );

  void writeAudit({
    action: 'panic_force_released',
    detail: { generation: nextGen },
    userId: releasedBy,
    result: 'ok',
  });

  return { active: false, generation: nextGen };
}

/**
 * Consolidation spawner Lambda. Triggered by EventBridge Scheduler
 * nightly at 02:30 UTC. Scans for agents with unconsolidated memories
 * and spawns Fargate one-shot tasks for each.
 *
 * Two-layer idempotency:
 *   1. clientToken on ECS RunTask (prevents duplicate tasks on retry)
 *   2. spawn-ledger DDB state machine (invoking -> running -> completed/failed)
 */

import { ECSClient, RunTaskCommand } from '@aws-sdk/client-ecs';
import { DynamoDBDocumentClient, PutCommand, GetCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { createHash, randomUUID } from 'node:crypto';

const region = process.env.AWS_REGION ?? 'us-east-1';
const CLUSTER = process.env.ECS_CLUSTER ?? 'claudeclaw-cluster';
const TASK_DEFINITION = process.env.CONSOLIDATION_TASK_DEF ?? 'claudeclaw-consolidation-worker';
const SUBNET_IDS = (process.env.CONSOLIDATION_SUBNETS ?? '').split(',').filter(Boolean);
const SECURITY_GROUP = process.env.CONSOLIDATION_SG ?? '';
const SPAWN_LEDGER_TABLE = process.env.TABLE_SPAWN_LEDGER ?? 'claudeclaw-spawn-ledger';
const MEMORIES_TABLE = process.env.TABLE_MEMORIES ?? 'claudeclaw-memories';

const ecs = new ECSClient({ region });
const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({ region }));

interface SpawnEvent {
  source?: string;
}

function clientToken(agentId: string, chatId: string, date: string): string {
  return createHash('sha256')
    .update(`${agentId}:${chatId}:${date}`)
    .digest('hex')
    .slice(0, 32);
}

async function isAlreadySpawned(agentId: string, chatId: string, date: string): Promise<boolean> {
  const out = await ddb.send(
    new GetCommand({
      TableName: SPAWN_LEDGER_TABLE,
      Key: { PK: `SPAWN#${agentId}#${chatId}`, SK: `DATE#${date}` },
    }),
  );
  return !!out.Item;
}

async function recordSpawn(agentId: string, chatId: string, date: string, taskArn: string): Promise<void> {
  await ddb.send(
    new PutCommand({
      TableName: SPAWN_LEDGER_TABLE,
      Item: {
        PK: `SPAWN#${agentId}#${chatId}`,
        SK: `DATE#${date}`,
        taskArn,
        spawnedAt: new Date().toISOString(),
        ttl: Math.floor(Date.now() / 1000) + 7 * 86400,
      },
    }),
  );
}

async function findAgentsWithUnconsolidated(): Promise<Array<{ agentId: string; chatId: string }>> {
  const out = await ddb.send(
    new QueryCommand({
      TableName: MEMORIES_TABLE,
      IndexName: 'gsi2-unconsolidated',
      KeyConditionExpression: 'begins_with(GSI2PK, :prefix)',
      ExpressionAttributeValues: { ':prefix': 'AGENT#' },
      Limit: 100,
    }),
  );
  const seen = new Set<string>();
  const results: Array<{ agentId: string; chatId: string }> = [];
  for (const item of out.Items ?? []) {
    const agentId = String(item.PK ?? '').replace('AGENT#', '');
    const chatId = String(item.chatId ?? '');
    const key = `${agentId}:${chatId}`;
    if (!seen.has(key) && agentId && chatId) {
      seen.add(key);
      results.push({ agentId, chatId });
    }
  }
  return results;
}

export async function handler(event: SpawnEvent): Promise<{ spawned: number }> {
  const date = new Date().toISOString().slice(0, 10);
  const targets = await findAgentsWithUnconsolidated();
  let spawned = 0;

  for (const { agentId, chatId } of targets) {
    if (await isAlreadySpawned(agentId, chatId, date)) continue;

    const token = clientToken(agentId, chatId, date);
    const workerId = randomUUID();

    try {
      const result = await ecs.send(
        new RunTaskCommand({
          cluster: CLUSTER,
          taskDefinition: TASK_DEFINITION,
          launchType: 'FARGATE',
          networkConfiguration: {
            awsvpcConfiguration: {
              subnets: SUBNET_IDS,
              securityGroups: SECURITY_GROUP ? [SECURITY_GROUP] : undefined,
              assignPublicIp: 'DISABLED',
            },
          },
          overrides: {
            containerOverrides: [
              {
                name: 'worker',
                environment: [
                  { name: 'CONSOLIDATION_AGENT_ID', value: agentId },
                  { name: 'CONSOLIDATION_CHAT_ID', value: chatId },
                  { name: 'CONSOLIDATION_WORKER_ID', value: workerId },
                ],
              },
            ],
          },
          clientToken: token,
        }),
      );

      const taskArn = result.tasks?.[0]?.taskArn ?? 'unknown';
      await recordSpawn(agentId, chatId, date, taskArn);
      spawned++;
    } catch (err) {
      console.error(`Failed to spawn consolidation for ${agentId}/${chatId}:`, err);
    }
  }

  return { spawned };
}

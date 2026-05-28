import { PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createHash, randomBytes } from 'node:crypto';
import { ddb } from './ddb.js';

const TABLE = process.env.TABLE_DASHBOARD_TOKENS ?? 'claudeclaw-dashboard-tokens';

export interface TokenRecord {
  tokenHash: string;
  label: string;
  createdAt: string;
  lastUsedAt: string;
  createdBy: string;
  active: boolean;
}

export interface TokenPrincipal {
  tokenHash: string;
  label: string;
  hashPrefix16: string;
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

export async function lookupToken(tokenHash: string): Promise<TokenRecord | null> {
  const out = await ddb().send(
    new QueryCommand({
      TableName: TABLE,
      KeyConditionExpression: 'PK = :pk AND SK = :sk',
      ExpressionAttributeValues: {
        ':pk': `TOKEN#${tokenHash}`,
        ':sk': 'META',
      },
      ConsistentRead: true,
    }),
  );
  const item = out.Items?.[0];
  if (!item) return null;
  return {
    tokenHash: item.tokenHash as string,
    label: item.label as string,
    createdAt: item.createdAt as string,
    lastUsedAt: item.lastUsedAt as string,
    createdBy: item.createdBy as string,
    active: item.active as boolean,
  };
}

export async function touchLastUsed(tokenHash: string): Promise<void> {
  await ddb().send(
    new UpdateCommand({
      TableName: TABLE,
      Key: { PK: `TOKEN#${tokenHash}`, SK: 'META' },
      UpdateExpression: 'SET lastUsedAt = :now',
      ExpressionAttributeValues: { ':now': new Date().toISOString() },
    }),
  ).catch(() => {});
}

export async function createToken(label: string, createdBy: string): Promise<{ raw: string; record: TokenRecord }> {
  const raw = randomBytes(32).toString('hex');
  const tokenHash = hashToken(raw);
  const now = new Date().toISOString();
  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: `TOKEN#${tokenHash}`,
        SK: 'META',
        tokenHash,
        label,
        createdAt: now,
        lastUsedAt: now,
        createdBy,
        active: true,
      },
    }),
  );
  return { raw, record: { tokenHash, label, createdAt: now, lastUsedAt: now, createdBy, active: true } };
}

export async function seedRootToken(envToken: string): Promise<void> {
  const tokenHash = hashToken(envToken);
  const existing = await lookupToken(tokenHash);
  if (existing) return;
  const now = new Date().toISOString();
  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: `TOKEN#${tokenHash}`,
        SK: 'META',
        tokenHash,
        label: 'Root token',
        createdAt: now,
        lastUsedAt: now,
        createdBy: 'system',
        active: true,
      },
      ConditionExpression: 'attribute_not_exists(PK)',
    }),
  ).catch(() => {});
}

export async function listTokens(): Promise<TokenRecord[]> {
  const out = await ddb().send(
    new QueryCommand({
      TableName: TABLE,
      IndexName: 'GSI1',
      KeyConditionExpression: 'GSI1PK = :type',
      ExpressionAttributeValues: { ':type': 'TOKEN_LIST' },
      ScanIndexForward: false,
    }),
  ).catch(() => ({ Items: [] as Record<string, unknown>[] }));
  // Fallback: scan if GSI doesn't exist yet
  if (!out.Items?.length) {
    const scan = await ddb().send(
      new QueryCommand({
        TableName: TABLE,
        KeyConditionExpression: 'PK = :pk AND SK = :sk',
        ExpressionAttributeValues: { ':pk': 'TOKEN_LIST', ':sk': 'ALL' },
      }),
    ).catch(() => ({ Items: [] as Record<string, unknown>[] }));
    if (!scan.Items?.length) {
      // Use scan as last resort
      const { ScanCommand } = await import('@aws-sdk/lib-dynamodb');
      const scanResult = await ddb().send(
        new ScanCommand({
          TableName: TABLE,
          FilterExpression: 'SK = :sk',
          ExpressionAttributeValues: { ':sk': 'META' },
        }),
      );
      return (scanResult.Items ?? []).map((i) => ({
        tokenHash: i.tokenHash as string,
        label: i.label as string,
        createdAt: i.createdAt as string,
        lastUsedAt: i.lastUsedAt as string,
        createdBy: i.createdBy as string,
        active: i.active as boolean,
      }));
    }
  }
  return (out.Items ?? []).map((i) => ({
    tokenHash: i.tokenHash as string,
    label: i.label as string,
    createdAt: i.createdAt as string,
    lastUsedAt: i.lastUsedAt as string,
    createdBy: i.createdBy as string,
    active: i.active as boolean,
  }));
}

export async function revokeToken(tokenHash: string): Promise<boolean> {
  try {
    await ddb().send(
      new UpdateCommand({
        TableName: TABLE,
        Key: { PK: `TOKEN#${tokenHash}`, SK: 'META' },
        UpdateExpression: 'SET active = :f',
        ExpressionAttributeValues: { ':f': false },
        ConditionExpression: 'attribute_exists(PK)',
      }),
    );
    return true;
  } catch {
    return false;
  }
}

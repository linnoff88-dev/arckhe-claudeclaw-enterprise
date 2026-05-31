import { PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { createHash, randomBytes } from 'node:crypto';
import { ddb } from './ddb.js';
import { publishInvalidation } from '../config/invalidation-publisher.js';
import { teardownSessionsForToken } from '../voice/session-registry.js';

const TABLE = process.env.TABLE_DASHBOARD_TOKENS ?? 'claudeclaw-dashboard-tokens';

/**
 * Operator roles, least → most privileged.
 *  - viewer:   read-only (GET endpoints)
 *  - operator: day-to-day mutations (agents, missions, vectors, GDPR export)
 *  - admin:    security controls (kill switches, panic, DLP, token mgmt)
 *
 * Legacy tokens written before roles existed have no `role` attribute and
 * are treated as `admin` so existing operators are never locked out of the
 * controls they relied on. Re-issue scoped tokens to tighten them.
 */
export type TokenRole = 'viewer' | 'operator' | 'admin';
export const TOKEN_ROLES: readonly TokenRole[] = ['viewer', 'operator', 'admin'];
const LEGACY_ROLE: TokenRole = 'admin';

export function isTokenRole(v: unknown): v is TokenRole {
  return typeof v === 'string' && (TOKEN_ROLES as readonly string[]).includes(v);
}

function coerceRole(raw: unknown): TokenRole {
  return isTokenRole(raw) ? raw : LEGACY_ROLE;
}

export interface TokenRecord {
  tokenHash: string;
  label: string;
  createdAt: string;
  lastUsedAt: string;
  createdBy: string;
  active: boolean;
  role: TokenRole;
  /** ISO timestamp after which the token is rejected. Omitted = never. */
  expiresAt?: string;
}

export interface TokenPrincipal {
  tokenHash: string;
  label: string;
  hashPrefix16: string;
  role: TokenRole;
  expiresAt?: string;
}

export function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex');
}

/** True if a record/principal carries an expiry that is in the past. */
export function isExpired(t: { expiresAt?: string }, now = Date.now()): boolean {
  if (!t.expiresAt) return false;
  const ts = Date.parse(t.expiresAt);
  return Number.isFinite(ts) && ts <= now;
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
    role: coerceRole(item.role),
    ...(item.expiresAt ? { expiresAt: item.expiresAt as string } : {}),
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

export async function createToken(
  label: string,
  createdBy: string,
  role: TokenRole = 'operator',
  expiresInDays?: number,
): Promise<{ raw: string; record: TokenRecord }> {
  const raw = randomBytes(32).toString('hex');
  const tokenHash = hashToken(raw);
  const now = new Date().toISOString();
  const safeRole = isTokenRole(role) ? role : 'operator';
  let expiresAt: string | undefined;
  let ttlEpoch: number | undefined;
  if (expiresInDays && expiresInDays > 0) {
    const ms = Date.now() + expiresInDays * 86_400_000;
    expiresAt = new Date(ms).toISOString();
    // DDB TTL is GC only (can lag ~48h); expiry is enforced in auth code.
    ttlEpoch = Math.floor(ms / 1000);
  }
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
        role: safeRole,
        ...(expiresAt ? { expiresAt } : {}),
        ...(ttlEpoch ? { ttl: ttlEpoch } : {}),
      },
    }),
  );
  return {
    raw,
    record: {
      tokenHash,
      label,
      createdAt: now,
      lastUsedAt: now,
      createdBy,
      active: true,
      role: safeRole,
      ...(expiresAt ? { expiresAt } : {}),
    },
  };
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
        role: 'admin',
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
      return (scanResult.Items ?? []).map(mapTokenItem);
    }
  }
  return (out.Items ?? []).map(mapTokenItem);
}

function mapTokenItem(i: Record<string, unknown>): TokenRecord {
  return {
    tokenHash: i.tokenHash as string,
    label: i.label as string,
    createdAt: i.createdAt as string,
    lastUsedAt: i.lastUsedAt as string,
    createdBy: i.createdBy as string,
    active: i.active as boolean,
    role: coerceRole(i.role),
    ...(i.expiresAt ? { expiresAt: i.expiresAt as string } : {}),
  };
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
    // Jarvis H4: fan out a token_revoked invalidation so peer tasks drop any
    // live voice session for this tokenHash, and tear down our own immediately.
    void publishInvalidation('token_revoked', tokenHash);
    void teardownSessionsForToken(tokenHash, 'token_revoked');
    return true;
  } catch {
    return false;
  }
}

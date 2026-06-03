import { timingSafeEqual, createHash } from 'node:crypto';
import {
  lookupToken,
  touchLastUsed,
  seedRootToken,
  hashToken,
  isExpired,
  type TokenPrincipal,
} from '../state/tokens-repo.js';

let rootSeeded = false;

export type { TokenPrincipal };

export async function authenticateDashboardToken(
  raw: string,
): Promise<TokenPrincipal | null> {
  if (!raw) return null;

  const envToken = process.env.DASHBOARD_TOKEN;

  // Always try env token first for zero-latency backward compatibility.
  // This also handles the case where the DDB table doesn't exist yet.
  if (envToken && envToken !== 'REPLACE_ME' && raw.length === envToken.length) {
    try {
      if (timingSafeEqual(Buffer.from(raw), Buffer.from(envToken))) {
        const hash = createHash('sha256').update(envToken).digest('hex');
        // Seed the root token into DDB in the background (best-effort)
        if (!rootSeeded) {
          rootSeeded = true;
          seedRootToken(envToken).catch(() => {});
        }
        // Root is revokable: honor the DDB record's active/expiry if the
        // table is reachable. Fail-open (allow as admin) when the lookup
        // throws — that's the bootstrap window before the table exists.
        // Recovery from an accidental revoke is rotating DASHBOARD_TOKEN.
        try {
          const record = await lookupToken(hash);
          if (record && (!record.active || isExpired(record))) {
            return null;
          }
        } catch {
          // table absent / IAM not ready — fall through to allow
        }
        // Keep the root token's lastUsedAt fresh so /whoami reflects real
        // activity instead of freezing at createdAt. Best-effort: the row may
        // not exist yet (seedRootToken is in-flight) and the table may be
        // absent during bootstrap, so swallow failures the same way the
        // per-operator path (below) does.
        touchLastUsed(hash).catch(() => {});
        return {
          tokenHash: hash,
          label: 'Root token',
          hashPrefix16: hash.slice(0, 16),
          role: 'admin',
        };
      }
    } catch {
      // timingSafeEqual can throw on length mismatch in edge cases
    }
  }

  // Try DDB lookup for per-operator tokens
  try {
    const tokenHash = hashToken(raw);
    const record = await lookupToken(tokenHash);
    if (record && record.active && !isExpired(record)) {
      touchLastUsed(tokenHash).catch(() => {});
      return {
        tokenHash,
        label: record.label,
        hashPrefix16: tokenHash.slice(0, 16),
        role: record.role,
        ...(record.expiresAt ? { expiresAt: record.expiresAt } : {}),
      };
    }
  } catch {
    // DDB table may not exist, IAM may not be configured, X-Ray context missing
  }

  return null;
}

/**
 * True if `hash` is the sha256 of the env root token (DASHBOARD_TOKEN). The root
 * token is env-authenticated and may have no row in the dashboard-tokens table,
 * so callers that re-validate a token by hash (e.g. the Jarvis voice handshake)
 * must treat it the way authenticateDashboardToken does — allow it, honoring only
 * an explicit inactive/expired DDB record — instead of failing closed on a
 * missing row. Recovery from an accidental revoke is rotating DASHBOARD_TOKEN.
 */
export function isRootTokenHash(hash: string): boolean {
  const envToken = process.env.DASHBOARD_TOKEN;
  if (!envToken || envToken === 'REPLACE_ME') return false;
  return createHash('sha256').update(envToken).digest('hex') === hash;
}

export function extractBearerToken(
  authHeader: string | undefined,
  queryToken?: string,
): string {
  if (authHeader) {
    return authHeader.replace(/^Bearer\s+/i, '');
  }
  return queryToken ?? '';
}

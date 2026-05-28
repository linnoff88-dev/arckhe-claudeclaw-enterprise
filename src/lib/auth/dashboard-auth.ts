import { timingSafeEqual, createHash } from 'node:crypto';
import {
  lookupToken,
  touchLastUsed,
  seedRootToken,
  hashToken,
  type TokenPrincipal,
} from '../state/tokens-repo.js';

let rootSeeded = false;

export type { TokenPrincipal };

export async function authenticateDashboardToken(
  raw: string,
): Promise<TokenPrincipal | null> {
  if (!raw) return null;

  // Seed the root env token on first auth attempt
  const envToken = process.env.DASHBOARD_TOKEN;
  if (!rootSeeded && envToken && envToken !== 'REPLACE_ME') {
    rootSeeded = true;
    void seedRootToken(envToken);
  }

  const tokenHash = hashToken(raw);

  // Try DDB lookup first (per-operator tokens)
  const record = await lookupToken(tokenHash).catch(() => null);
  if (record && record.active) {
    void touchLastUsed(tokenHash);
    return {
      tokenHash,
      label: record.label,
      hashPrefix16: tokenHash.slice(0, 16),
    };
  }

  // Fallback: compare against env token for backward compatibility
  // (handles the case where DDB table doesn't exist yet or seed hasn't run)
  if (envToken && envToken !== 'REPLACE_ME') {
    if (raw.length === envToken.length) {
      try {
        if (timingSafeEqual(Buffer.from(raw), Buffer.from(envToken))) {
          const hash = createHash('sha256').update(envToken).digest('hex');
          return {
            tokenHash: hash,
            label: 'Root token',
            hashPrefix16: hash.slice(0, 16),
          };
        }
      } catch {
        return null;
      }
    }
  }

  return null;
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

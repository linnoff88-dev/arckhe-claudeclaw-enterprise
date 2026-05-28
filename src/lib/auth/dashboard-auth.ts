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
        return {
          tokenHash: hash,
          label: 'Root token',
          hashPrefix16: hash.slice(0, 16),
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
    if (record && record.active) {
      touchLastUsed(tokenHash).catch(() => {});
      return {
        tokenHash,
        label: record.label,
        hashPrefix16: tokenHash.slice(0, 16),
      };
    }
  } catch {
    // DDB table may not exist, IAM may not be configured, X-Ray context missing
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

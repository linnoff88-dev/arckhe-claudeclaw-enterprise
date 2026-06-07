import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { TokenPrincipal } from '../../lib/auth/dashboard-auth.js';

/**
 * Cost router authorizes on the CAPABILITY, not the legacy role rank. A custom
 * profile that holds cost:read / cost:write is minted with a low role rank, so a
 * coarse ROLE_RANK >= operator gate would have denied it before the capability
 * check. These tests lock that reads need cost:read and /evaluate needs
 * cost:write, using the templated tiers (viewer lacks both; operator holds both).
 */

const { readCostSummary, readCostRisks, runCostWatchOnce, authenticateDashboardToken } = vi.hoisted(
  () => ({
    readCostSummary: vi.fn(async () => ({ available: true, monthToDateUsd: 1 })),
    readCostRisks: vi.fn(async () => ({ available: true, risks: [] })),
    runCostWatchOnce: vi.fn(async () => ({ ran: true })),
    authenticateDashboardToken: vi.fn(),
  }),
);

function principalFor(raw: string): TokenPrincipal | null {
  const role = raw.replace(/^Bearer\s+/i, '');
  if (role !== 'viewer' && role !== 'operator' && role !== 'admin') return null;
  return { tokenHash: `hash-${role}`, label: role, hashPrefix16: role, role };
}

vi.mock('../../lib/auth/dashboard-auth.js', async (importActual) => {
  const actual = await importActual<typeof import('../../lib/auth/dashboard-auth.js')>();
  return {
    ...actual,
    extractBearerToken: (h?: string) => (h ?? '').replace(/^Bearer\s+/i, ''),
    authenticateDashboardToken: (raw: string) => authenticateDashboardToken(raw),
  };
});

vi.mock('../../lib/aws/cost-reader.js', async (importActual) => {
  const actual = await importActual<typeof import('../../lib/aws/cost-reader.js')>();
  return { ...actual, readCostSummary, readCostRisks };
});

vi.mock('../../workers/cost-watch.js', () => ({ runCostWatchOnce }));
vi.mock('../../observability/logger.js', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
}));

import { buildCostRouter } from './cost.js';

function req(path: string, role: string, method: 'GET' | 'POST' = 'GET') {
  const app = new Hono();
  app.route('/api/cost', buildCostRouter());
  return app.request(`/api/cost${path}`, {
    method,
    headers: { Authorization: `Bearer ${role}` },
  });
}

beforeEach(() => {
  authenticateDashboardToken.mockReset().mockImplementation(async (raw: string) => principalFor(raw));
  runCostWatchOnce.mockReset().mockResolvedValue({ ran: true });
});

describe('cost router authorization', () => {
  it('denies a viewer the cost reads (needs cost:read)', async () => {
    const res = await req('/summary', 'viewer');
    expect(res.status).toBe(403);
    expect(((await res.json()) as { requiredCapability?: string }).requiredCapability).toBe('cost:read');
  });

  it('allows an operator the cost reads (holds cost:read)', async () => {
    expect((await req('/summary', 'operator')).status).toBe(200);
    expect((await req('/risks', 'operator')).status).toBe(200);
  });

  it('denies a viewer /evaluate and allows an operator (cost:write)', async () => {
    expect((await req('/evaluate', 'viewer', 'POST')).status).toBe(403);
    expect((await req('/evaluate', 'operator', 'POST')).status).toBe(200);
    expect(runCostWatchOnce).toHaveBeenCalled();
  });
});

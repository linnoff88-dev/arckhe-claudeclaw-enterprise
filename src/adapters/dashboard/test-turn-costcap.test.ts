import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import type { TokenPrincipal } from '../../lib/auth/dashboard-auth.js';

/**
 * The non-streaming /test-turn route must map a cost-cap enforcement refusal to
 * a clean 503 (cost_cap_exceeded / cost_cap_unverifiable), NOT the generic 500
 * turn_failed. runAgentTurn throws CostCapExceededError both when spend is over
 * the cap (real spendUsd) and when the strict spend read is indeterminate
 * (spendUsd = NaN, the fail-closed path); the route must distinguish them.
 */

const { authenticateDashboardToken, runAgentTurn } = vi.hoisted(() => ({
  authenticateDashboardToken: vi.fn(),
  runAgentTurn: vi.fn(),
}));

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

// Keep the REAL error classes (the route does instanceof checks); override only
// runAgentTurn so we can throw the enforcement error deterministically.
vi.mock('../../agent/agent-loop.js', async (importActual) => {
  const actual = await importActual<typeof import('../../agent/agent-loop.js')>();
  return { ...actual, runAgentTurn: (...args: unknown[]) => runAgentTurn(...args) };
});

// Plain text is not a slash command; keep runCommand a no-op so the route falls
// through to runAgentTurn.
vi.mock('../../agent/commands.js', () => ({ runCommand: async () => null }));

vi.mock('../../observability/logger.js', () => ({
  logger: { info: () => {}, warn: () => {}, error: () => {} },
  truncateForLog: (s: string) => s,
}));

import { buildDashboardRouter } from './handler.js';
import { CostCapExceededError } from '../../agent/agent-loop.js';

function post(text: string) {
  const app = new Hono();
  app.route('/api', buildDashboardRouter());
  return app.request('/api/test-turn', {
    method: 'POST',
    headers: { Authorization: 'Bearer admin', 'content-type': 'application/json' },
    body: JSON.stringify({ text, persistTurns: false }),
  });
}

const readJson = async (res: Response) => (await res.json()) as Record<string, unknown>;

beforeEach(() => {
  authenticateDashboardToken.mockReset().mockImplementation(async (raw: string) => principalFor(raw));
  runAgentTurn.mockReset();
});

describe('/test-turn cost-cap error mapping', () => {
  it('maps an over-cap CostCapExceededError to 503 cost_cap_exceeded with figures', async () => {
    runAgentTurn.mockRejectedValue(new CostCapExceededError(61.5, 50));
    const res = await post('hello');
    expect(res.status).toBe(503);
    expect(await readJson(res)).toMatchObject({ error: 'cost_cap_exceeded', spendUsd: 61.5, capUsd: 50 });
  });

  it('maps an INDETERMINATE strict block (NaN spend) to 503 cost_cap_unverifiable', async () => {
    runAgentTurn.mockRejectedValue(new CostCapExceededError(Number.NaN, 50));
    const res = await post('hello');
    expect(res.status).toBe(503);
    const json = await readJson(res);
    expect(json.error).toBe('cost_cap_unverifiable');
    // Must NOT leak a NaN figure or be misclassified as a 500 turn_failed.
    expect(json.error).not.toBe('turn_failed');
  });

  it('still returns 200 on a normal turn', async () => {
    runAgentTurn.mockResolvedValue({ text: 'hi', inputTokens: 1, outputTokens: 1, costUsd: 0, toolCallCount: 0 });
    const res = await post('hello');
    expect(res.status).toBe(200);
    expect(await readJson(res)).toMatchObject({ kind: 'agent_turn', text: 'hi' });
  });
});

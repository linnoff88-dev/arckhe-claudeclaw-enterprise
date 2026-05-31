import { describe, it, expect } from 'vitest';
import { executeQueryTool } from './jarvis.js';
import type { TokenPrincipal } from '../../lib/auth/dashboard-auth.js';

const viewer: TokenPrincipal = { tokenHash: 'h', label: 'V', hashPrefix16: 'h', role: 'viewer' };

/**
 * The blocked paths return at the authorizeRead guard BEFORE any repo/DDB call,
 * so they are deterministic without infra. The happy paths (which hit DDB) are
 * exercised by jarvis.integration.test.ts under LocalStack.
 */
describe('executeQueryTool — authorizeRead gating (H3)', () => {
  it('blocks a viewer from the operator-only audit resource', async () => {
    const r = await executeQueryTool(viewer, 'audit', {});
    expect(r).toEqual({ ok: false, code: 'RESOURCE_FORBIDDEN', param: undefined });
  });

  it('rejects an excluded resource (tokens) as unknown', async () => {
    const r = await executeQueryTool(viewer, 'tokens', {});
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe('UNKNOWN_RESOURCE');
  });

  it('requires chatId for memories', async () => {
    const r = await executeQueryTool(viewer, 'memories', {});
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.code).toBe('PARAM_REQUIRED');
      expect(r.param).toBe('chatId');
    }
  });
});

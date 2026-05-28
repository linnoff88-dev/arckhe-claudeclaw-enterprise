import { Hono } from 'hono';
import {
  getCurrentPanicState,
  tryAcquirePanic,
  releasePanic,
  forceReleasePanic,
} from '../../lib/state/panic-state-repo.js';
import { authenticateDashboardToken, extractBearerToken } from '../../lib/auth/dashboard-auth.js';

export function buildPanicRouter(): Hono {
  const router = new Hono();

  router.use('*', async (c, next) => {
    const raw = extractBearerToken(c.req.header('authorization'));
    const principal = await authenticateDashboardToken(raw);
    if (!principal) return c.json({ error: 'unauthorized' }, 401);
    // Panic acquire/restore/force-release is a security-critical control.
    if (principal.role !== 'admin') {
      return c.json({ error: 'forbidden', requiredRole: 'admin', yourRole: principal.role }, 403);
    }
    await next();
  });

  router.get('/', async (c) => {
    const state = await getCurrentPanicState();
    return c.json(state);
  });

  router.post('/', async (c) => {
    const body = await c.req.json<{ reason?: string; triggeredBy?: string }>();
    const reason = body.reason ?? 'manual trigger';
    const triggeredBy = body.triggeredBy ?? 'dashboard';
    const result = await tryAcquirePanic(reason, triggeredBy);
    if (!result.acquired) {
      return c.json({ error: 'panic already active', state: result.state }, 409);
    }
    return c.json(result.state);
  });

  router.post('/restore', async (c) => {
    const body = await c.req.json<{ generation?: number; releasedBy?: string }>();
    if (body.generation == null) {
      return c.json({ error: 'generation required' }, 400);
    }
    try {
      const state = await releasePanic(body.generation, body.releasedBy ?? 'dashboard');
      return c.json(state);
    } catch (err) {
      return c.json(
        { error: err instanceof Error ? err.message : String(err) },
        409,
      );
    }
  });

  router.post('/force-release', async (c) => {
    const body = await c.req.json<{ releasedBy?: string }>().catch(() => ({}));
    const state = await forceReleasePanic((body as { releasedBy?: string }).releasedBy ?? 'dashboard');
    return c.json(state);
  });

  return router;
}

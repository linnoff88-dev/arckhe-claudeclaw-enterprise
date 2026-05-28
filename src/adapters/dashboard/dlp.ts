import { Hono } from 'hono';
import { scanForExfil, getActivePatterns } from '../../lib/safety/exfil-guard.js';
import { authenticateDashboardToken, extractBearerToken } from '../../lib/auth/dashboard-auth.js';

export function buildDlpRouter(): Hono {
  const router = new Hono();

  router.use('*', async (c, next) => {
    const raw = extractBearerToken(c.req.header('authorization'));
    const principal = await authenticateDashboardToken(raw);
    if (!principal) return c.json({ error: 'unauthorized' }, 401);
    // DLP/exfil pattern inspection is admin-only.
    if (principal.role !== 'admin') {
      return c.json({ error: 'forbidden', requiredRole: 'admin', yourRole: principal.role }, 403);
    }
    await next();
  });

  router.post('/test', async (c) => {
    const body = await c.req.json<{ text?: string }>();
    if (!body.text) return c.json({ error: 'text required' }, 400);
    const result = await scanForExfil(body.text);
    return c.json(result);
  });

  router.get('/patterns', (c) => {
    return c.json({ patterns: getActivePatterns() });
  });

  router.post('/validate', async (c) => {
    const body = await c.req.json<{ regex?: string }>();
    if (!body.regex) return c.json({ error: 'regex required' }, 400);
    try {
      new RegExp(body.regex);
      return c.json({ valid: true });
    } catch (err) {
      return c.json({ valid: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  return router;
}

import { Hono } from 'hono';
import { scanForExfil, getActivePatterns } from '../../lib/safety/exfil-guard.js';

export function buildDlpRouter(): Hono {
  const router = new Hono();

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

/**
 * Serves the Mission Control SPA from src/adapters/dashboard/public/.
 *
 * Two files only: index.html + app.js. Loaded synchronously from disk
 * the first time each route is hit, then cached in memory for the
 * lifetime of the process. No build step.
 *
 * Auth is intentionally NOT enforced here — the SPA is just static
 * HTML/JS. All real data flows through /api/* which already enforces
 * the bearer-token check.
 */

import { Hono } from 'hono';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { logger } from '../../observability/logger.js';

const here = dirname(fileURLToPath(import.meta.url));
// In `dist/adapters/dashboard/` the Dockerfile copies `public/` here.
// During `npm run dev` (tsx) we run from `src/adapters/dashboard/` and
// the files live in the same spot. If neither exists we fall back to
// the source tree at repo root so tests pass.
const CANDIDATE_DIRS = [
  join(here, 'public'),
  join(here, '..', '..', '..', 'src', 'adapters', 'dashboard', 'public'),
];

const cache = new Map<string, { body: string; contentType: string }>();

async function loadAsset(
  name: string,
  contentType: string,
): Promise<{ body: string; contentType: string }> {
  const cached = cache.get(name);
  if (cached) return cached;
  for (const dir of CANDIDATE_DIRS) {
    try {
      const body = await readFile(join(dir, name), 'utf8');
      const entry = { body, contentType };
      cache.set(name, entry);
      return entry;
    } catch {
      // try next candidate
    }
  }
  logger.warn({ name }, 'dashboard SPA asset missing from all candidate dirs');
  return {
    body: `not found: ${name}`,
    contentType: 'text/plain; charset=utf-8',
  };
}

export function buildDashboardSpaRouter(): Hono {
  const router = new Hono();

  const indexHandler = async (c: { body: (body: string, status: number, headers: Record<string, string>) => Response }) => {
    const { body, contentType } = await loadAsset(
      'index.html',
      'text/html; charset=utf-8',
    );
    return c.body(body, 200, { 'Content-Type': contentType });
  };
  router.get('/', indexHandler);
  router.get('', indexHandler);
  router.get('/app.js', async (c) => {
    const { body, contentType } = await loadAsset(
      'app.js',
      'application/javascript; charset=utf-8',
    );
    return c.body(body, 200, { 'Content-Type': contentType });
  });
  router.get('/style.css', async (c) => {
    const { body, contentType } = await loadAsset(
      'style.css',
      'text/css; charset=utf-8',
    );
    return c.body(body, 200, { 'Content-Type': contentType });
  });
  router.get('/warroom', async (c) => {
    const { body, contentType } = await loadAsset(
      'warroom.html',
      'text/html; charset=utf-8',
    );
    return c.body(body, 200, { 'Content-Type': contentType });
  });
  router.get('/healthz', (c) => c.text('ok'));

  return router;
}

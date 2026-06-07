/**
 * Tier B read-only AWS cost router. Mounted at /api/cost (see src/server.ts).
 *
 *   GET /summary  month-to-date spend, by-service breakdown, ~30-day daily
 *                 trend, last-month total, and a straight-line projection.
 *   GET /risks    waste scan: idle/duplicate NAT, redundant VPC endpoints,
 *                 unattached EIPs, orphaned EBS, surplus load balancers, each
 *                 with an approximate recoverable amount.
 *
 * Reads are operator+ (same bar as the cost cap). There are NO write paths.
 * Both readers fail soft: a denied API returns `available: false` with a
 * note, never a 500.
 *
 * Both responses are cached in-process. Cost Explorer bills ~$0.01 per call
 * and its data only settles daily, so re-querying on every page load would be
 * pure waste on a tool whose entire point is to stop waste. The cache is
 * per-task; a fresh task (deploy/scale) simply repopulates it on first hit.
 */

import { Hono } from 'hono';
import {
  authenticateDashboardToken,
  extractBearerToken,
  type TokenPrincipal,
} from '../../lib/auth/dashboard-auth.js';
import { principalHasRouteCapability } from '../../lib/auth/route-capability.js';
import { logger } from '../../observability/logger.js';
import {
  readCostSummary,
  readCostRisks,
  type CostSummary,
  type CostRisksResult,
} from '../../lib/aws/cost-reader.js';
import { runCostWatchOnce } from '../../workers/cost-watch.js';

type CostEnv = { Variables: { principal: TokenPrincipal } };

const SUMMARY_TTL_MS = 60 * 60 * 1000; // 1h: CE settles ~daily
const RISKS_TTL_MS = 30 * 60 * 1000; // 30m: resource topology changes slowly

let summaryCache: { at: number; data: CostSummary } | null = null;
let risksCache: { at: number; data: CostRisksResult } | null = null;

async function cachedSummary(): Promise<CostSummary> {
  if (summaryCache && Date.now() - summaryCache.at < SUMMARY_TTL_MS) return summaryCache.data;
  const data = await readCostSummary();
  // Only cache a successful read so a transient denial doesn't pin an empty
  // payload for an hour.
  if (data.available) summaryCache = { at: Date.now(), data };
  return data;
}

async function cachedRisks(): Promise<CostRisksResult> {
  if (risksCache && Date.now() - risksCache.at < RISKS_TTL_MS) return risksCache.data;
  const data = await readCostRisks();
  if (data.available) risksCache = { at: Date.now(), data };
  return data;
}

export function buildCostRouter(): Hono<CostEnv> {
  const router = new Hono<CostEnv>();

  // Authenticate every request. Authorization is per-route on the CAPABILITY,
  // not the legacy role rank: a custom profile that holds cost:read / cost:write
  // is minted with a low role rank, so a coarse ROLE_RANK >= operator gate here
  // would deny it before the capability check ran. Reads gate on cost:read,
  // /evaluate gates on cost:write (both held by the templated operator tier).
  router.use('*', async (c, next) => {
    const raw = extractBearerToken(c.req.header('authorization'));
    const principal = await authenticateDashboardToken(raw);
    if (!principal) return c.json({ error: 'unauthorized' }, 401);
    c.set('principal', principal);
    await next();
  });

  router.get('/summary', async (c) => {
    if (!(await principalHasRouteCapability(c.get('principal'), 'cost:read'))) {
      return c.json({ error: 'forbidden', requiredCapability: 'cost:read' }, 403);
    }
    try {
      return c.json(await cachedSummary());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ errMessage: msg }, 'cost/summary failed');
      return c.json({ error: 'cost summary unavailable' }, 502);
    }
  });

  router.get('/risks', async (c) => {
    if (!(await principalHasRouteCapability(c.get('principal'), 'cost:read'))) {
      return c.json({ error: 'forbidden', requiredCapability: 'cost:read' }, 403);
    }
    try {
      return c.json(await cachedRisks());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ errMessage: msg }, 'cost/risks failed');
      return c.json({ error: 'cost risks unavailable' }, 502);
    }
  });

  // Run the cost-watch evaluator on demand and (if thresholds are breached)
  // publish the alert now. "Run check now" is a cost control, so it is gated on
  // the cost:write capability (operator-tier) — a product-approved loosen from
  // the prior admin-only role gate. Mirrors the warroom capability +
  // custom-profile resolution (env break-glass / owner token always passes).
  // Bypasses the enabled flag + once-a-day guard so it's useful for testing.
  router.post('/evaluate', async (c) => {
    const principal = c.get('principal');
    if (!(await principalHasRouteCapability(principal, 'cost:write'))) {
      return c.json({ error: 'forbidden', requiredCapability: 'cost:write' }, 403);
    }
    try {
      const result = await runCostWatchOnce({ force: true });
      return c.json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn({ errMessage: msg }, 'cost/evaluate failed');
      return c.json({ error: 'evaluate failed' }, 502);
    }
  });

  return router;
}

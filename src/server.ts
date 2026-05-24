/**
 * Hono HTTP server. Mounts:
 *   - GET  /health    liveness, always 200 if the process is up
 *   - GET  /ready     readiness, 200 only when configured to serve traffic
 *   - GET  /          minimal banner for sanity checks during deploy
 *
 * Surface routes (/slack/*, /tg/*, /api/*) are added in later sessions
 * when the adapters and dashboard handlers land.
 */

import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { logger } from './observability/logger.js';
import { type Env, isReadyForTraffic } from './config/env.js';
import { buildTelegramRouter } from './adapters/telegram/handler.js';
import { buildSlackRouter } from './adapters/slack/handler.js';
import { buildDashboardRouter } from './adapters/dashboard/handler.js';
import { buildDashboardSpaRouter } from './adapters/dashboard/spa.js';
import { buildStatusRouter } from './adapters/status/handler.js';
// Side-effect imports: register tools into the global ToolRegistry.
// Imported here (not inside registry.ts) to avoid the circular-init
// issue where `tools` was undefined under ESM hoisting.
import './lib/tools/builtin-tools.js';
import './lib/tools/memory-tools.js';
import './lib/tools/schedule-tools.js';
import './lib/tools/agent-tools.js';
import './lib/tools/vector-tools.js';
import './lib/tools/dynamodb-tools.js';
import './lib/tools/mission-tools.js';
import './lib/tools/nova-canvas-tools.js';
import './lib/tools/email-tools.js';
import './lib/tools/web-search-tools.js';
import './lib/tools/privacy-tools.js';
import './lib/tools/document-generation-tools.js';
import './lib/tools/identity-tools.js';

export function buildApp(env: Env): Hono {
  const app = new Hono();

  // Security headers (X-Frame-Options, Referrer-Policy, etc.) on every
  // response. Token-in-URL auth was moved to header-based in the plan,
  // but defense-in-depth here keeps headers tight even on /health.
  app.use('*', secureHeaders());

  app.route('/tg', buildTelegramRouter());
  app.route('/slack', buildSlackRouter());
  app.route('/api', buildDashboardRouter());
  app.route('/dashboard', buildDashboardSpaRouter());
  // D5: public status page. Mounted before /health so the route order
  // remains: webhooks → API → dashboard → status → health → ready.
  app.route('/status', buildStatusRouter());
  // Hono only matches the sub-router's '' path at /dashboard exactly;
  // a trailing-slash request hits the parent. Redirect it back so both
  // shapes serve the SPA shell.
  app.get('/dashboard/', (c) => c.redirect('/dashboard', 301));

  app.get('/health', (c) =>
    c.json({
      status: 'ok',
      uptime: process.uptime(),
      time: new Date().toISOString(),
    }),
  );

  app.get('/ready', (c) => {
    const ready = isReadyForTraffic(env);
    return c.json(
      {
        status: ready ? 'ready' : 'not_ready',
        bedrock: Boolean(env.BEDROCK_DEFAULT_MODEL ?? env.BEDROCK_SONNET_MODEL),
        slack: Boolean(env.SLACK_BOT_TOKEN),
        telegram: Boolean(env.TELEGRAM_TOKENS_JSON),
      },
      ready ? 200 : 503,
    );
  });

  app.get('/', (c) =>
    c.text(
      [
        'ClaudeClaw Enterprise',
        `env: ${env.NODE_ENV}`,
        `region: ${env.AWS_REGION}`,
        'See /health and /ready for status.',
      ].join('\n'),
    ),
  );

  // Surface routes (added in later sessions):
  //   app.route('/slack', slackAdapter);
  //   app.route('/tg', telegramAdapter);
  //   app.route('/api', dashboardApi);

  app.onError((err, c) => {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, 'unhandled error');
    return c.json({ error: 'internal_error' }, 500);
  });

  app.notFound((c) => c.json({ error: 'not_found', path: c.req.path }, 404));

  return app;
}

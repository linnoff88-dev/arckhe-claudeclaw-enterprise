/**
 * Orchestrator entry point.
 *
 * Boot sequence (session 1 scope):
 *   1. Load and validate env via zod
 *   2. Initialize logger
 *   3. Build Hono app
 *   4. Start HTTP server on PORT
 *   5. Wire SIGTERM/SIGINT for graceful shutdown
 *
 * Future sessions add: Secrets Manager fetch, DDB client init, Bedrock
 * client init, S3 config cache warm, SQS invalidation poller, agent
 * picker, Bedrock loop. The boot path stays linear; each new subsystem
 * gets its own initializer called from here.
 */

import { serve } from '@hono/node-server';
import { buildApp } from './server.js';
import { loadEnv } from './config/env.js';
import { logger } from './observability/logger.js';
import { startScheduler, stopScheduler } from './agent/scheduler.js';
import { startCanary, stopCanary } from './agent/canary.js';
import { initXray } from './lib/observability/xray.js';

// Sanity check: the build target uses NodeNext, every relative import in src/
// must end with `.js`. CI catches missing extensions via `npx tsc --noEmit`.

async function main(): Promise<void> {
  const env = loadEnv();
  // Init X-Ray before any AWS SDK client is created; the SDK wrappers
  // are no-ops when CCE_XRAY_ENABLED is unset.
  initXray();
  logger.info(
    {
      region: env.AWS_REGION,
      port: env.PORT,
      logLevel: env.LOG_LEVEL,
    },
    'starting orchestrator',
  );

  const app = buildApp(env);
  const server = serve({
    fetch: app.fetch,
    port: env.PORT,
    hostname: '0.0.0.0',
  });
  logger.info({ port: env.PORT }, 'listening');

  // Background tickers. The scheduler polls scheduled_tasks every
  // CCE_SCHEDULER_TICK_SEC and fires due tasks through the agent loop.
  startScheduler();
  // Synthetic canary fires /api/test-turn against ourselves every 5 min
  // when CCE_CANARY_ENABLED=1. Records canary_fired audit row.
  startCanary();

  // Graceful shutdown
  const shutdown = (signal: string): void => {
    logger.info({ signal }, 'shutdown requested, draining');
    stopScheduler();
    stopCanary();
    server.close((err) => {
      if (err) {
        logger.error({ err: err.message }, 'shutdown error');
        process.exit(1);
      }
      logger.info('shutdown complete');
      process.exit(0);
    });
    // Fargate gives 30s between SIGTERM and SIGKILL by default
    setTimeout(() => {
      logger.warn('graceful drain timed out, forcing exit');
      process.exit(1);
    }, 28_000).unref();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  process.on('uncaughtException', (err) => {
    logger.fatal({ err: err.message, stack: err.stack }, 'uncaught exception');
    process.exit(1);
  });
  process.on('unhandledRejection', (reason) => {
    logger.fatal({ reason: String(reason) }, 'unhandled promise rejection');
    process.exit(1);
  });
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error('fatal during boot:', err);
  process.exit(1);
});

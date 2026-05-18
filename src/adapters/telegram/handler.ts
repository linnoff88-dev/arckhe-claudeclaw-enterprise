/**
 * Telegram webhook route handler.
 *
 * Mounted at `/tg/:agentId/webhook` from `src/server.ts`. Per-agent
 * routing: the path segment determines which agent (and which bot token)
 * services the request. Webhook secret is verified via the
 * `X-Telegram-Bot-Api-Secret-Token` header.
 *
 * Current behavior (session 4 echo phase):
 *   1. Verify secret token
 *   2. Parse update; ack 200 immediately for unsupported update types
 *   3. For text messages, send back a stamped echo so we can verify the
 *      round-trip end-to-end before plugging in Bedrock
 *
 * Future (session 4+): replace echo with agent loop → Bedrock Converse.
 */

import { Hono } from 'hono';
import { logger, truncateForLog } from '../../observability/logger.js';
import { parseUpdate } from './parse.js';
import { sendMessage, knownAgents } from './send.js';
import type { TelegramUpdate } from './types.js';

const VERSION_STAMP = 'cce-orchestrator/0.1.0';

export function buildTelegramRouter(): Hono {
  const router = new Hono();

  router.get('/agents', (c) =>
    c.json({ agents: knownAgents() }),
  );

  router.post('/:agentId/webhook', async (c) => {
    const agentId = c.req.param('agentId');
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    const providedSecret = c.req.header('x-telegram-bot-api-secret-token');

    if (expectedSecret && providedSecret !== expectedSecret) {
      logger.warn({ agentId }, 'telegram webhook secret mismatch');
      return c.json({ error: 'unauthorized' }, 401);
    }

    const update = await c.req.json<TelegramUpdate>().catch(() => null);
    if (!update) {
      return c.json({ error: 'invalid_json' }, 400);
    }

    const msg = parseUpdate(agentId, update);
    if (!msg) {
      logger.debug({ agentId, updateId: update.update_id }, 'unhandled update type, acking');
      return c.json({ ok: true, handled: false });
    }

    logger.info(
      {
        agentId,
        chatId: msg.chatId,
        userId: msg.userId,
        text: truncateForLog(msg.text, 80),
      },
      'telegram message received',
    );

    // Ack first, send reply async. Telegram retries if it doesn't get
    // a 200 within ~60 seconds, but it's cleanest to ack immediately.
    sendEchoReply(msg.agentId, msg.chatId, msg.text, Number(msg.messageId)).catch((err) => {
      logger.error(
        { err: err instanceof Error ? err.message : String(err) },
        'echo reply failed',
      );
    });

    return c.json({ ok: true, handled: true });
  });

  return router;
}

async function sendEchoReply(
  agentId: string,
  chatId: string,
  text: string,
  replyTo: number,
): Promise<void> {
  // Stamped echo so we can confirm the round-trip and which build is live.
  const body = [
    `[${VERSION_STAMP}]`,
    `agent: ${agentId}`,
    `echo: ${text}`,
    '',
    '(Bedrock loop ships in session 4; this confirms the round trip.)',
  ].join('\n');
  const result = await sendMessage(agentId, chatId, body, { replyToMessageId: replyTo });
  if (!result.ok) {
    logger.warn({ agentId, chatId, err: result.error }, 'echo reply not sent');
  }
}

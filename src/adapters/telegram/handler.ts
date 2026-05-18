/**
 * Telegram webhook route handler.
 *
 * Mounted at `/tg/:agentId/webhook`. Per-agent routing: the path
 * segment determines which agent (and which bot token) services the
 * request. Webhook secret is verified via the
 * `X-Telegram-Bot-Api-Secret-Token` header.
 *
 * Flow:
 *   1. Verify secret token (401 on mismatch)
 *   2. Parse update; ack 200 immediately for unsupported update types
 *   3. For text messages: kick off the agent loop, send a typing
 *      indicator, then post the reply back as a quote-reply
 *
 * Tool dispatch, memory, hive_mind injection all ship in subsequent
 * sessions. This handler is the minimum viable end-to-end loop.
 */

import { Hono } from 'hono';
import { logger, truncateForLog } from '../../observability/logger.js';
import { parseUpdate } from './parse.js';
import { sendMessage, sendChatAction, knownAgents } from './send.js';
import type { TelegramUpdate } from './types.js';
import { runAgentTurn } from '../../agent/agent-loop.js';

export function buildTelegramRouter(): Hono {
  const router = new Hono();

  router.get('/agents', (c) => c.json({ agents: knownAgents() }));

  router.post('/:agentId/webhook', async (c) => {
    const agentId = c.req.param('agentId');
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    const providedSecret = c.req.header('x-telegram-bot-api-secret-token');

    if (expectedSecret && expectedSecret !== 'REPLACE_ME' && providedSecret !== expectedSecret) {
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
    // a 200 within ~60 seconds; processing typically takes 2-5s.
    void handleAgentReply(msg.agentId, msg.chatId, msg.text, Number(msg.messageId));

    return c.json({ ok: true, handled: true });
  });

  return router;
}

async function handleAgentReply(
  agentId: string,
  chatId: string,
  userText: string,
  replyTo: number,
): Promise<void> {
  // Slash commands get echoed (cheap) instead of paying Bedrock for them.
  if (userText.startsWith('/')) {
    const cmd = userText.split(/\s+/)[0];
    await sendMessage(
      agentId,
      chatId,
      `${cmd} acknowledged. Slash commands will route to handlers in a later session. Send any message to talk to me.`,
      { replyToMessageId: replyTo },
    );
    return;
  }

  // Show typing indicator while Bedrock thinks
  void sendChatAction(agentId, chatId, 'typing');
  const typingInterval = setInterval(() => {
    void sendChatAction(agentId, chatId, 'typing');
  }, 4_000);

  try {
    const result = await runAgentTurn({ agentId, userText });
    clearInterval(typingInterval);
    const send = await sendMessage(agentId, chatId, result.text, {
      replyToMessageId: replyTo,
    });
    if (!send.ok) {
      logger.warn({ agentId, chatId, err: send.error }, 'reply not sent');
    }
  } catch (err) {
    clearInterval(typingInterval);
    const msg = err instanceof Error ? err.message : String(err);
    logger.error(
      { agentId, chatId, errMessage: msg },
      'agent turn failed',
    );
    await sendMessage(
      agentId,
      chatId,
      `Something went wrong while I was thinking. ${msg.slice(0, 200)}`,
      { replyToMessageId: replyTo },
    );
  }
}

/**
 * Telegram webhook route handler.
 *
 * Flow:
 *   1. Verify secret token
 *   2. Parse update (drop bot_message + non-text)
 *   3. Slash-command router runs first (handles /newchat, /model, etc.)
 *   4. Picker selects which agent should respond
 *   5. Load session history from DDB
 *   6. Stream the response via ConverseStream, editing the placeholder
 *      Telegram message every ~1.5s with the cumulative text
 *   7. Append both turns to the session
 *   8. Optional dev-mode status footer
 */

import { Hono } from 'hono';
import { logger, truncateForLog } from '../../observability/logger.js';
import { parseUpdate } from './parse.js';
import {
  sendMessage,
  sendChatAction,
  editMessage,
  knownAgents,
} from './send.js';
import type { TelegramUpdate } from './types.js';
import { runAgentTurn } from '../../agent/agent-loop.js';
import { runCommand } from '../../agent/commands.js';
import { pickAgent } from '../../agent/picker.js';
import { appendTurns, getSession } from '../../lib/state/sessions-repo.js';
import { loadAgent } from '../../lib/config/agent-loader.js';

const SHOW_FOOTER = process.env.CCE_SHOW_FOOTER === '1';

export function buildTelegramRouter(): Hono {
  const router = new Hono();

  router.get('/agents', (c) => c.json({ agents: knownAgents() }));

  router.post('/:agentId/webhook', async (c) => {
    const botAgentId = c.req.param('agentId');
    const expectedSecret = process.env.TELEGRAM_WEBHOOK_SECRET;
    const providedSecret = c.req.header('x-telegram-bot-api-secret-token');

    if (
      expectedSecret &&
      expectedSecret !== 'REPLACE_ME' &&
      providedSecret !== expectedSecret
    ) {
      logger.warn({ botAgentId }, 'telegram webhook secret mismatch');
      return c.json({ error: 'unauthorized' }, 401);
    }

    const update = await c.req.json<TelegramUpdate>().catch(() => null);
    if (!update) return c.json({ error: 'invalid_json' }, 400);

    const msg = parseUpdate(botAgentId, update);
    if (!msg) {
      return c.json({ ok: true, handled: false });
    }

    logger.info(
      {
        botAgentId,
        chatId: msg.chatId,
        userId: msg.userId,
        text: truncateForLog(msg.text, 80),
      },
      'telegram message received',
    );

    // Ack first, process async. Telegram retries on non-200 within ~60s.
    void handleMessage(botAgentId, msg.chatId, msg.text, Number(msg.messageId));
    return c.json({ ok: true, handled: true });
  });

  return router;
}

async function handleMessage(
  botAgentId: string,
  chatId: string,
  rawText: string,
  replyTo: number,
): Promise<void> {
  // Determine sticky agent from previous turns (use main's session as the
  // sticky source — we don't have multi-agent sessions yet)
  const sticky = (await getSession('main', chatId))?.turns.length ? 'main' : undefined;
  const picked = pickAgent(rawText, sticky);
  const targetAgentId = picked.agentId;
  let userText = picked.cleanText || rawText;

  // Slash command router (runs on the cleaned text against the target agent)
  const cmd = await runCommand(targetAgentId, chatId, userText);
  if (cmd) {
    if (cmd.forwardedAgentId && cmd.forwardedText) {
      // /agent <id> <msg> — recurse with the forwarded agent
      return handleMessage(botAgentId, chatId, `/${cmd.forwardedAgentId} ${cmd.forwardedText}`, replyTo);
    }
    if (cmd.reply) {
      await sendMessage(botAgentId, chatId, cmd.reply, { replyToMessageId: replyTo });
    }
    return;
  }

  // Streaming setup: post a placeholder, then edit it as text streams in.
  void sendChatAction(botAgentId, chatId, 'typing');
  const placeholder = await sendMessage(botAgentId, chatId, '…', {
    replyToMessageId: replyTo,
  });
  if (!placeholder.ok || !placeholder.messageId) {
    logger.error({ chatId }, 'placeholder send failed; aborting turn');
    return;
  }
  const placeholderId = placeholder.messageId;

  // Per-chat agent config + model override
  const session = await getSession(targetAgentId, chatId);
  const modelOverride = session?.modelOverride;
  const history = session?.turns ?? [];
  const agent = await loadAgent(targetAgentId);

  // Throttle edits so Telegram doesn't 429
  let lastEditAt = 0;
  let lastSent = '';
  const onChunk = (text: string): void => {
    const now = Date.now();
    if (now - lastEditAt < 1_400) return; // ~1.4s throttle
    if (text === lastSent) return;
    lastSent = text;
    lastEditAt = now;
    const visible = decorateForStream(text, agent.personaPrefix);
    void editMessage(botAgentId, chatId, placeholderId, visible);
    void sendChatAction(botAgentId, chatId, 'typing');
  };

  try {
    const result = await runAgentTurn({
      agentId: targetAgentId,
      chatId,
      userText,
      history,
      modelOverride,
      onChunk,
    });

    // Final edit (full text + optional footer + persona)
    const footer = SHOW_FOOTER
      ? `\n\n_${result.modelId.split('.').pop()} · ${Math.round(result.latencyMs)}ms · $${result.costUsd.toFixed(4)}${result.toolCallCount > 0 ? ` · ${result.toolCallCount} tool` : ''}_`
      : '';
    const finalText = decorateForStream(result.text, agent.personaPrefix) + footer;
    await editMessage(botAgentId, chatId, placeholderId, finalText);

    // Persist turns
    const now = Math.floor(Date.now() / 1000);
    await appendTurns(targetAgentId, chatId, [
      { role: 'user', text: userText, ts: now },
      { role: 'assistant', text: result.text, ts: now },
    ]);
  } catch (err) {
    const errMessage = err instanceof Error ? err.message : String(err);
    logger.error({ chatId, agentId: targetAgentId, errMessage }, 'agent turn failed');
    await editMessage(
      botAgentId,
      chatId,
      placeholderId,
      `Something went wrong: ${errMessage.slice(0, 300)}`,
    );
  }
}

function decorateForStream(text: string, personaPrefix?: string): string {
  if (!text) return '…';
  return personaPrefix ? `${personaPrefix}\n${text}` : text;
}

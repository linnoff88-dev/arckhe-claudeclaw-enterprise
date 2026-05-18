/**
 * Parse a Telegram Update object into our normalized IncomingMessage.
 *
 * Returns null for updates we don't yet handle (callback_query, edits, etc.)
 * so the route handler can ack 200 without processing them.
 */

import type { TelegramUpdate, IncomingMessage } from './types.js';

export function parseUpdate(
  agentId: string,
  update: TelegramUpdate,
): IncomingMessage | null {
  const msg = update.message;
  if (!msg) return null;
  // Bots talking to bots = feedback loop. Drop.
  if (msg.from?.is_bot) return null;
  const text = msg.text ?? msg.caption ?? '';
  if (!text) return null;

  return {
    surface: 'telegram',
    agentId,
    chatId: String(msg.chat.id),
    userId: msg.from ? String(msg.from.id) : 'unknown',
    messageId: String(msg.message_id),
    text,
    receivedAt: new Date(msg.date * 1000).toISOString(),
  };
}

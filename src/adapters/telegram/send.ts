/**
 * Telegram sendMessage wrapper.
 *
 * Tokens are loaded from the `TELEGRAM_TOKENS_JSON` env var, which is a
 * JSON map of agent id to bot token (populated by the deploy script from
 * Secrets Manager). Each agent has its own bot identity.
 */

import { logger, truncateForLog } from '../../observability/logger.js';

interface TokenMap {
  [agentId: string]: string;
}

let cachedTokens: TokenMap | null = null;

function loadTokens(): TokenMap {
  if (cachedTokens) return cachedTokens;
  const raw = process.env.TELEGRAM_TOKENS_JSON ?? '';
  if (!raw) {
    cachedTokens = {};
    return cachedTokens;
  }
  try {
    cachedTokens = JSON.parse(raw) as TokenMap;
  } catch (err) {
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      'failed to parse TELEGRAM_TOKENS_JSON',
    );
    cachedTokens = {};
  }
  return cachedTokens;
}

export function getBotToken(agentId: string): string | undefined {
  const tokens = loadTokens();
  return tokens[agentId];
}

export function knownAgents(): string[] {
  return Object.keys(loadTokens());
}

/**
 * Send a chat action ("typing", "upload_document", etc.) to give the
 * user feedback while the bot is thinking. Telegram shows it for ~5s
 * or until the next message goes out, whichever is sooner.
 */
export async function sendChatAction(
  agentId: string,
  chatId: string | number,
  action: 'typing' | 'upload_photo' | 'upload_document' = 'typing',
): Promise<void> {
  const token = getBotToken(agentId);
  if (!token) return;
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendChatAction`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, action }),
    });
  } catch {
    // fire-and-forget; never let typing indicator failure block a reply
  }
}

export async function sendMessage(
  agentId: string,
  chatId: string | number,
  text: string,
  options: {
    replyToMessageId?: number;
    parseMode?: 'MarkdownV2' | 'HTML';
  } = {},
): Promise<{ ok: boolean; error?: string }> {
  const token = getBotToken(agentId);
  if (!token) {
    return { ok: false, error: `no Telegram token for agent '${agentId}'` };
  }
  const body: Record<string, unknown> = { chat_id: chatId, text };
  if (options.replyToMessageId) body.reply_to_message_id = options.replyToMessageId;
  if (options.parseMode) body.parse_mode = options.parseMode;

  try {
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!r.ok) {
      const errBody = await r.text();
      logger.warn(
        { agentId, chatId, status: r.status, body: truncateForLog(errBody, 200) },
        'telegram sendMessage failed',
      );
      return { ok: false, error: `HTTP ${r.status}` };
    }
    return { ok: true };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ agentId, chatId, err: msg }, 'telegram sendMessage threw');
    return { ok: false, error: msg };
  }
}

/** Test-only: reset the token cache so unit tests can mutate env between cases. */
export function resetTokenCache(): void {
  cachedTokens = null;
}

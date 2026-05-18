/**
 * Shared types for the Telegram adapter.
 *
 * The full Telegram Bot API is large; we only model the fields the
 * orchestrator currently uses. Add fields as features land.
 */

export interface TelegramUser {
  id: number;
  is_bot: boolean;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
}

export interface TelegramChat {
  id: number;
  type: 'private' | 'group' | 'supergroup' | 'channel';
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramMessage {
  message_id: number;
  date: number;
  chat: TelegramChat;
  from?: TelegramUser;
  text?: string;
  caption?: string;
  reply_to_message?: TelegramMessage;
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
  edited_message?: TelegramMessage;
  callback_query?: unknown;
}

/**
 * Normalized inbound message handed off to the orchestrator core
 * regardless of surface (Slack, Telegram, etc.).
 */
export interface IncomingMessage {
  surface: 'telegram';
  agentId: string;
  chatId: string;
  userId: string;
  messageId: string;
  text: string;
  receivedAt: string; // ISO 8601
}

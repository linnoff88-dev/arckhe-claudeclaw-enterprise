/**
 * Cross-surface owner aliasing (C3).
 *
 * Maps a specific Telegram chat ID or Slack user ID to a single synthetic
 * `owner:<label>` chatId so the same person's interactions across both
 * surfaces share one memory namespace.
 *
 * Configured via three env vars; no runtime state.
 *   CCE_OWNER_TELEGRAM_CHATS  CSV of telegram chat IDs (the owner's DM chat)
 *   CCE_OWNER_SLACK_USERS     CSV of slack user IDs (the owner's user)
 *   CCE_OWNER_LABEL           label embedded in the synthetic chatId; default `owner`
 *
 * MIGRATION: the default label was `mark` before the public-repo scrub.
 * Installs that aliased owner IDs without ever setting CCE_OWNER_LABEL
 * accumulated memory under `owner:mark` — pin CCE_OWNER_LABEL=mark in env
 * to keep that history, or accept a fresh `owner:owner` namespace.
 *
 * If none of the three are set, this module is a no-op and every handler
 * uses its surface-native chatId as before.
 */

function parseCsv(value: string | undefined): Set<string> {
  if (!value) return new Set();
  return new Set(
    value
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
}

/**
 * If the surface-native identifier matches one of the configured owner
 * IDs, return the synthetic `owner:<label>` chatId. Otherwise return
 * null, signalling the caller should use its native chatId.
 *
 * Telegram matches against `chatId` (the chat is the owner's DM).
 * Slack matches against `userId` (the message could be in any channel).
 */
export function resolveOwnerChatId(
  surface: 'telegram' | 'slack',
  identifier: string | undefined,
): string | null {
  if (!identifier) return null;
  const label = process.env.CCE_OWNER_LABEL ?? 'owner';
  if (surface === 'telegram') {
    const allowed = parseCsv(process.env.CCE_OWNER_TELEGRAM_CHATS);
    return allowed.has(identifier) ? `owner:${label}` : null;
  }
  if (surface === 'slack') {
    const allowed = parseCsv(process.env.CCE_OWNER_SLACK_USERS);
    return allowed.has(identifier) ? `owner:${label}` : null;
  }
  return null;
}

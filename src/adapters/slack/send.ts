/**
 * Slack chat.postMessage + chat.update wrappers with per-agent persona override.
 *
 * Persona override uses Slack's `chat:write.customize` scope which lets
 * us spoof `username` and `icon_url` per message. Works in channels and
 * groups but NOT in DMs (Slack strips overrides there); the adapter
 * silently falls back to the default bot identity in that case.
 */

import { logger, truncateForLog } from '../../observability/logger.js';
import { markdownToMrkdwn } from './mrkdwn.js';
import { isKillSwitchActive } from '../../lib/state/kill-switches-repo.js';

function botToken(): string | undefined {
  return process.env.SLACK_BOT_TOKEN || undefined;
}

/** Main-app bot token (env). File downloads need it as a Bearer header. */
export function defaultBotToken(): string | undefined {
  return botToken();
}

export interface SlackPostOptions {
  threadTs?: string;
  persona?: { displayName?: string; iconUrl?: string };
  /** Override the bot token (for per-agent Slack apps). Falls back to env. */
  tokenOverride?: string;
}

export interface SlackPostResult {
  ok: boolean;
  ts?: string;
  error?: string;
}

export async function postMessage(
  channel: string,
  text: string,
  opts: SlackPostOptions = {},
): Promise<SlackPostResult> {
  const token = opts.tokenOverride || botToken();
  if (!token || token === 'REPLACE_ME') {
    return { ok: false, error: 'slack token not configured' };
  }
  const posting = await isKillSwitchActive('slack_posting');
  if (posting.active) {
    logger.warn(
      { channel, reason: posting.reason },
      'slack_posting kill switch active; skipping postMessage',
    );
    return { ok: false, error: 'slack_posting kill switch active' };
  }
  const body: Record<string, unknown> = {
    channel,
    text: markdownToMrkdwn(text),
    mrkdwn: true,
  };
  if (opts.threadTs) body.thread_ts = opts.threadTs;
  if (opts.persona?.displayName) body.username = opts.persona.displayName;
  if (opts.persona?.iconUrl) body.icon_url = opts.persona.iconUrl;

  try {
    const r = await fetch('https://slack.com/api/chat.postMessage', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(body),
    });
    const json = (await r.json()) as { ok: boolean; ts?: string; error?: string };
    if (!json.ok) {
      logger.warn(
        { channel, status: r.status, slackError: json.error },
        'slack postMessage failed',
      );
      return { ok: false, error: json.error ?? `HTTP ${r.status}` };
    }
    return { ok: true, ts: json.ts };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ channel, err: msg }, 'slack postMessage threw');
    return { ok: false, error: msg };
  }
}

/** Update an existing message (used for streaming). */
export async function updateMessage(
  channel: string,
  ts: string,
  text: string,
  tokenOverride?: string,
): Promise<SlackPostResult> {
  const token = tokenOverride || botToken();
  if (!token || token === 'REPLACE_ME') return { ok: false, error: 'no token' };
  if (!text) return { ok: false, error: 'empty text' };
  const posting = await isKillSwitchActive('slack_posting');
  if (posting.active) {
    logger.warn(
      { channel, reason: posting.reason },
      'slack_posting kill switch active; skipping updateMessage',
    );
    return { ok: false, error: 'slack_posting kill switch active' };
  }
  try {
    const r = await fetch('https://slack.com/api/chat.update', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({
        channel,
        ts,
        text: markdownToMrkdwn(text),
        mrkdwn: true,
      }),
    });
    const json = (await r.json()) as { ok: boolean; error?: string };
    if (!json.ok) return { ok: false, error: json.error ?? `HTTP ${r.status}` };
    return { ok: true, ts };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Tiny convenience for typing-indicator-like UX: post an ephemeral first then update. */
export function describeSenderError(error?: string): string {
  if (!error) return 'unknown error';
  if (error === 'not_in_channel') return 'I need to be invited to this channel first.';
  if (error === 'channel_not_found') return 'Channel not found.';
  if (error === 'no token') return 'Slack token not configured on the orchestrator.';
  return truncateForLog(error, 200);
}

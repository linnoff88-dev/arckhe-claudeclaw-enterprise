/**
 * Slack event types — minimal subset of the Events API. We model what
 * the handler reads and ignore the rest.
 */

export interface SlackBaseEvent {
  type: string;
  ts: string;
  user?: string;
  bot_id?: string;
  channel?: string;
  text?: string;
  team?: string;
  channel_type?: 'channel' | 'im' | 'group' | 'mpim';
  thread_ts?: string;
}

export interface SlackEventCallback {
  token: string;
  team_id: string;
  api_app_id: string;
  type: 'event_callback';
  event_id: string;
  event_time: number;
  event: SlackBaseEvent;
}

export interface SlackUrlVerification {
  token: string;
  challenge: string;
  type: 'url_verification';
}

export type SlackInbound = SlackEventCallback | SlackUrlVerification;

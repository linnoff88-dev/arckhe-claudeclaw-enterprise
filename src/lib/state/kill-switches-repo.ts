/**
 * Kill switches — global on/off toggles for risky behaviors.
 *
 * Stored in DDB so any task can flip a switch in seconds. Reads are
 * cached locally for 30s to keep hot-path latency low. Fail-open: if
 * DDB is unreachable, treat the switch as off and log loudly (a hard
 * fail-closed would brick the entire bot on a transient DDB hiccup).
 *
 * Switches we honor today:
 *   bedrock_global              — block ALL Bedrock calls
 *   tool_use                    — block tool dispatch (model can still chat)
 *   memory_writes               — block add_memory / memory ingest
 *   telegram_posting            — block outbound Telegram sends
 *   slack_posting               — block outbound Slack sends
 *   audit_log_disabled          — drop audit log writes (DDB + S3)
 *   cost_cap_per_day            — block Bedrock when today's spend exceeds CCE_DAILY_COST_CAP_USD
 *   slack_signature_check_disabled — skip HMAC verification on /slack/* (break-glass only)
 *   memory_ingest_disabled      — skip Haiku memory ingest on session eviction
 *   tool_dispatch_disabled      — alias of tool_use kept for granular ops
 *   guardrail_disabled          — bypass Bedrock guardrail attach
 *   dashboard_read_disabled     — return 503 from /api/* GET endpoints
 *   media_upload_disabled       — refuse Telegram media downloads
 */

import { GetCommand, PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb } from './ddb.js';
import { logger } from '../../observability/logger.js';

const TABLE = process.env.TABLE_KILL_SWITCHES ?? 'claudeclaw-kill-switches';
const CACHE_TTL_MS = 30_000;

export type KillSwitchName =
  | 'bedrock_global'
  | 'tool_use'
  | 'memory_writes'
  | 'telegram_posting'
  | 'slack_posting'
  | 'audit_log_disabled'
  | 'cost_cap_per_day'
  | 'slack_signature_check_disabled'
  | 'memory_ingest_disabled'
  | 'tool_dispatch_disabled'
  | 'guardrail_disabled'
  | 'dashboard_read_disabled'
  | 'media_upload_disabled'
  // per-add-on switches (Phase G)
  | 'image_gen_disabled'
  | 'tts_disabled'
  | 'email_send_disabled'
  | 'web_search_disabled'
  | 'document_gen_disabled'
  | 'pii_redaction_enabled';

export const ALL_KILL_SWITCHES: readonly KillSwitchName[] = [
  'bedrock_global',
  'tool_use',
  'memory_writes',
  'telegram_posting',
  'slack_posting',
  'audit_log_disabled',
  'cost_cap_per_day',
  'slack_signature_check_disabled',
  'memory_ingest_disabled',
  'tool_dispatch_disabled',
  'guardrail_disabled',
  'dashboard_read_disabled',
  'media_upload_disabled',
  'image_gen_disabled',
  'tts_disabled',
  'email_send_disabled',
  'web_search_disabled',
  'document_gen_disabled',
  'pii_redaction_enabled',
];

interface CacheEntry {
  active: boolean;
  reason?: string;
  expiresAt: number;
}

const cache = new Map<KillSwitchName, CacheEntry>();

export interface KillSwitchState {
  active: boolean;
  reason?: string;
  setAt?: string;
  setBy?: string;
}

export async function isKillSwitchActive(name: KillSwitchName): Promise<KillSwitchState> {
  const cached = cache.get(name);
  if (cached && cached.expiresAt > Date.now()) {
    return { active: cached.active, reason: cached.reason };
  }
  try {
    const out = await ddb().send(
      new GetCommand({
        TableName: TABLE,
        Key: { PK: `SWITCH#${name}`, SK: 'STATUS' },
      }),
    );
    const item = out.Item as
      | { active?: boolean; reason?: string; setAt?: string; setBy?: string }
      | undefined;
    const active = Boolean(item?.active);
    cache.set(name, {
      active,
      reason: item?.reason,
      expiresAt: Date.now() + CACHE_TTL_MS,
    });
    return { active, reason: item?.reason, setAt: item?.setAt, setBy: item?.setBy };
  } catch (err) {
    logger.warn(
      { switch: name, err: err instanceof Error ? err.message : String(err) },
      'kill switch read failed — failing open',
    );
    return { active: false };
  }
}

export async function setKillSwitch(
  name: KillSwitchName,
  active: boolean,
  reason: string,
  setBy: string,
): Promise<void> {
  await ddb().send(
    new PutCommand({
      TableName: TABLE,
      Item: {
        PK: `SWITCH#${name}`,
        SK: 'STATUS',
        active,
        reason,
        setBy,
        setAt: new Date().toISOString(),
      },
    }),
  );
  cache.delete(name);
}

export function invalidateKillSwitchCache(name?: KillSwitchName): void {
  if (name) cache.delete(name);
  else cache.clear();
}

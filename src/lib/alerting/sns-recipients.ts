/**
 * SNS alert-recipient management (ops alerts topic).
 *
 * Wraps the existing ClaudeClaw ops-alerts SNS topic (ARN in
 * CCE_ALERT_TOPIC_ARN) so the dashboard can manage who receives the
 * CloudWatch alarm notifications wired to that topic. The only AWS write
 * here is a scoped sns:Subscribe / sns:Unsubscribe on that single topic.
 * No secret values are ever read or written.
 *
 * Email subscriptions follow the AWS-native confirmation flow: Subscribe
 * with the email protocol returns immediately with a subscription that
 * stays 'PendingConfirmation' until the recipient clicks the AWS-sent
 * confirmation link. We surface that status verbatim from
 * ListSubscriptionsByTopic so the UI shows pending vs confirmed.
 *
 * We also mirror the intended recipient list into runtime-config
 * (category 'alerting', key 'recipients') so the dashboard has a durable
 * record of who an admin added even before SNS confirms, and survives a
 * transient SNS read failure.
 *
 * Every AWS call is fail-soft: a denied permission or transient error
 * degrades to an empty/last-known result and logs loudly rather than
 * throwing into the request handler.
 */

import {
  SNSClient,
  SubscribeCommand,
  UnsubscribeCommand,
  ListSubscriptionsByTopicCommand,
  type Subscription,
} from '@aws-sdk/client-sns';
import { logger } from '../../observability/logger.js';
import { getConfig, setConfig } from '../state/runtime-config-repo.js';

const REGION = process.env.AWS_REGION ?? 'us-east-1';
const CONFIG_CATEGORY = 'alerting';
const CONFIG_KEY = 'recipients';

let _sns: SNSClient | null = null;
function sns(): SNSClient {
  if (!_sns) _sns = new SNSClient({ region: REGION });
  return _sns;
}

function topicArn(): string | undefined {
  const arn = process.env.CCE_ALERT_TOPIC_ARN;
  return arn && arn.length > 0 ? arn : undefined;
}

export interface SubscribeResult {
  arn?: string;
  status: 'PendingConfirmation' | 'Confirmed' | 'error' | 'not_configured';
  error?: string;
}

export interface RecipientStatus {
  email: string;
  status: string;
  subscriptionArn?: string;
}

interface PersistedRecipient {
  email: string;
  addedBy?: string;
  addedAt?: string;
}

/**
 * Read the durable intended-recipients record from runtime-config.
 * Fail-soft: returns [] on any parse or read error.
 */
async function readPersistedRecipients(): Promise<PersistedRecipient[]> {
  try {
    const raw = await getConfig(CONFIG_CATEGORY, CONFIG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (r): r is PersistedRecipient =>
        typeof r === 'object' && r !== null && typeof (r as PersistedRecipient).email === 'string',
    );
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'alerting recipients read failed — failing open',
    );
    return [];
  }
}

/**
 * Add or update an email in the durable intended-recipients record.
 * Fail-soft: a write error logs and returns without throwing.
 */
async function persistRecipient(email: string, addedBy?: string): Promise<void> {
  try {
    const existing = await readPersistedRecipients();
    const next = existing.filter((r) => r.email.toLowerCase() !== email.toLowerCase());
    next.push({ email, addedBy, addedAt: new Date().toISOString() });
    await setConfig(CONFIG_CATEGORY, CONFIG_KEY, JSON.stringify(next), {
      updatedBy: addedBy ?? 'dashboard',
    });
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'alerting recipients persist failed — continuing',
    );
  }
}

/**
 * Remove an email from the durable intended-recipients record by matching
 * a subscription ARN's email if we can resolve it, otherwise no-op. Used
 * when an admin unsubscribes.
 */
async function unpersistByEmail(email: string, updatedBy?: string): Promise<void> {
  try {
    const existing = await readPersistedRecipients();
    const next = existing.filter((r) => r.email.toLowerCase() !== email.toLowerCase());
    if (next.length === existing.length) return;
    await setConfig(CONFIG_CATEGORY, CONFIG_KEY, JSON.stringify(next), {
      updatedBy: updatedBy ?? 'dashboard',
    });
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'alerting recipients unpersist failed — continuing',
    );
  }
}

/**
 * Subscribe an email to the ops-alerts topic. AWS sends a confirmation
 * link; the subscription stays PendingConfirmation until the recipient
 * clicks it. Mirrors the intended recipient into runtime-config so the UI
 * has a durable record even before SNS confirms. Fail-soft.
 */
export async function subscribeEmail(
  email: string,
  opts?: { addedBy?: string },
): Promise<SubscribeResult> {
  const arn = topicArn();
  if (!arn) {
    logger.warn({}, 'subscribeEmail called but CCE_ALERT_TOPIC_ARN is not set');
    return { status: 'not_configured', error: 'alert topic not configured' };
  }
  // Persist intent first so the durable record exists even if SNS errors.
  await persistRecipient(email, opts?.addedBy);
  try {
    const out = await sns().send(
      new SubscribeCommand({
        TopicArn: arn,
        Protocol: 'email',
        Endpoint: email,
        ReturnSubscriptionArn: true,
      }),
    );
    // For email, AWS returns 'pending confirmation' as the ARN until the
    // recipient confirms, so treat a non-ARN value as still pending.
    const subArn = out.SubscriptionArn;
    const confirmed = typeof subArn === 'string' && subArn.startsWith('arn:');
    return {
      arn: confirmed ? subArn : undefined,
      status: confirmed ? 'Confirmed' : 'PendingConfirmation',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ err: msg }, 'sns subscribe failed — failing soft');
    return { status: 'error', error: msg };
  }
}

/**
 * List the topic's subscriptions, joined with the durable intended-recipient
 * record so emails that were added but never confirmed still appear. Returns
 * email + status (PendingConfirmation / Confirmed / Deleted). Fail-soft:
 * falls back to the persisted record (all marked PendingConfirmation) when
 * the SNS read fails.
 */
export async function listSubscriptions(): Promise<RecipientStatus[]> {
  const arn = topicArn();
  const persisted = await readPersistedRecipients();

  if (!arn) {
    return persisted.map((r) => ({ email: r.email, status: 'PendingConfirmation' }));
  }

  let subs: Subscription[] = [];
  let snsOk = true;
  try {
    let nextToken: string | undefined;
    do {
      const out = await sns().send(
        new ListSubscriptionsByTopicCommand({ TopicArn: arn, NextToken: nextToken }),
      );
      subs = subs.concat(out.Subscriptions ?? []);
      nextToken = out.NextToken;
    } while (nextToken);
  } catch (err) {
    snsOk = false;
    logger.warn(
      { err: err instanceof Error ? err.message : String(err) },
      'sns list subscriptions failed — falling back to persisted recipients',
    );
  }

  if (!snsOk) {
    return persisted.map((r) => ({ email: r.email, status: 'PendingConfirmation' }));
  }

  const byEmail = new Map<string, RecipientStatus>();

  // SNS truth first (email protocol only).
  for (const s of subs) {
    if (s.Protocol !== 'email' || !s.Endpoint) continue;
    const rawArn = s.SubscriptionArn;
    const confirmed = typeof rawArn === 'string' && rawArn.startsWith('arn:');
    byEmail.set(s.Endpoint.toLowerCase(), {
      email: s.Endpoint,
      status: confirmed ? 'Confirmed' : 'PendingConfirmation',
      subscriptionArn: confirmed ? rawArn : undefined,
    });
  }

  // Add persisted recipients SNS does not yet report (added, not confirmed).
  for (const r of persisted) {
    if (!byEmail.has(r.email.toLowerCase())) {
      byEmail.set(r.email.toLowerCase(), { email: r.email, status: 'PendingConfirmation' });
    }
  }

  return Array.from(byEmail.values());
}

/**
 * Unsubscribe a subscription by ARN and drop the matching email from the
 * durable record. Fail-soft: a denied/transient error logs and returns
 * { ok: false } rather than throwing.
 */
export async function unsubscribe(
  subscriptionArn: string,
  opts?: { updatedBy?: string },
): Promise<{ ok: boolean; error?: string }> {
  if (!subscriptionArn || !subscriptionArn.startsWith('arn:')) {
    return { ok: false, error: 'a confirmed subscription ARN is required' };
  }
  // Resolve the email behind this ARN (best effort) so we can also prune
  // the durable record.
  let email: string | undefined;
  try {
    const subs = await listSubscriptions();
    email = subs.find((s) => s.subscriptionArn === subscriptionArn)?.email;
  } catch {
    // best effort only
  }

  try {
    await sns().send(new UnsubscribeCommand({ SubscriptionArn: subscriptionArn }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ err: msg }, 'sns unsubscribe failed — failing soft');
    return { ok: false, error: msg };
  }

  if (email) await unpersistByEmail(email, opts?.updatedBy);
  return { ok: true };
}

/**
 * Remove a recipient by email. Resolves the email to its live SNS
 * subscription ARN (via listSubscriptions) and unsubscribes by ARN. A
 * still-pending recipient has no ARN to unsubscribe, so removal just prunes
 * the durable record and reports success (nothing was ever subscribed at
 * SNS). Fail-soft: an SNS error logs and returns { ok: false }.
 *
 * This is the email-keyed entry point the dashboard DELETE route uses; the
 * page never has a subscription ARN for pending rows, so it cannot key on one.
 */
export async function removeRecipientByEmail(
  email: string,
  opts?: { updatedBy?: string },
): Promise<{ ok: boolean; error?: string }> {
  const target = email.trim().toLowerCase();
  if (!target) return { ok: false, error: 'an email is required' };

  // Resolve email -> confirmed subscription ARN from live SNS state (join
  // already includes pending/persisted-only recipients with no ARN).
  let arn: string | undefined;
  try {
    const subs = await listSubscriptions();
    arn = subs.find((s) => s.email.toLowerCase() === target)?.subscriptionArn;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn({ err: msg }, 'removeRecipientByEmail: list failed — treating as not subscribed');
  }

  if (arn) {
    // Confirmed subscription: unsubscribe by ARN (also prunes the record).
    return unsubscribe(arn, opts);
  }

  // No ARN (pending confirmation, or SNS unreadable). Nothing to unsubscribe;
  // just drop the durable intent record so the row disappears from the list.
  await unpersistByEmail(email, opts?.updatedBy);
  return { ok: true };
}

/** The configured ops-alerts topic ARN (CCE_ALERT_TOPIC_ARN), or null. */
export function getAlertTopicArn(): string | null {
  return topicArn() ?? null;
}

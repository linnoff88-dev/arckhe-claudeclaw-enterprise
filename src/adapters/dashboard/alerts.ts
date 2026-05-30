import { Hono } from 'hono';
import {
  subscribeEmail,
  listSubscriptions,
  unsubscribe,
} from '../../lib/alerting/sns-recipients.js';
import { authenticateDashboardToken, extractBearerToken, type TokenPrincipal } from '../../lib/auth/dashboard-auth.js';
import { writeAudit } from '../../lib/audit/audit-writer.js';

type AlertsEnv = { Variables: { principal: TokenPrincipal } };

// viewer < operator < admin. Reads need operator; writes need admin.
const ROLE_RANK: Record<TokenPrincipal['role'], number> = { viewer: 0, operator: 1, admin: 2 };

// Conservative email shape check; SNS does the real validation.
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function buildAlertsRouter(): Hono<AlertsEnv> {
  const router = new Hono<AlertsEnv>();

  // Authenticate every request; per-route role gating happens below.
  router.use('*', async (c, next) => {
    const raw = extractBearerToken(c.req.header('authorization'));
    const principal = await authenticateDashboardToken(raw);
    if (!principal) return c.json({ error: 'unauthorized' }, 401);
    c.set('principal', principal);
    await next();
  });

  // Add an email recipient to the ops-alerts topic. Admin-only.
  // AWS sends a confirmation link; subscription stays PendingConfirmation
  // until the recipient clicks it.
  router.post('/subscribe', async (c) => {
    const principal = c.get('principal');
    if (principal.role !== 'admin') {
      return c.json({ error: 'forbidden', requiredRole: 'admin', yourRole: principal.role }, 403);
    }
    const body = await c.req
      .json<{ email?: string; reason?: string }>()
      .catch(() => ({} as { email?: string; reason?: string }));
    const email = typeof body.email === 'string' ? body.email.trim() : '';
    if (!EMAIL_RE.test(email)) {
      return c.json({ error: 'a valid email is required' }, 400);
    }

    const result = await subscribeEmail(email, { addedBy: principal.label ?? 'dashboard' });

    void writeAudit({
      action: 'alert_recipient_added',
      detail: { email, reason: body.reason ?? undefined, status: result.status },
      userId: principal.hashPrefix16 ?? 'dashboard',
      operatorLabel: principal.label ?? undefined,
      surface: 'dashboard',
      result: result.status === 'error' ? 'error' : 'ok',
    });

    if (result.status === 'not_configured') {
      return c.json({ error: 'alert topic not configured' }, 503);
    }
    if (result.status === 'error') {
      return c.json({ error: 'subscribe failed', detail: result.error }, 502);
    }
    return c.json({ ok: true, email, status: result.status, subscriptionArn: result.arn });
  });

  // List recipients with PendingConfirmation / Confirmed status. Operator+.
  router.get('/subscriptions', async (c) => {
    const principal = c.get('principal');
    if (ROLE_RANK[principal.role] < ROLE_RANK.operator) {
      return c.json({ error: 'forbidden', requiredRole: 'operator', yourRole: principal.role }, 403);
    }
    const subscriptions = await listSubscriptions();
    return c.json({ subscriptions });
  });

  // Remove a recipient by confirmed subscription ARN. Admin-only.
  router.delete('/subscriptions', async (c) => {
    const principal = c.get('principal');
    if (principal.role !== 'admin') {
      return c.json({ error: 'forbidden', requiredRole: 'admin', yourRole: principal.role }, 403);
    }
    const body = await c.req
      .json<{ subscriptionArn?: string; reason?: string }>()
      .catch(() => ({} as { subscriptionArn?: string; reason?: string }));
    const subscriptionArn = typeof body.subscriptionArn === 'string' ? body.subscriptionArn.trim() : '';
    if (!subscriptionArn) {
      return c.json({ error: 'subscriptionArn is required' }, 400);
    }

    const result = await unsubscribe(subscriptionArn, { updatedBy: principal.label ?? 'dashboard' });

    void writeAudit({
      action: 'alert_recipient_removed',
      detail: { subscriptionArn, reason: body.reason ?? undefined, ok: result.ok },
      userId: principal.hashPrefix16 ?? 'dashboard',
      operatorLabel: principal.label ?? undefined,
      surface: 'dashboard',
      result: result.ok ? 'ok' : 'error',
    });

    if (!result.ok) {
      return c.json({ error: 'unsubscribe failed', detail: result.error }, 502);
    }
    return c.json({ ok: true });
  });

  return router;
}

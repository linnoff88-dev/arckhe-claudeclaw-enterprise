const TOKEN_KEY = 'cce_token';

export function getToken(): string {
  return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY) ?? '';
}

export function setToken(token: string, remember = false): void {
  if (remember) {
    localStorage.setItem(TOKEN_KEY, token);
    sessionStorage.removeItem(TOKEN_KEY);
  } else {
    sessionStorage.setItem(TOKEN_KEY, token);
    localStorage.removeItem(TOKEN_KEY);
  }
}

export function clearToken(): void {
  sessionStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  // Clean up legacy keys from old UIs
  localStorage.removeItem('cce_dashboard_token');
  sessionStorage.removeItem('claudeclaw_token');
}

export function isRemembered(): boolean {
  return localStorage.getItem(TOKEN_KEY) !== null;
}

async function request<T>(path: string, opts: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  const token = getToken();
  const res = await fetch(`/api${path}`, {
    ...opts,
    signal,
    headers: {
      ...opts.headers,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
  });
  if (res.status === 401) {
    clearToken();
    window.location.reload();
    throw new Error('unauthorized');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error ?? `HTTP ${res.status}`);
  }
  return res.json() as Promise<T>;
}

// Effective daily cost cap plus where the value comes from (runtime override
// vs the env default). Mirrors the GET /api/cost-cap response shape.
export interface CostCap {
  capUsd: number;
  source: 'override' | 'default';
}

// Token-bucket policy and live usage for a rate-limit key. Mirrors the
// /api/rate-limits/* response shapes.
export interface RateLimitPolicy {
  key: string;
  limit: number;
  windowSeconds: number;
}

export interface RateLimitUsage {
  key: string;
  used: number;
  limit: number;
  remaining: number;
  resetAt: string | null;
}

// A single read-only posture status card. Mirrors the PostureCard shape every
// GET /api/posture/* router returns. status drives the colored dot; value is an
// optional short metadata string (never a secret value).
export interface PostureCard {
  id: string;
  label: string;
  status: 'ok' | 'warn' | 'crit' | 'unknown';
  detail: string;
  value?: string;
}

export interface PostureResponse {
  cards: PostureCard[];
}

// An alert-email recipient and its SNS subscription state. Mirrors the
// GET /api/alerts/subscriptions response. status follows the SNS subscription
// lifecycle: 'PendingConfirmation' until the user clicks the AWS confirmation
// email, then 'Confirmed'. subscriptionArn is null while pending.
export interface AlertSubscription {
  email: string;
  status: 'PendingConfirmation' | 'Confirmed' | 'Unknown';
  subscriptionArn: string | null;
}

// A configured CloudWatch alarm / alert type rendered read-only on the
// Alerting page. status mirrors the CloudWatch alarm state.
export interface AlertAlarm {
  id: string;
  label: string;
  description: string;
  status: 'ok' | 'alarm' | 'insufficient' | 'unknown';
  metric?: string;
  threshold?: string;
}

export interface AlertsListResponse {
  subscriptions: AlertSubscription[];
  alarms: AlertAlarm[];
  topicArn: string | null;
}

// Per-agent health rollup. Mirrors GET /api/agents/health. Each entry is one
// agent surface with a coarse health status the Overview rollup aggregates.
export interface AgentHealth {
  agentId: string;
  displayName: string;
  surface: string;
  status: 'healthy' | 'degraded' | 'down' | 'unknown';
  detail: string;
}

export interface AgentsHealthResponse {
  agents: AgentHealth[];
  // Coarse rollup signals surfaced as pills on the Overview page.
  alarms: { healthy: number; inAlarm: number; unknown: number };
  canary: { status: 'ok' | 'warn' | 'crit' | 'unknown'; detail: string };
}

// One row of the per-agent integration matrix. Mirrors GET /api/integrations.
// verificationMode describes how inbound webhooks are authenticated; a
// soft-bypass (signature check that fails open) is the risky case the UI flags.
export interface IntegrationRow {
  agentId: string;
  surface: string;
  displayName: string;
  verificationMode: string;
  softBypass: boolean;
  webhook: {
    status: 'healthy' | 'degraded' | 'down' | 'unknown';
    detail: string;
    pendingUpdates?: number;
  };
}

export interface IntegrationsResponse {
  integrations: IntegrationRow[];
}

// Secrets-posture card for the Integrations page. Names + last-rotated only,
// NEVER a secret value. Reuses the security posture card shape.
export interface SecretsPostureResponse {
  cards: PostureCard[];
}

export const api = {
  get: <T>(path: string, signal?: AbortSignal) => request<T>(path, {}, signal),
  post: <T>(path: string, body?: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: 'POST', body: body ? JSON.stringify(body) : undefined }, signal),
  patch: <T>(path: string, body: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: 'PATCH', body: JSON.stringify(body) }, signal),
  put: <T>(path: string, body: unknown, signal?: AbortSignal) =>
    request<T>(path, { method: 'PUT', body: JSON.stringify(body) }, signal),
  del: <T>(path: string, signal?: AbortSignal) => request<T>(path, { method: 'DELETE' }, signal),

  // Generic runtime config key-value store backed by claudeclaw-runtime-config.
  // Reads can be operator; writes are admin-gated by the backend.
  config: {
    get: (category: string, key: string, signal?: AbortSignal) =>
      request<{ category: string; key: string; value: string | null }>(
        `/config/${encodeURIComponent(category)}/${encodeURIComponent(key)}`,
        {},
        signal,
      ),
    list: (category: string, signal?: AbortSignal) =>
      request<{ category: string; values: Record<string, string> }>(
        `/config/${encodeURIComponent(category)}`,
        {},
        signal,
      ),
    set: (category: string, key: string, value: string, signal?: AbortSignal) =>
      request<{ ok: true }>(
        `/config/${encodeURIComponent(category)}/${encodeURIComponent(key)}`,
        { method: 'POST', body: JSON.stringify({ value }) },
        signal,
      ),
  },

  // Daily cost cap. Reads are operator; writes are admin-gated by the backend.
  costCap: {
    get: (signal?: AbortSignal) => request<CostCap>('/cost-cap', {}, signal),
    set: (capUsd: number, signal?: AbortSignal) =>
      request<CostCap>('/cost-cap', { method: 'POST', body: JSON.stringify({ capUsd }) }, signal),
  },

  // Rate-limit policies and live usage backed by claudeclaw-rate-limits.
  rateLimits: {
    getPolicy: (key: string, signal?: AbortSignal) =>
      request<RateLimitPolicy>(`/rate-limits/${encodeURIComponent(key)}/policy`, {}, signal),
    setPolicy: (key: string, policy: { limit: number; windowSeconds: number }, signal?: AbortSignal) =>
      request<RateLimitPolicy>(
        `/rate-limits/${encodeURIComponent(key)}/policy`,
        { method: 'POST', body: JSON.stringify(policy) },
        signal,
      ),
    getUsage: (key: string, signal?: AbortSignal) =>
      request<RateLimitUsage>(`/rate-limits/${encodeURIComponent(key)}/usage`, {}, signal),
    reset: (key: string, signal?: AbortSignal) =>
      request<{ ok: true }>(`/rate-limits/${encodeURIComponent(key)}/reset`, { method: 'POST' }, signal),
  },

  // Read-only security posture. Every method is a GET that returns status cards
  // describing AWS posture (network/WAF, encryption/secrets, IAM, observability).
  // These fail soft on the backend, so a denied describe call returns an
  // 'unknown' card rather than erroring the request.
  posture: {
    network: (signal?: AbortSignal) => request<PostureResponse>('/posture/network', {}, signal),
    security: (signal?: AbortSignal) => request<PostureResponse>('/posture/security', {}, signal),
    iam: (signal?: AbortSignal) => request<PostureResponse>('/posture/iam', {}, signal),
    observability: (signal?: AbortSignal) => request<PostureResponse>('/posture/observability', {}, signal),
  },

  // Ops alert recipients (SNS email subscriptions on the existing ops-alerts
  // topic) plus the configured CloudWatch alarms. Reads are operator; subscribe
  // and remove are admin-gated by the backend. Subscribing fires an AWS-native
  // SNS confirmation email; the subscription stays PendingConfirmation until
  // the recipient clicks the link.
  alerts: {
    list: (signal?: AbortSignal) => request<AlertsListResponse>('/alerts/subscriptions', {}, signal),
    subscribe: (email: string, signal?: AbortSignal) =>
      request<AlertSubscription>(
        '/alerts/subscribe',
        { method: 'POST', body: JSON.stringify({ email }) },
        signal,
      ),
    remove: (email: string, signal?: AbortSignal) =>
      request<{ ok: true }>(
        `/alerts/subscriptions/${encodeURIComponent(email)}`,
        { method: 'DELETE' },
        signal,
      ),
  },

  // Per-agent health rollup plus the alarm/canary signals used by the Overview
  // health pills. Read-only; fails soft on the backend.
  agentsHealth: (signal?: AbortSignal) => request<AgentsHealthResponse>('/agents/health', {}, signal),

  // Per-agent integration matrix and the integrations secrets posture. Reads
  // are operator. Secrets posture returns names + last-rotated only, never a
  // secret value.
  integrations: {
    list: (signal?: AbortSignal) => request<IntegrationsResponse>('/integrations', {}, signal),
    secretsPosture: (signal?: AbortSignal) =>
      request<SecretsPostureResponse>('/integrations/secrets-posture', {}, signal),
  },
};

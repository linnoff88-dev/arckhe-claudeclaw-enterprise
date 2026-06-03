/**
 * Environment loading and validation.
 *
 * The orchestrator reads non-secret config from environment variables set
 * by the ECS task definition. Secrets (Slack signing, Telegram tokens,
 * dashboard token, guardrail ID) are also injected as env vars by the
 * task definition via Secrets Manager value resolution.
 *
 * Validation is zod-based. Required vars throw at startup if missing in
 * production. In dev mode (`NODE_ENV !== 'production'`), we permit missing
 * AWS-dependent vars so `/health` works without deployed infra.
 */

import { z } from 'zod';

const envSchema = z.object({
  // ── Runtime ─────────────────────────────────────────────────────
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

  // ── AWS context ─────────────────────────────────────────────────
  AWS_REGION: z.string().default('us-east-1'),
  AWS_ACCOUNT_ID: z.string().optional(),

  // ── Bedrock model IDs (cross-region inference profiles) ─────────
  BEDROCK_DEFAULT_MODEL: z.string().optional(),
  BEDROCK_OPUS_MODEL: z.string().optional(),
  BEDROCK_SONNET_MODEL: z.string().optional(),
  BEDROCK_HAIKU_MODEL: z.string().optional(),
  BEDROCK_EMBED_MODEL: z.string().default('amazon.titan-embed-text-v2:0'),
  BEDROCK_GUARDRAIL_ID: z.string().optional(),
  BEDROCK_GUARDRAIL_VERSION: z.string().default('DRAFT'),

  // ── Buckets and tables (populated by CDK outputs after deploy) ──
  CONFIG_BUCKET: z.string().optional(),
  RAW_BUCKET: z.string().optional(),
  CURATED_BUCKET: z.string().optional(),
  VECTORS_STAGING_BUCKET: z.string().optional(),
  /** Alias used by src/lib/vectors/store.ts. Falls back to staging if unset. */
  VECTORS_BUCKET: z.string().optional(),
  AUDIT_LOCK_BUCKET: z.string().optional(),

  // ── Cost cap + feature flags ────────────────────────────────────
  CCE_DAILY_COST_CAP_USD: z.string().optional(),
  CCE_SCHEDULER_TICK_SEC: z.string().optional(),
  CCE_SCHEDULER_DISABLED: z.string().optional(),
  CCE_TRANSCRIBE_DISABLED: z.string().optional(),
  CCE_PROMPT_CACHE: z.string().optional(),
  CCE_SHOW_FOOTER: z.string().optional(),
  CCE_TIER: z.string().optional(),
  CCE_TIER_LABEL: z.string().optional(),
  CCE_XRAY_ENABLED: z.string().optional(),
  CCE_IMAGE_GEN_ENABLED: z.string().optional(),
  CCE_TTS_ENABLED: z.string().optional(),
  CCE_EMAIL_FROM: z.string().optional(),
  CCE_CANARY_ENABLED: z.string().optional(),

  // ── Outbound PII policy on web_search (B3) ──────────────────────
  // refuse | redact (default) | allow. Controls what happens when the
  // query about to be sent to Tavily/Brave/Exa/Serper contains PII.
  CCE_WEB_SEARCH_PII_POLICY: z.enum(['refuse', 'redact', 'allow']).optional(),

  // ── Cross-surface owner aliasing (C3) ───────────────────────────
  // CSV of Telegram chat IDs and Slack user IDs that should map to a
  // single synthetic owner chatId. All matched interactions land in
  // one memory namespace across surfaces.
  CCE_OWNER_TELEGRAM_CHATS: z.string().optional(),
  CCE_OWNER_SLACK_USERS: z.string().optional(),
  // Default ('mark') lives in src/lib/identity/owner-alias.ts so zod's
  // inferred type stays optional and existing tests don't have to add it.
  CCE_OWNER_LABEL: z.string().optional(),

  // ── Add-on vendor keys (optional). Tools register themselves only
  // when their required key is present, so a deploy without any of
  // these still boots cleanly.
  TAVILY_API_KEY: z.string().optional(),
  BRAVE_SEARCH_API_KEY: z.string().optional(),
  EXA_API_KEY: z.string().optional(),
  SERPER_API_KEY: z.string().optional(),
  GOOGLE_GEMINI_API_KEY: z.string().optional(),

  TABLE_SESSIONS: z.string().optional(),
  TABLE_HIVE_MIND: z.string().optional(),
  TABLE_AUDIT_LOG: z.string().optional(),
  TABLE_CHAT_CONFIG: z.string().optional(),
  TABLE_TOKEN_USAGE: z.string().optional(),
  TABLE_MEMORIES: z.string().optional(),
  TABLE_CONSOLIDATIONS: z.string().optional(),
  TABLE_AGENT_FILE_HISTORY: z.string().optional(),
  TABLE_MISSION_TASKS: z.string().optional(),
  TABLE_SCHEDULED_TASKS: z.string().optional(),
  TABLE_KILL_SWITCHES: z.string().optional(),
  TABLE_INTER_AGENT_TASKS: z.string().optional(),
  TABLE_COMPACTION_EVENTS: z.string().optional(),
  TABLE_QUEUE_LEASE: z.string().optional(),
  TABLE_IDENTITIES: z.string().optional(),
  TABLE_AGENTS: z.string().optional(),
  TABLE_RUNTIME_CONFIG: z.string().optional(),
  TABLE_RATE_LIMITS: z.string().optional(),

  // ── Dashboard access ───────────────────────────────────────────
  CCE_DASHBOARD_URL: z.string().optional(),
  CCE_TUNNEL_DOMAIN: z.string().optional(),

  // ── Cross-surface identity resolution (C4) ──────────────────────
  // Set to "1" to bypass the identities table lookup and use the
  // legacy v3 chatId shape (per-surface namespacing). Rollback knob
  // if the resolver misbehaves in production.
  CCE_IDENTITY_RESOLUTION_DISABLED: z.string().optional(),

  // ── D5 status page ──────────────────────────────────────────────
  // App-name prefix (claudeclaw, claudeclaw-staging) used to filter
  // CloudWatch alarms shown on /status. CFN compute-stack name used
  // to pull recent deploy events. Both have safe defaults.
  CCE_RESOURCE_PREFIX: z.string().optional(),
  CCE_COMPUTE_STACK: z.string().optional(),

  // ── Tier B security-posture reads (/api/posture/*) ──────────────
  // Deterministic identifiers the posture routers target with describe /
  // get calls. All metadata only; no secret VALUES live here. When unset
  // (e.g. local dev), the readers discover targets via list/describe or
  // emit an 'unknown'/amber card.
  CCE_CLOUDTRAIL_NAME: z.string().optional(),
  CCE_KMS_DATA_KEY_ALIAS: z.string().optional(),
  CCE_KMS_CURATED_KEY_ALIAS: z.string().optional(),
  CCE_KMS_LOGS_KEY_ALIAS: z.string().optional(),
  CCE_SECRET_SLACK_ARN: z.string().optional(),
  CCE_SECRET_TELEGRAM_ARN: z.string().optional(),
  CCE_SECRET_DASHBOARD_ARN: z.string().optional(),
  CCE_SECRET_DB_ENCRYPTION_ARN: z.string().optional(),
  CCE_SECRET_BEDROCK_GUARDRAILS_ARN: z.string().optional(),

  // ── Messaging (set by CDK outputs) ──────────────────────────────
  INGEST_QUEUE_URL: z.string().optional(),
  // Config-invalidation SNS topic ARN (set by compute-stack from
  // RESOURCE_NAMES.configInvalidationTopic). Each task subscribes an
  // ephemeral SQS queue to this topic for fast config-cache fanout and
  // publishes invalidation messages on write. Optional so local dev and
  // the in-process 30s cache poll keep working without it.
  CCE_CONFIG_TOPIC_ARN: z.string().optional(),

  // ── Ops alert SNS topic (set by compute-stack from RESOURCE_NAMES) ──
  // ARN of the existing ops-alert SNS topic owned by observability-stack.
  // The alert-recipient admin console Subscribes / Unsubscribes operator
  // emails on this topic. Optional so local dev boots without it.
  CCE_ALERT_TOPIC_ARN: z.string().optional(),

  // ── A1: EventBridge Scheduler ────────────────────────────────────
  // When CCE_USE_IN_PROCESS_SCHEDULER=1, the orchestrator falls back to
  // the legacy DDB-polling tick in src/agent/scheduler.ts and skips both
  // the queue drain and EB Scheduler create/update/delete calls.
  // Default (=0 or unset) → use EB Scheduler + queue drain.
  CCE_USE_IN_PROCESS_SCHEDULER: z.string().optional(),
  SCHEDULED_FIRE_QUEUE_URL: z.string().optional(),
  SCHEDULED_FIRE_QUEUE_ARN: z.string().optional(),
  SCHEDULER_GROUP_NAME: z.string().optional(),
  SCHEDULER_ROLE_ARN: z.string().optional(),

  // ── Secrets (injected from Secrets Manager by ECS task def) ─────
  SLACK_BOT_TOKEN: z.string().optional(),
  SLACK_SIGNING_SECRET: z.string().optional(),
  SLACK_APP_TOKEN: z.string().optional(),
  TELEGRAM_TOKENS_JSON: z.string().optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().optional(),
  DASHBOARD_TOKEN: z.string().optional(),
  APP_ENCRYPTION_KEY: z.string().optional(),

  // ── Config cache ────────────────────────────────────────────────
  CONFIG_CACHE_TTL_SECONDS: z.coerce.number().int().min(10).default(300),

  // ── Jarvis voice co-pilot (Nova 2 Sonic) ────────────────────────
  // NOVA_SONIC_MODEL: amazon.nova-2-sonic-v1:0 is the launch target
  // (v1, amazon.nova-sonic-v1:0, is legacy/EOL 2026-09-14 — see
  // JARVIS-PLAN.md §1c). The bidirectional stream HARD-CLOSES at 8 min,
  // so JARVIS_MAX_SESSION_SECONDS defaults to 420s with a hard 480s ceiling
  // and NOVA_HTTP2_TIMEOUT_MS aligns to ≥ the session length.
  NOVA_SONIC_MODEL: z.string().default('amazon.nova-2-sonic-v1:0'),
  JARVIS_MAX_SESSION_SECONDS: z.coerce.number().int().min(1).max(480).default(420),
  // Jarvis speaks with Nova 2 Sonic's NATIVE audio (true speech-to-speech, no
  // Polly hop). `amy` is Nova's British-English (en-GB) voice — the closest to a
  // British butler in Nova's roster (it has NO British MALE voice; see
  // docs.aws.amazon.com/nova/.../sonic-language-support.html). Voice ids are
  // lowercase.
  JARVIS_VOICE_ID: z.string().default('amy'),
  JARVIS_MAX_CONCURRENT_SESSIONS: z.coerce.number().int().min(1).default(5),
  // The Polly TTS knobs below are NO LONGER on the Jarvis voice path (Nova speaks
  // natively). They remain only for the greeting "kick" (a short throwaway Polly
  // clip fed to Nova at session start so it greets first — never played to the
  // user) and for the Telegram voice adapter.
  JARVIS_TTS_VOICE_ID: z.string().default('Brian'),
  JARVIS_TTS_ENGINE: z.string().default('neural'),
  JARVIS_TTS_LANGUAGE: z.string().default('en-GB'),
  // OPTIONAL greeting OVERRIDE. Unset by default — Jarvis composes its own warm,
  // by-name opener at runtime (see buildGreetingLine in adapters/dashboard/jarvis.ts),
  // addressing the user by the runtime-config profile/first_name when known and a
  // warm neutral form otherwise. NEVER defaults to "sir": the old curt
  // 'Hello, sir. How may I help you?' default is intentionally gone (round-2
  // persona fix). Set this only to pin an exact opening line.
  JARVIS_GREETING: z.string().optional(),
  // Fail-closed launch gate (H7). Default OFF: a fresh deploy never exposes
  // Jarvis regardless of DDB state. String-flag convention ("true" = on);
  // interpreted by src/lib/jarvis/jarvis-flags.ts.
  JARVIS_LAUNCH_ENABLED: z.string().optional(),
  NOVA_HTTP2_TIMEOUT_MS: z.coerce.number().int().min(1000).default(470_000),
});

export type Env = z.infer<typeof envSchema>;

let cached: Env | null = null;

export function loadEnv(): Env {
  if (cached) return cached;
  const result = envSchema.safeParse(process.env);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  ${i.path.join('.')}: ${i.message}`)
      .join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  cached = result.data;
  return cached;
}

/** Reset the cached env. Tests use this; production never calls it. */
export function resetEnvCache(): void {
  cached = null;
}

/**
 * Returns true if the orchestrator has enough config to function as
 * a real bot (Bedrock + at least one surface configured).
 * Used by /ready endpoint to distinguish "alive" from "ready to serve."
 *
 * Any Claude model is sufficient (Sonnet preferred, Haiku acceptable).
 * Embed model has its own default.
 */
export function isReadyForTraffic(env: Env): boolean {
  const hasBedrock =
    Boolean(env.BEDROCK_DEFAULT_MODEL) ||
    Boolean(env.BEDROCK_SONNET_MODEL) ||
    Boolean(env.BEDROCK_OPUS_MODEL) ||
    Boolean(env.BEDROCK_HAIKU_MODEL);
  const hasSurface =
    Boolean(env.SLACK_BOT_TOKEN) ||
    Boolean(env.TELEGRAM_TOKENS_JSON);
  return hasBedrock && hasSurface;
}

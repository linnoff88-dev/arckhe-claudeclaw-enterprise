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

/**
 * Optional string that treats Secrets Manager's unpopulated REPLACE_ME
 * placeholder (and empty string) as "not configured". Used for the
 * optional vendor keys injected from the vendor-keys secret: an
 * operator who never populates the secret must get the same behavior
 * as one who never created the key at all.
 */
function optionalNonPlaceholder(): z.ZodEffects<
  z.ZodOptional<z.ZodString>,
  string | undefined,
  string | undefined
> {
  return z
    .string()
    .optional()
    .transform((v) => (!v || v === 'REPLACE_ME' ? undefined : v));
}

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
  // Onboarding I3 (atomic reserve-settle spend ledger, src/lib/cost/*). OFF by
  // default so existing behavior is unchanged until the ledger table + the
  // key-separated KMS MAC key are deployed and validated against a live account.
  CCE_LEDGER_ENABLED: z.string().optional(),
  TABLE_SPEND_LEDGER: z.string().optional(),
  // The separated KMS HMAC key for ledger integrity (I3 key separation). Read
  // only by the auditor principal, NEVER injected into the task env.
  CCE_LEDGER_MAC_KEY_ARN: z.string().optional(),
  // Onboarding I6 (TTL tripwire, infra/lib/tripwire-stack.ts). The grace window
  // in hours before an unverified install auto-destroys, and the install id the
  // tripwire stack is armed for (set by bootstrap; gates the standalone synth).
  CCE_TRIPWIRE_TTL_HOURS: z.string().optional(),
  CCE_TRIPWIRE_INSTALL_ID: z.string().optional(),
  CCE_SCHEDULER_TICK_SEC: z.string().optional(),
  CCE_SCHEDULER_DISABLED: z.string().optional(),
  CCE_TRANSCRIBE_DISABLED: z.string().optional(),
  CCE_PROMPT_CACHE: z.string().optional(),
  CCE_SHOW_FOOTER: z.string().optional(),
  CCE_TIER: z.string().optional(),
  CCE_TIER_LABEL: z.string().optional(),
  CCE_XRAY_ENABLED: z.string().optional(),
  // ── Deployment mode (IaC readiness item 11) ─────────────────────
  // `chat` (default): webhook surfaces are first-class; readiness needs
  // a real surface token. `infra-only`: dashboard-only install — no
  // chat surface required, readiness is model + dashboard auth.
  CCE_DEPLOY_MODE: z.enum(['chat', 'infra-only']).optional(),
  // Knowledge ingestion / embeddings feature flag (Titan grant only
  // probed when enabled). Default on; '0' disables.
  CCE_KNOWLEDGE_ENABLED: z.string().optional(),
  CCE_IMAGE_GEN_ENABLED: z.string().optional(),
  CCE_TTS_ENABLED: z.string().optional(),
  CCE_EMAIL_FROM: z.string().optional(),
  CCE_DASHBOARD_URL: z.string().optional(),
  CCE_SES_CONFIG_SET: z.string().optional(),
  CCE_CANARY_ENABLED: z.string().optional(),

  // ── Update discovery (IaC readiness item 46) ─────────────────────
  // Where the daily backend check looks for new releases (GitHub
  // releases API). DISCOVERY ONLY, never deploy authority: the defaults
  // point at the upstream placeholder repo and only feed the dashboard
  // banner + doctor line.
  CCE_UPSTREAM_OWNER: z.string().optional(),
  CCE_UPSTREAM_REPO: z.string().optional(),
  // Privacy boundary, stated honestly: the update check sends NO payload
  // telemetry, but the HTTPS request itself necessarily reveals this
  // install's egress IP and timing to GitHub. Set to '1' to opt out
  // (air-gapped/strict installs); you lose nothing but the update banner
  // and the doctor line — health/verify never depend on it.
  CCE_UPDATE_CHECK_DISABLED: z.string().optional(),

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
  // Default ('owner') lives in src/lib/identity/owner-alias.ts so zod's
  // inferred type stays optional and existing tests don't have to add it.
  CCE_OWNER_LABEL: z.string().optional(),

  // ── Add-on vendor keys (optional). Tools register themselves only
  // when their required key is present, so a deploy without any of
  // these still boots cleanly. The keys are injected from Secrets
  // Manager at task start; an unpopulated secret injects the
  // REPLACE_ME placeholder, which must read as "not configured" —
  // otherwise the tool registry would arm tools with a garbage key.
  TAVILY_API_KEY: optionalNonPlaceholder(),
  BRAVE_SEARCH_API_KEY: optionalNonPlaceholder(),
  EXA_API_KEY: optionalNonPlaceholder(),
  SERPER_API_KEY: optionalNonPlaceholder(),
  GOOGLE_GEMINI_API_KEY: optionalNonPlaceholder(),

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
  CCE_SECRET_VENDOR_KEYS_ARN: z.string().optional(),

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
  // The Polly TTS knobs below are NO LONGER on the Nova voice path (Nova speaks
  // natively). They drive the greeting "kick" (a short throwaway Polly clip fed
  // to Nova at session start so it greets first — never played to the user), the
  // Telegram voice adapter, AND the spoken narration on the text path (guided
  // routine chips). Keep this a FEMALE en-GB voice matching the 'amy' persona —
  // 'Amy' is Polly's en-GB female neural voice (Brian is male, a mismatch).
  JARVIS_TTS_VOICE_ID: z.string().default('Amy'),
  // 'generative' is the warm, natural-sounding Polly engine (neural sounds more
  // robotic). Amy supports it in us-east-1. JARVIS_TTS_RATE is an SSML prosody
  // rate (e.g. '116%') so text-path narration is brisk rather than slow.
  JARVIS_TTS_ENGINE: z.string().default('generative'),
  JARVIS_TTS_LANGUAGE: z.string().default('en-GB'),
  JARVIS_TTS_RATE: z.string().default('116%'),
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
 * A value "counts" toward readiness only when it is real: empty strings,
 * Secrets Manager's REPLACE_ME placeholder, and template-shaped
 * `<your-...>` values are all rejected (IaC readiness item 11). Without
 * this, a task started against unpopulated secrets reports ready and
 * then 500s on the first turn.
 */
export function isRealConfigValue(value: string | undefined): boolean {
  if (!value) return false;
  const v = value.trim();
  if (v.length === 0) return false;
  if (v === 'REPLACE_ME') return false;
  if (v.startsWith('<') && v.endsWith('>')) return false;
  return true;
}

/**
 * Mode-aware readiness (IaC readiness item 11). Deployment mode comes
 * from CCE_DEPLOY_MODE:
 *   - `chat` (default): Bedrock model + at least one REAL surface token.
 *   - `infra-only`: Bedrock model + dashboard auth; no chat surface
 *     required (dashboard-only install, no webhook surfaces).
 * Used by /ready to distinguish "alive" from "ready to serve" — /ready
 * stays 503 until the mode's requirements are genuinely met.
 *
 * Any Claude model is sufficient (Sonnet preferred, Haiku acceptable).
 * Embed model has its own default.
 */
export function isReadyForTraffic(env: Env): boolean {
  const hasBedrock =
    isRealConfigValue(env.BEDROCK_DEFAULT_MODEL) ||
    isRealConfigValue(env.BEDROCK_SONNET_MODEL) ||
    isRealConfigValue(env.BEDROCK_OPUS_MODEL) ||
    isRealConfigValue(env.BEDROCK_HAIKU_MODEL);
  if (!hasBedrock) return false;

  if (env.CCE_DEPLOY_MODE === 'infra-only') {
    return isRealConfigValue(env.DASHBOARD_TOKEN);
  }

  // chat mode: a Telegram tokens map full of placeholders is not a surface.
  const hasTelegram =
    isRealConfigValue(env.TELEGRAM_TOKENS_JSON) &&
    /[A-Za-z0-9]/.test(env.TELEGRAM_TOKENS_JSON ?? '') &&
    !(env.TELEGRAM_TOKENS_JSON ?? '').includes('REPLACE_ME');
  const hasSurface = isRealConfigValue(env.SLACK_BOT_TOKEN) || hasTelegram;
  return hasSurface;
}

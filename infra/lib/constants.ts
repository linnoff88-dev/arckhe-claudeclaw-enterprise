/**
 * Shared constants used across all CDK stacks.
 * Resource names, tag values, magic strings.
 */

export const APP = 'claudeclaw';
export const APP_LONG = 'claudeclaw-enterprise';

export const TAGS = {
  Application: APP_LONG,
  ManagedBy: 'cdk',
} as const;

// Re-export the literal string so other files can reference it without a
// new import; the storage stack uses this in bucket-name construction.
export { APP as app };

/**
 * Deterministic resource names. We avoid CDK auto-generated hashes
 * so the orchestrator can be configured via env vars without circular
 * dependency on CDK outputs.
 */
export const RESOURCE_NAMES = {
  // ECR
  ecrRepo: `${APP}-orchestrator`,

  // S3 buckets (suffixed with account+region at provision time for global uniqueness)
  configBucket: `${APP}-config`,
  rawBucket: `${APP}-raw`,
  curatedBucket: `${APP}-curated`,
  vectorsStagingBucket: `${APP}-vectors-staging`,
  logsBucket: `${APP}-logs`,
  auditLockBucket: `${APP}-audit-lock`,

  // KMS key aliases
  dataKeyAlias: `alias/${APP}-data`,
  curatedKeyAlias: `alias/${APP}-curated`,
  logsKeyAlias: `alias/${APP}-logs`,

  // DynamoDB tables
  ddb: {
    sessions: `${APP}-sessions`,
    hiveMind: `${APP}-hive-mind`,
    auditLog: `${APP}-audit-log`,
    chatConfig: `${APP}-chat-config`,
    tokenUsage: `${APP}-token-usage`,
    memories: `${APP}-memories`,
    consolidations: `${APP}-consolidations`,
    agentFileHistory: `${APP}-agent-file-history`,
    missionTasks: `${APP}-mission-tasks`,
    scheduledTasks: `${APP}-scheduled-tasks`,
    killSwitches: `${APP}-kill-switches`,
    interAgentTasks: `${APP}-inter-agent-tasks`,
    compactionEvents: `${APP}-compaction-events`,
    queueLease: `${APP}-queue-lease`,
  },

  // ECS / compute
  ecsCluster: `${APP}-cluster`,
  fargateService: `${APP}-service`,
  taskFamily: `${APP}-orchestrator`,

  // ALB
  alb: `${APP}-alb`,
  targetGroup: `${APP}-tg`,

  // Secrets Manager paths
  secrets: {
    slack: `/${APP}/slack`,
    telegram: `/${APP}/telegram`,
    dashboard: `/${APP}/dashboard`,
    dbEncryption: `/${APP}/db-encryption`,
    bedrockGuardrails: `/${APP}/bedrock-guardrails`,
  },

  // Bedrock guardrail
  guardrail: `${APP}-default`,

  // CloudWatch
  logGroupOrchestrator: `/${APP}/orchestrator`,
  logGroupAlb: `/${APP}/alb-access`,
  alertTopic: `${APP}-ops-alerts`,
  cloudTrailName: `${APP}-audit`,

  // SNS / SQS for config invalidation
  configInvalidationTopic: `${APP}-config-invalidation`,
  configInvalidationQueuePrefix: `${APP}-config-invalidation-task-`,
  ingestQueue: `${APP}-ingest`,
} as const;

/**
 * Bedrock model IDs. These are cross-region inference profile IDs which
 * include the `us.` or `eu.` prefix. Actual current IDs resolve at deploy
 * time via `aws bedrock list-inference-profiles`. These defaults are the
 * expected shape, not a guarantee.
 */
export const BEDROCK_MODELS = {
  opus: 'us.anthropic.claude-opus-4-7',
  sonnet: 'us.anthropic.claude-sonnet-4-6',
  haiku: 'us.anthropic.claude-haiku-4-5',
  embedTitanV2: 'amazon.titan-embed-text-v2:0',
} as const;

export type DeployTier = 0 | 1 | 2 | 3;

/**
 * Per-tier resource shape. The setup wizard writes the chosen tier into
 * `DEPLOY_TIER` in the project .env; CDK reads it via `app.ts`.
 *
 * T0 Hobby      — single Fargate, single NAT, 7-day logs, no WAF/CloudFront/X-Ray/Flow Logs
 * T1 Standard   — current production shape: 2x HA, 30-day logs, Flow Logs ON
 * T2 Pro        — autoscale, 90-day logs, WAF, X-Ray
 * T3 Enterprise — T2 + CloudFront, daily DDB export, AWS Config (when D4 lands)
 */
export interface TierShape {
  /** Marketing label. */
  label: string;
  fargateCpu: number;
  fargateMemoryMb: number;
  fargateMinTasks: number;
  fargateMaxTasks: number;
  albIdleTimeoutSec: number;
  natGatewayCount: 1 | 2;
  configCacheTtlSec: number;
  logRetentionDays: 7 | 30 | 90 | 365;
  wafEnabled: boolean;
  cloudFrontEnabled: boolean;
  flowLogsEnabled: boolean;
  xrayEnabled: boolean;
  dailyCostCapDefaultUsd: number;
}

export const TIERS: Record<DeployTier, TierShape> = {
  0: {
    label: 'Hobby',
    fargateCpu: 512,
    fargateMemoryMb: 1024,
    fargateMinTasks: 1,
    fargateMaxTasks: 1,
    albIdleTimeoutSec: 4000,
    natGatewayCount: 1,
    configCacheTtlSec: 300,
    logRetentionDays: 7,
    wafEnabled: false,
    cloudFrontEnabled: false,
    flowLogsEnabled: false,
    xrayEnabled: false,
    dailyCostCapDefaultUsd: 5,
  },
  1: {
    label: 'Standard',
    fargateCpu: 1024,
    fargateMemoryMb: 2048,
    fargateMinTasks: 2,
    fargateMaxTasks: 4,
    albIdleTimeoutSec: 4000,
    natGatewayCount: 2,
    configCacheTtlSec: 300,
    logRetentionDays: 30,
    wafEnabled: false,
    cloudFrontEnabled: false,
    flowLogsEnabled: true,
    xrayEnabled: false,
    dailyCostCapDefaultUsd: 50,
  },
  2: {
    label: 'Pro',
    fargateCpu: 2048,
    fargateMemoryMb: 4096,
    fargateMinTasks: 2,
    fargateMaxTasks: 10,
    albIdleTimeoutSec: 4000,
    // Capped at 2 because the VPC ships with 2 AZs and CDK can't add a
    // 3rd AZ in-place (CIDR re-layout collision). Tripling NAT count
    // would also need 3 AZs; we keep 2/2 here for compatibility and
    // document the trade-off in CloudWatch dashboards.
    natGatewayCount: 2,
    configCacheTtlSec: 300,
    logRetentionDays: 90,
    wafEnabled: true,
    cloudFrontEnabled: false,
    flowLogsEnabled: true,
    xrayEnabled: true,
    dailyCostCapDefaultUsd: 200,
  },
  3: {
    label: 'Enterprise',
    fargateCpu: 2048,
    fargateMemoryMb: 4096,
    fargateMinTasks: 3,
    fargateMaxTasks: 20,
    albIdleTimeoutSec: 4000,
    natGatewayCount: 2,
    configCacheTtlSec: 300,
    logRetentionDays: 365,
    wafEnabled: true,
    cloudFrontEnabled: true,
    flowLogsEnabled: true,
    xrayEnabled: true,
    dailyCostCapDefaultUsd: 1000,
  },
};

/** @deprecated use TIERS[tier]. Kept for back-compat with callers that
 * referenced the old flat object. */
export const TIER_DEFAULTS = TIERS[1];

/**
 * Helper to construct a globally unique bucket name from a logical prefix.
 * Buckets are global; using accountId+region makes the name deterministic
 * and avoids cross-account collisions.
 */
export function bucketName(prefix: string, account: string, region: string): string {
  return `${prefix}-${account}-${region}`;
}

// Convenience re-export for storage-stack's audit lock bucket naming.
export const APP_PREFIX = APP;

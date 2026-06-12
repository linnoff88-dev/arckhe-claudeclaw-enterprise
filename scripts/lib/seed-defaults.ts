/**
 * Runtime-config seed defaults (IaC readiness plan items 8c + 27).
 *
 * Every row here is a (category, key) pair the app code READS from the
 * runtime-config table with a hardcoded fallback default. Seeding writes that
 * default into the table explicitly so a fresh deploy's config state is
 * inspectable (dashboard Config tab, `npm run verify` row checks) instead of
 * implicit in scattered source constants.
 *
 * Contract with the reader (src/lib/state/runtime-config-repo.ts):
 *   - one DDB item per (category, key)
 *   - PK = `CONFIG#<category>`, SK = `<key>` (table key schema PK/SK, see
 *     infra/lib/dynamo-stack.ts RuntimeConfigTable)
 *   - the value lives in a string attribute named `value`, serialized exactly
 *     as the reading call site parses it (Number(...), === 'true',
 *     JSON.parse(...))
 *
 * Rules for adding rows:
 *   - ONLY keys some call site actually reads. Never invent keys.
 *   - The value must equal the reader's hardcoded fallback, so seeding is
 *     behavior-neutral on day one.
 *   - Runtime STATE keys (drift/last_run, cost/watch_last_run,
 *     cost/watch_last_risk_total, COSTREPORTJOB rows, jarvis routine items,
 *     profile/first_name) are deliberately absent: their "default" is
 *     absence semantics, not a tunable.
 */

export interface SeedRow {
  category: string;
  key: string;
  value: string;
  description: string;
}

export const SEED_DEFAULTS: SeedRow[] = [
  // src/lib/state/sessions-repo.ts — DEFAULT_INGEST_EVERY_N = 8; reader is
  // clampIngestEveryN(Number(raw)), clamped to [2, 20].
  {
    category: 'memory',
    key: 'ingest_every_n_turns',
    value: '8',
    description:
      'Memory-ingest cadence: distill the conversation into memory every N turns (clamped 2-20).',
  },
  // src/agent/memory-ingest.ts — DEFAULT_PROMOTE_MIN_CONFIDENCE = 0.6; reader
  // is Number(raw), clamped to [0, 1].
  {
    category: 'memory',
    key: 'hive_promote_min_confidence',
    value: '0.6',
    description:
      'Minimum confidence (0-1) for auto-promoting a distilled fact to the fleet-wide hive.',
  },
  // src/lib/state/cost-cap-repo.ts — runtime override for the daily Bedrock
  // spend cap; fallback chain is CCE_DAILY_COST_CAP_USD env then hardcoded 50.
  // scripts/seed.ts substitutes CCE_DAILY_COST_CAP_USD from the loaded env
  // file (see applyEnvOverrides) so seeding never lowers an env-configured cap.
  {
    category: 'cost',
    key: 'daily_cap_usd',
    value: '50',
    description: 'Daily Bedrock spend cap in USD (runtime override of CCE_DAILY_COST_CAP_USD).',
  },
  // src/workers/cost-watch.ts — `(await getConfig('cost','watch_enabled')) === 'true'`;
  // absent/anything-else means disabled, so 'false' is behavior-neutral.
  {
    category: 'cost',
    key: 'watch_enabled',
    value: 'false',
    description: 'Daily cost-watch worker (budget projection + waste-jump alerts). On when "true".',
  },
  // src/adapters/dashboard/cost.ts (remediationEnabled) — default off,
  // fail-closed; destructive cost remediation stays inert until armed.
  {
    category: 'cost',
    key: 'remediation_enabled',
    value: 'false',
    description: 'Arms destructive cost-remediation actions in the dashboard. On when "true".',
  },
  // src/adapters/dashboard/cost.ts (reportAsyncEnabled) — default off → the
  // cost report uses the synchronous path.
  {
    category: 'cost',
    key: 'report_async_enabled',
    value: 'false',
    description: 'Generate AI cost reports via the async start+poll job path. On when "true".',
  },
  // src/adapters/dashboard/iam-copilot.ts (applyEnabled) — IAM copilot apply
  // gate, default off (drafting only).
  {
    category: 'iam',
    key: 'apply_enabled',
    value: 'false',
    description: 'Arms IAM-copilot apply (mutating IAM writes). On when "true".',
  },
  // src/adapters/dashboard/drift.ts + src/workers/drift-watch.ts — drift watch
  // runs only when exactly 'true'.
  {
    category: 'drift',
    key: 'watch_enabled',
    value: 'false',
    description: 'Daily CloudFormation drift-watch worker. On when "true".',
  },
  // src/lib/mcp/servers-repo.ts (listMcpServers) — JSON array of MCP server
  // configs; absent/unparseable is treated as []. Seed the empty registry.
  {
    category: 'mcp',
    key: 'servers',
    value: '[]',
    description: 'MCP server registry (JSON array of {id,name,url,auth,enabled,agents}).',
  },
  // src/lib/alerting/sns-recipients.ts (readPersistedRecipients) — JSON array
  // of intended alert recipients; absent is treated as [].
  {
    category: 'alerting',
    key: 'recipients',
    value: '[]',
    description: 'Durable intended alert-recipient record (JSON array of {email,addedBy,addedAt}).',
  },
];

/**
 * Behavior-preserving env overrides, applied by the CLI (and the deploy
 * orchestrator) AFTER loading the target .env file. Today there is exactly
 * one: cost/daily_cap_usd mirrors the app's own fallback chain
 * (CCE_DAILY_COST_CAP_USD env, then 50) — without this, seeding the hardcoded
 * 50 into an environment whose env cap is e.g. 1000 would CUT the effective
 * cap, because the runtime-config row wins over the env default.
 */
export function applyEnvOverrides(rows: SeedRow[], env: Record<string, string | undefined>): SeedRow[] {
  return rows.map((row) => {
    if (row.category === 'cost' && row.key === 'daily_cap_usd') {
      const raw = Number(env.CCE_DAILY_COST_CAP_USD ?? '');
      if (Number.isFinite(raw) && raw > 0) return { ...row, value: String(raw) };
    }
    return row;
  });
}

/**
 * Minimal client surface so tests can pass a fake `{ send }` and deploy.ts can
 * pass a real DynamoDBDocumentClient. The command is produced by this module
 * (a lib-dynamodb PutCommand), callers never construct it.
 */
export interface SeedDdbClient {
  send(command: unknown): Promise<unknown>;
}

export interface RunSeedOptions {
  ddbClient: SeedDdbClient;
  tableName: string;
  /** Defaults to SEED_DEFAULTS. Pass applyEnvOverrides(...) output to honor env caps. */
  rows?: SeedRow[];
}

export interface RunSeedResult {
  /** `category/key` ids written by this run. */
  created: string[];
  /** `category/key` ids that already existed and were left untouched. */
  skipped: string[];
}

function isConditionalCheckFailed(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { name?: string }).name === 'ConditionalCheckFailedException'
  );
}

/**
 * Idempotent seed: one conditional PutItem per row, guarded by
 * `attribute_not_exists(PK)` on the addressed (PK, SK) item, so an existing
 * key is NEVER overwritten — operator-tuned values survive re-runs and
 * re-deploys. ConditionalCheckFailedException is the expected "already there"
 * signal and counts as a skip; any other error propagates to the caller.
 *
 * Item shape matches src/lib/state/runtime-config-repo.ts setConfig exactly:
 * { PK: 'CONFIG#<category>', SK: '<key>', value, updatedAt, updatedBy }.
 */
export async function runSeed(opts: RunSeedOptions): Promise<RunSeedResult> {
  // Lazy import keeps the pure data/validation surface of this module usable
  // in unit tests without touching AWS SDK internals at module load.
  const { PutCommand } = await import('@aws-sdk/lib-dynamodb');
  const rows = opts.rows ?? SEED_DEFAULTS;
  const created: string[] = [];
  const skipped: string[] = [];
  for (const row of rows) {
    const id = `${row.category}/${row.key}`;
    const command = new PutCommand({
      TableName: opts.tableName,
      Item: {
        PK: `CONFIG#${row.category}`,
        SK: row.key,
        value: row.value,
        updatedAt: new Date().toISOString(),
        updatedBy: 'seed',
      },
      ConditionExpression: 'attribute_not_exists(PK)',
    });
    try {
      await opts.ddbClient.send(command);
      created.push(id);
    } catch (err) {
      if (isConditionalCheckFailed(err)) {
        skipped.push(id);
        continue;
      }
      throw new Error(
        `seed: PutItem failed for ${id} in ${opts.tableName}: ${
          err instanceof Error ? err.message : String(err)
        }`,
        { cause: err },
      );
    }
  }
  return { created, skipped };
}

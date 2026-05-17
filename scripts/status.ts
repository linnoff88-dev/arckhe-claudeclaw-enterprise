/**
 * ClaudeClaw Enterprise — Status Check
 *
 * Runs every health gate sequentially and emits a colored report.
 * Returns exit code 1 if any check fails, so CI/cron can detect drift.
 *
 * Session 1 scope: offline-capable checks (AWS creds, region, Bedrock
 * access, Docker, .env presence). Checks that require deployed infra
 * (Fargate task health, DDB table status, ALB reachability) print as
 * skipped until session 2 wires them up.
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  getCallerIdentity,
  listClaudeInferenceProfiles,
  classifyBedrockError,
} from './lib/aws-checks.js';
import { checkDocker } from './lib/docker-check.js';
import { bold, cyan, dim, fail, gray, ok, red, warn, yellow } from './lib/ansi.js';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(__filename));
const envPath = join(repoRoot, '.env');

type CheckStatus = 'ok' | 'warn' | 'fail' | 'skip';

interface CheckResult {
  name: string;
  status: CheckStatus;
  detail?: string;
  remedy?: string;
}

const results: CheckResult[] = [];

function record(name: string, status: CheckStatus, detail?: string, remedy?: string): void {
  results.push({ name, status, detail, remedy });
}

function loadEnvFile(): Record<string, string> {
  if (!existsSync(envPath)) return {};
  const text = readFileSync(envPath, 'utf-8');
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}

async function run(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log('\n' + bold('ClaudeClaw Enterprise · Status'));
  // eslint-disable-next-line no-console
  console.log(gray('─'.repeat(36)));

  const env = { ...process.env, ...loadEnvFile() };

  // ── .env presence ─────────────────────────────────────────────
  if (existsSync(envPath)) {
    record('.env file', 'ok', envPath);
  } else {
    record(
      '.env file',
      'warn',
      `not found at ${envPath}`,
      'run `npm run setup` to generate',
    );
  }

  // ── AWS credentials ───────────────────────────────────────────
  let region = env.AWS_REGION ?? env.AWS_DEFAULT_REGION ?? 'us-east-1';
  let awsOk = false;
  try {
    const identity = await getCallerIdentity(region);
    record('AWS credentials', 'ok', `account ${identity.account}`);
    awsOk = true;
    if (identity.arn.endsWith(':root')) {
      record(
        'IAM principal',
        'warn',
        'root account in use',
        'create an IAM admin user',
      );
    }
  } catch (err) {
    const e = err as { message?: string };
    record(
      'AWS credentials',
      'fail',
      e.message ?? String(err),
      'run `aws configure` or set AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY',
    );
  }

  // ── AWS region ────────────────────────────────────────────────
  if (awsOk) {
    record('AWS region', 'ok', region);
  } else {
    record('AWS region', 'skip', '(skipped: no AWS creds)');
  }

  // ── Bedrock access ────────────────────────────────────────────
  if (awsOk) {
    try {
      const profiles = await listClaudeInferenceProfiles(region);
      if (!profiles.haiku) {
        record(
          'Bedrock model access',
          'fail',
          'no Claude Haiku profile in this region',
          'request model access at https://console.aws.amazon.com/bedrock/home#/modelaccess',
        );
      } else {
        const found: string[] = [];
        if (profiles.opus) found.push('Opus');
        if (profiles.sonnet) found.push('Sonnet');
        if (profiles.haiku) found.push('Haiku');
        record('Bedrock model access', 'ok', found.join(', ') + ' available');
      }
    } catch (err) {
      const cls = classifyBedrockError(err);
      record('Bedrock model access', 'fail', `${cls.code}: ${cls.raw}`, cls.remedy);
    }
  } else {
    record('Bedrock model access', 'skip', '(skipped: no AWS creds)');
  }

  // ── Docker ────────────────────────────────────────────────────
  const docker = await checkDocker();
  if (docker.running) {
    record('Docker engine', 'ok', docker.version ?? 'unknown version');
  } else if (docker.installed) {
    record(
      'Docker engine',
      'fail',
      docker.error ?? 'not running',
      'start Docker Desktop',
    );
  } else {
    record(
      'Docker engine',
      'fail',
      'docker binary not found',
      'install Docker: https://docs.docker.com/get-docker/',
    );
  }

  // ── CDK toolkit ───────────────────────────────────────────────
  // Heuristic only: check that the CDKToolkit stack exists by trying to
  // describe it via the AWS SDK. We don't actually run `cdk` here because
  // the deploy script handles bootstrap automatically.
  // Session 2: real describe-stacks check via CloudFormationClient.
  record('CDK toolkit', 'skip', '(checked at deploy time)');

  // ── Fargate task health ───────────────────────────────────────
  record('Fargate service', 'skip', '(not yet deployed in session 1)');

  // ── DynamoDB tables ───────────────────────────────────────────
  record('DynamoDB tables', 'skip', '(not yet deployed in session 1)');

  // ── ALB ───────────────────────────────────────────────────────
  record('ALB reachability', 'skip', '(not yet deployed in session 1)');

  // ── Slack token validity (if present) ─────────────────────────
  if (env.SLACK_BOT_TOKEN) {
    record('Slack token', 'skip', '(validation lands in session 2 with the Slack adapter)');
  } else {
    record('Slack token', 'skip', 'not configured');
  }

  // ── Telegram bot connectivity (if present) ────────────────────
  if (env.TELEGRAM_TOKENS_JSON) {
    record('Telegram tokens', 'skip', '(validation lands in session 2 with the Telegram adapter)');
  } else {
    record('Telegram tokens', 'skip', 'not configured');
  }

  printReport();
}

function printReport(): void {
  const padName = Math.max(...results.map((r) => r.name.length));
  let hasFailure = false;

  for (const r of results) {
    const indicator =
      r.status === 'ok'
        ? ok('')
        : r.status === 'warn'
          ? warn('')
          : r.status === 'skip'
            ? `${cyan('·')} `
            : fail('');
    const line = `  ${indicator.trimEnd().padEnd(2, ' ')}${r.name.padEnd(padName + 2, ' ')}${dim(r.detail ?? '')}`;
    // eslint-disable-next-line no-console
    console.log(line);
    if (r.remedy) {
      // eslint-disable-next-line no-console
      console.log(`     ${dim('→ ' + r.remedy)}`);
    }
    if (r.status === 'fail') hasFailure = true;
  }

  // eslint-disable-next-line no-console
  console.log(gray('─'.repeat(36)));
  if (hasFailure) {
    // eslint-disable-next-line no-console
    console.log(red(bold('Some checks failed.')));
    process.exit(1);
  } else if (results.some((r) => r.status === 'warn')) {
    // eslint-disable-next-line no-console
    console.log(yellow('All required checks passed (with warnings).'));
  } else {
    // eslint-disable-next-line no-console
    console.log(bold('All systems go.'));
  }
}

run().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(red('\nfatal error during status check:'));
  // eslint-disable-next-line no-console
  console.error(err);
  process.exit(1);
});

/**
 * ClaudeClaw Enterprise — Setup Wizard
 *
 * Twelve-question interactive setup. Each question must enable the next.
 * Hard gates exit non-zero so CI can detect a broken bootstrap.
 *
 * Session 1 scope: Q1 through Q4 are fully implemented.
 *   Q1 AWS credentials check (passive, hard gate)
 *   Q2 AWS region confirmation
 *   Q3 Bedrock model access verification (real InvokeModel call)
 *   Q4 Docker daemon check (hard gate)
 *
 * Q5-Q12 are stubbed out and will land in session 2 alongside the
 * deploy script.
 */

import { writeFileSync, existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dirname } from 'node:path';
import {
  ask,
  confirm,
  spinner,
  closePrompt,
} from './lib/prompt.js';
import { bold, cyan, dim, fail, gray, info, ok, red, section, warn, yellow } from './lib/ansi.js';
import {
  getCallerIdentity,
  listClaudeInferenceProfiles,
  pingBedrockModel,
  classifyBedrockError,
} from './lib/aws-checks.js';
import { checkDocker } from './lib/docker-check.js';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(__filename));
const envPath = join(repoRoot, '.env');

interface SetupState {
  awsAccountId?: string;
  awsRegion?: string;
  callerArn?: string;
  bedrockHaikuModel?: string;
  bedrockSonnetModel?: string;
  bedrockOpusModel?: string;
  dockerVersion?: string;
  // Q5-Q12 fields land in session 2
}

const banner = `
${cyan('   ████████  ██')}
${cyan('  ██░░░░░░  ██░░██  ')}${bold('ClaudeClaw Enterprise')}
${cyan('  ██   ██  ████░░  ')}${dim('Bedrock-native AI orchestrator')}
${cyan('   ████████  ██░░')}
`;

async function main(): Promise<void> {
  // eslint-disable-next-line no-console
  console.log(banner);

  if (existsSync(envPath)) {
    // eslint-disable-next-line no-console
    console.log(warn(`Found existing .env at ${envPath}`));
    const overwrite = await confirm('Continue setup and merge into existing .env?', true);
    if (!overwrite) {
      // eslint-disable-next-line no-console
      console.log(info('Setup cancelled. No changes made.'));
      closePrompt();
      return;
    }
  }

  const state: SetupState = {};

  // Q1 ─ AWS credentials ────────────────────────────────────────────
  section('Q1 / 12 · AWS credentials');
  {
    const stop = spinner('detecting AWS identity');
    try {
      const probeRegion = process.env.AWS_REGION ?? 'us-east-1';
      const identity = await getCallerIdentity(probeRegion);
      stop(
        ok(
          `account ${bold(identity.account)} · ${dim(identity.arn)}`,
        ),
      );
      state.awsAccountId = identity.account;
      state.callerArn = identity.arn;
      if (identity.arn.endsWith(':root')) {
        // eslint-disable-next-line no-console
        console.log(
          warn(
            'You are using the AWS root account. Consider creating an IAM user with AdministratorAccess for this deployment.',
          ),
        );
      }
    } catch (err) {
      stop(fail('AWS credentials not configured or invalid'));
      const e = err as { message?: string };
      // eslint-disable-next-line no-console
      console.log(dim(`  ${e.message ?? String(err)}`));
      // eslint-disable-next-line no-console
      console.log(
        info(
          'Fix: run `aws configure` to set credentials, or set AWS_ACCESS_KEY_ID + AWS_SECRET_ACCESS_KEY + AWS_DEFAULT_REGION.',
        ),
      );
      closePrompt();
      process.exit(1);
    }
  }

  // Q2 ─ AWS region ─────────────────────────────────────────────────
  section('Q2 / 12 · AWS region');
  {
    const detected = process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1';
    const region = await ask('Region for ClaudeClaw Enterprise?', detected);
    if (!/^[a-z]{2}-[a-z]+-\d$/.test(region)) {
      // eslint-disable-next-line no-console
      console.log(fail(`'${region}' does not look like a valid AWS region.`));
      closePrompt();
      process.exit(1);
    }
    state.awsRegion = region;
    const supported = ['us-east-1', 'us-west-2', 'eu-west-1', 'eu-central-1', 'ap-northeast-1'];
    if (!supported.includes(region)) {
      // eslint-disable-next-line no-console
      console.log(
        warn(
          `Bedrock coverage outside ${supported.join(', ')} is sparser. Verify model availability before proceeding.`,
        ),
      );
    } else {
      // eslint-disable-next-line no-console
      console.log(ok(`region ${bold(region)}`));
    }
  }

  // Q3 ─ Bedrock model access ───────────────────────────────────────
  section('Q3 / 12 · Bedrock model access');
  {
    const region = state.awsRegion!;
    const listStop = spinner(`listing Claude inference profiles in ${region}`);
    let profiles;
    try {
      profiles = await listClaudeInferenceProfiles(region);
    } catch (err) {
      listStop(fail('failed to list inference profiles'));
      const cls = classifyBedrockError(err);
      // eslint-disable-next-line no-console
      console.log(dim(`  ${cls.code}: ${cls.raw}`));
      // eslint-disable-next-line no-console
      console.log(info(`Fix: ${cls.remedy}`));
      closePrompt();
      process.exit(1);
    }
    listStop(ok(`found ${profiles.all.length} Claude inference profile(s)`));

    if (!profiles.haiku) {
      // eslint-disable-next-line no-console
      console.log(fail('No Claude Haiku profile found in this region.'));
      // eslint-disable-next-line no-console
      console.log(
        info('Enable Anthropic model access in the Bedrock console for this region: ') +
          cyan('https://console.aws.amazon.com/bedrock/home#/modelaccess'),
      );
      closePrompt();
      process.exit(1);
    }

    const haikuId =
      profiles.haiku.inferenceProfileId ?? profiles.haiku.inferenceProfileArn ?? '';
    if (!haikuId) {
      // eslint-disable-next-line no-console
      console.log(fail('Haiku profile has no usable identifier.'));
      closePrompt();
      process.exit(1);
    }

    const pingStop = spinner(
      `invoking ${profiles.haiku.inferenceProfileName} to confirm model access`,
    );
    try {
      const { outputText, latencyMs } = await pingBedrockModel(region, haikuId);
      pingStop(
        ok(
          `model access confirmed · ${dim(`${latencyMs}ms · "${outputText.slice(0, 40)}"`)}`,
        ),
      );
    } catch (err) {
      pingStop(fail('InvokeModel failed'));
      const cls = classifyBedrockError(err);
      // eslint-disable-next-line no-console
      console.log(dim(`  ${cls.code}: ${cls.raw}`));
      // eslint-disable-next-line no-console
      console.log(info(`Fix: ${cls.remedy}`));
      closePrompt();
      process.exit(1);
    }

    state.bedrockHaikuModel = haikuId;
    state.bedrockSonnetModel =
      profiles.sonnet?.inferenceProfileId ?? profiles.sonnet?.inferenceProfileArn;
    state.bedrockOpusModel =
      profiles.opus?.inferenceProfileId ?? profiles.opus?.inferenceProfileArn;

    const lines = [
      profiles.opus
        ? ok(`Opus  · ${profiles.opus.inferenceProfileName}`)
        : warn('Opus  · not available (request model access)'),
      profiles.sonnet
        ? ok(`Sonnet · ${profiles.sonnet.inferenceProfileName}`)
        : warn('Sonnet · not available (request model access)'),
      ok(`Haiku · ${profiles.haiku.inferenceProfileName}`),
    ];
    lines.forEach((l) => {
      // eslint-disable-next-line no-console
      console.log('  ' + l);
    });
  }

  // Q4 ─ Docker daemon ──────────────────────────────────────────────
  section('Q4 / 12 · Docker');
  {
    const stop = spinner('checking docker daemon');
    const status = await checkDocker();
    if (!status.installed) {
      stop(fail('docker binary not found'));
      // eslint-disable-next-line no-console
      console.log(info('Install Docker Desktop: https://docs.docker.com/get-docker/'));
      closePrompt();
      process.exit(1);
    }
    if (!status.running) {
      stop(fail('docker installed but daemon not running'));
      // eslint-disable-next-line no-console
      console.log(dim(`  ${status.error ?? ''}`));
      // eslint-disable-next-line no-console
      console.log(info('Start Docker Desktop (or the daemon) and re-run setup.'));
      closePrompt();
      process.exit(1);
    }
    stop(ok(`docker engine ${bold(status.version ?? 'unknown')}`));
    state.dockerVersion = status.version;
  }

  // Q5-Q12 land in session 2.
  section('Q5-Q12 / 12');
  // eslint-disable-next-line no-console
  console.log(
    yellow(
      '  remaining questions (ECR repo, tier, Slack tokens, Telegram tokens, dashboard token, deployment bucket, config dir, artifact write) ship in session 2',
    ),
  );

  // Write partial .env so subsequent sessions/scripts can pick up progress
  writePartialEnv(state);
  // eslint-disable-next-line no-console
  console.log('\n' + ok(`wrote partial .env to ${dim(envPath)}`));
  // eslint-disable-next-line no-console
  console.log(info('Run `npm run status` to verify your environment.'));

  closePrompt();
}

function writePartialEnv(state: SetupState): void {
  const existing: Record<string, string> = existsSync(envPath)
    ? parseEnvFile(readFileSync(envPath, 'utf-8'))
    : {};

  const updated: Record<string, string> = { ...existing };
  if (state.awsAccountId) updated.AWS_ACCOUNT_ID = state.awsAccountId;
  if (state.awsRegion) updated.AWS_REGION = state.awsRegion;
  if (state.bedrockOpusModel) updated.BEDROCK_OPUS_MODEL = state.bedrockOpusModel;
  if (state.bedrockSonnetModel) {
    updated.BEDROCK_SONNET_MODEL = state.bedrockSonnetModel;
    updated.BEDROCK_DEFAULT_MODEL = state.bedrockSonnetModel;
  }
  if (state.bedrockHaikuModel) updated.BEDROCK_HAIKU_MODEL = state.bedrockHaikuModel;

  const lines = [
    '# ClaudeClaw Enterprise · generated by setup wizard',
    `# Last updated: ${new Date().toISOString()}`,
    '',
  ];
  Object.entries(updated).forEach(([k, v]) => {
    if (v != null && v !== '') lines.push(`${k}=${v}`);
  });
  writeFileSync(envPath, lines.join('\n') + '\n', { mode: 0o600 });
}

function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(red('\nfatal error during setup:'));
  // eslint-disable-next-line no-console
  console.error(err);
  closePrompt();
  process.exit(1);
});

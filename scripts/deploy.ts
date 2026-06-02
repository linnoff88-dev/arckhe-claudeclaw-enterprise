/**
 * ClaudeClaw Enterprise — Deploy CLI
 *
 * Single linear pipeline. Each step prints its outcome before starting
 * the next. The pipeline is idempotent so re-running after a failure
 * picks up cleanly.
 *
 *   1. Pre-check (subset of `npm run status`)
 *   2. CDK bootstrap detection, auto-run if missing
 *   3. Docker build of the orchestrator image
 *   4. ECR login + push (with retry on transient failures)
 *   5. CONFIRMATION GATE (this is the Tier B money gate)
 *   6. `cdk deploy --all` with outputs file
 *   7. Parse outputs, update .env, write deployment manifest to S3
 *   8. Print post-deploy instructions (Slack URL to paste, Telegram webhook auto-set option)
 *   9. ALB health poll (up to 5 minutes)
 *
 * Re-runs without --yes always require interactive confirmation at step 5.
 */

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ask, confirm, spinner, closePrompt } from './lib/prompt.js';
import { bold, cyan, dim, fail, gray, info, ok, red, section, warn, yellow } from './lib/ansi.js';
import { run, capture, pipe } from './lib/shell.js';
import { getCallerIdentity } from './lib/aws-checks.js';
import { checkDocker } from './lib/docker-check.js';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(__filename));

// --env=staging|prod|<name> picks which env file to load.
// prod (default)  → .env
// staging         → .env.staging
// any other value → .env.<value>
function resolveEnvFile(): { name: string; path: string; outputsPath: string } {
  const flag = process.argv.find((a) => a.startsWith('--env='))?.split('=')[1] ?? 'prod';
  const fileName = flag === 'prod' ? '.env' : `.env.${flag}`;
  const outputsName = flag === 'prod' ? 'cdk-outputs.json' : `cdk-outputs.${flag}.json`;
  return {
    name: flag,
    path: join(repoRoot, fileName),
    outputsPath: join(repoRoot, outputsName),
  };
}
const envSpec = resolveEnvFile();
const envPath = envSpec.path;
const outputsPath = envSpec.outputsPath;

interface EnvBag {
  AWS_ACCOUNT_ID: string;
  AWS_REGION: string;
  ECR_REPO_NAME: string;
  CDK_STACK_NAME: string;
  DEPLOY_TIER: string;
  DEPLOY_MANIFEST_BUCKET: string;
  [k: string]: string;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const skipConfirm = args.includes('--yes') || args.includes('-y');
  const imageOnly = args.includes('--image-only');
  const tierArg = args.find((a) => a.startsWith('--tier='))?.split('=')[1];

  // eslint-disable-next-line no-console
  console.log('\n' + bold(`ClaudeClaw Enterprise · Deploy (${envSpec.name})`));
  // eslint-disable-next-line no-console
  console.log(gray('─'.repeat(36)));

  const env = await preCheck(tierArg);
  if (!imageOnly) {
    await ensureCdkBootstrap(env);
  }
  const imageTag = await dockerBuild(env);
  await ecrLoginAndPush(env, imageTag);

  if (imageOnly) {
    // eslint-disable-next-line no-console
    console.log('\n' + ok('image-only deploy complete'));
    // eslint-disable-next-line no-console
    console.log(info('Rolling Fargate task with new image: `aws ecs update-service`'));
    await rollFargateService(env);
    await webhookSmokeTest(env);
    closePrompt();
    return;
  }

  await confirmationGate(env, skipConfirm);
  const outputs = await cdkDeploy(env);
  await populateSecrets(env);
  await writeDeployManifest(env, imageTag, outputs);
  await postDeployInstructions(env, outputs);
  await waitForAlbHealthy(outputs);
  await webhookSmokeTest(env);

  // eslint-disable-next-line no-console
  console.log('\n' + bold('Deploy complete.'));
  // eslint-disable-next-line no-console
  console.log(info('Run `npm run status` to verify health.'));
  closePrompt();
}

// ─────────────────────────────────────────────────────────────────────
// Pre-check
// ─────────────────────────────────────────────────────────────────────
async function preCheck(tierOverride?: string): Promise<EnvBag> {
  section('Pre-check');
  if (!existsSync(envPath)) {
    // eslint-disable-next-line no-console
    console.log(
      fail(
        `No env file at ${envPath}. ` +
          (envSpec.name === 'prod'
            ? 'Run `npm run setup` first.'
            : `Create it by copying .env.staging.example or following docs/staging.md.`),
      ),
    );
    closePrompt();
    process.exit(1);
  }
  const env = parseEnvFile(readFileSync(envPath, 'utf-8')) as EnvBag;
  const required = [
    'AWS_ACCOUNT_ID',
    'AWS_REGION',
    'ECR_REPO_NAME',
    'CDK_STACK_NAME',
  ];
  for (const k of required) {
    if (!env[k]) {
      // eslint-disable-next-line no-console
      console.log(fail(`Missing required env var ${k}. Re-run \`npm run setup\`.`));
      closePrompt();
      process.exit(1);
    }
  }
  if (tierOverride && ['0', '1', '2'].includes(tierOverride)) {
    env.DEPLOY_TIER = tierOverride;
  }
  // eslint-disable-next-line no-console
  console.log(ok(`account ${env.AWS_ACCOUNT_ID} · region ${env.AWS_REGION} · tier ${env.DEPLOY_TIER ?? '1'}`));

  // AWS creds sanity
  const stop = spinner('verifying AWS credentials');
  try {
    await getCallerIdentity(env.AWS_REGION);
    stop(ok('AWS credentials valid'));
  } catch (err) {
    const e = err as { message?: string };
    stop(fail(`AWS credentials invalid: ${e.message ?? err}`));
    closePrompt();
    process.exit(1);
  }

  // Docker
  const dock = await checkDocker();
  if (!dock.running) {
    // eslint-disable-next-line no-console
    console.log(fail('Docker daemon not running.'));
    closePrompt();
    process.exit(1);
  }
  // eslint-disable-next-line no-console
  console.log(ok(`docker engine ${dock.version ?? 'ok'}`));

  return env;
}

// ─────────────────────────────────────────────────────────────────────
// CDK bootstrap detection
// ─────────────────────────────────────────────────────────────────────
async function ensureCdkBootstrap(env: EnvBag): Promise<void> {
  section('CDK bootstrap');
  const stop = spinner('checking for CDKToolkit stack');
  const { code, stderr } = await capture('aws', [
    'cloudformation',
    'describe-stacks',
    '--stack-name',
    'CDKToolkit',
    '--region',
    env.AWS_REGION,
  ]);
  if (code === 0) {
    stop(ok('CDK toolkit already bootstrapped'));
    return;
  }
  if (/does not exist/i.test(stderr)) {
    stop(warn('CDK toolkit not bootstrapped. Running bootstrap...'));
    const bootCode = await run(
      'npx',
      ['cdk', 'bootstrap', `aws://${env.AWS_ACCOUNT_ID}/${env.AWS_REGION}`],
      { cwd: repoRoot },
    );
    if (bootCode !== 0) {
      // eslint-disable-next-line no-console
      console.log(fail('cdk bootstrap failed'));
      closePrompt();
      process.exit(1);
    }
    // eslint-disable-next-line no-console
    console.log(ok('CDK bootstrap complete'));
    return;
  }
  stop(fail(`unexpected error: ${stderr.trim()}`));
  closePrompt();
  process.exit(1);
}

// ─────────────────────────────────────────────────────────────────────
// Docker build
// ─────────────────────────────────────────────────────────────────────
async function dockerBuild(env: EnvBag): Promise<string> {
  section('Docker build');
  const gitSha = await currentGitSha();
  const tag = gitSha || new Date().toISOString().replace(/[:.]/g, '-');
  const localImage = `${env.ECR_REPO_NAME}:${tag}`;
  // eslint-disable-next-line no-console
  console.log(info(`building ${localImage}`));
  const code = await run(
    'docker',
    [
      'build',
      '-t',
      localImage,
      '--build-arg',
      `DEPLOY_TIER=${env.DEPLOY_TIER ?? '1'}`,
      '-f',
      'Dockerfile',
      '.',
    ],
    { cwd: repoRoot },
  );
  if (code !== 0) {
    // eslint-disable-next-line no-console
    console.log(fail('docker build failed'));
    closePrompt();
    process.exit(1);
  }
  // eslint-disable-next-line no-console
  console.log(ok(`image built · tag ${bold(tag)}`));
  return tag;
}

async function currentGitSha(): Promise<string | null> {
  const { code, stdout } = await capture('git', ['rev-parse', '--short=12', 'HEAD'], {
    cwd: repoRoot,
  });
  return code === 0 ? stdout.trim() : null;
}

// ─────────────────────────────────────────────────────────────────────
// ECR push
// ─────────────────────────────────────────────────────────────────────
async function ecrLoginAndPush(env: EnvBag, tag: string): Promise<void> {
  section('ECR push');
  const ecrHost = `${env.AWS_ACCOUNT_ID}.dkr.ecr.${env.AWS_REGION}.amazonaws.com`;

  // Ensure repo exists (idempotent create)
  const desc = await capture('aws', [
    'ecr',
    'describe-repositories',
    '--repository-names',
    env.ECR_REPO_NAME,
    '--region',
    env.AWS_REGION,
  ]);
  if (desc.code !== 0) {
    // eslint-disable-next-line no-console
    console.log(info(`creating ECR repo ${env.ECR_REPO_NAME}`));
    const created = await run('aws', [
      'ecr',
      'create-repository',
      '--repository-name',
      env.ECR_REPO_NAME,
      '--image-scanning-configuration',
      'scanOnPush=true',
      '--region',
      env.AWS_REGION,
    ]);
    if (created !== 0) {
      // eslint-disable-next-line no-console
      console.log(fail('failed to create ECR repository'));
      closePrompt();
      process.exit(1);
    }
  }

  // Login
  const loginCode = await pipe(
    { cmd: 'aws', args: ['ecr', 'get-login-password', '--region', env.AWS_REGION] },
    {
      cmd: 'docker',
      args: ['login', '--username', 'AWS', '--password-stdin', ecrHost],
    },
  );
  if (loginCode !== 0) {
    // eslint-disable-next-line no-console
    console.log(fail('docker login to ECR failed'));
    closePrompt();
    process.exit(1);
  }
  // eslint-disable-next-line no-console
  console.log(ok(`logged in to ${ecrHost}`));

  // Tag and push
  const localImage = `${env.ECR_REPO_NAME}:${tag}`;
  const remoteSha = `${ecrHost}/${env.ECR_REPO_NAME}:${tag}`;
  const remoteLatest = `${ecrHost}/${env.ECR_REPO_NAME}:latest`;

  await run('docker', ['tag', localImage, remoteSha]);
  await run('docker', ['tag', localImage, remoteLatest]);

  // Push with up to 3 retries on transient failures
  for (let i = 1; i <= 3; i++) {
    const code = await run('docker', ['push', remoteSha]);
    if (code === 0) break;
    if (i === 3) {
      // eslint-disable-next-line no-console
      console.log(fail('docker push failed after 3 attempts'));
      closePrompt();
      process.exit(1);
    }
    // eslint-disable-next-line no-console
    console.log(warn(`push attempt ${i} failed, retrying in 10s`));
    await sleep(10_000);
  }
  await run('docker', ['push', remoteLatest]);
  // eslint-disable-next-line no-console
  console.log(ok(`pushed ${bold(remoteSha)}`));
}

// ─────────────────────────────────────────────────────────────────────
// Confirmation gate (Tier B money gate)
// ─────────────────────────────────────────────────────────────────────
async function confirmationGate(env: EnvBag, skipConfirm: boolean): Promise<void> {
  section('Confirmation · this is the money gate');
  // eslint-disable-next-line no-console
  console.log(
    [
      `  ${dim('account ')}${bold(env.AWS_ACCOUNT_ID)}`,
      `  ${dim('region  ')}${bold(env.AWS_REGION)}`,
      `  ${dim('stack   ')}${bold(env.CDK_STACK_NAME)}`,
      `  ${dim('tier    ')}${bold(env.DEPLOY_TIER ?? '1')}`,
    ].join('\n'),
  );
  // eslint-disable-next-line no-console
  console.log(
    '\n' +
      yellow(
        '  A first deploy creates ALB + NAT + VPC endpoints + DynamoDB + KMS + Fargate.\n  Approximate monthly fixed cost: $140 + Bedrock token spend.\n  Resources are RETAINED on stack destroy and require manual deletion.',
      ),
  );
  if (skipConfirm) {
    // eslint-disable-next-line no-console
    console.log(dim('  --yes flag set, proceeding without prompt'));
    return;
  }
  const proceed = await confirm('\nProceed with cdk deploy?', false);
  if (!proceed) {
    // eslint-disable-next-line no-console
    console.log(info('Deploy aborted. Image was already pushed to ECR; re-run when ready.'));
    closePrompt();
    process.exit(0);
  }
}

// ─────────────────────────────────────────────────────────────────────
// cdk deploy
// ─────────────────────────────────────────────────────────────────────
async function cdkDeploy(env: EnvBag): Promise<Record<string, Record<string, string>>> {
  section('cdk deploy');
  if (existsSync(outputsPath)) {
    writeFileSync(outputsPath, '{}'); // clear stale outputs
  }
  const code = await run(
    'npx',
    [
      'cdk',
      'deploy',
      '--all',
      '--require-approval',
      'never',
      '--outputs-file',
      outputsPath,
    ],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        CDK_DEFAULT_ACCOUNT: env.AWS_ACCOUNT_ID,
        CDK_DEFAULT_REGION: env.AWS_REGION,
        DEPLOY_TIER: env.DEPLOY_TIER ?? '1',
        CDK_STACK_NAME: env.CDK_STACK_NAME,
        // Suffix every named resource (`claudeclaw[-suffix]-*`) so staging
        // can sit alongside prod in the same account without collisions.
        // Empty for prod (default), `staging` for staging.
        CCE_NAME_SUFFIX: envSpec.name === 'prod' ? '' : envSpec.name,
        // Forward Bedrock model IDs so the compute stack can inject them
        // into the task definition. Without these forwards, the
        // `process.env.BEDROCK_*` reads in `compute-stack.ts` would be undefined.
        BEDROCK_OPUS_MODEL: env.BEDROCK_OPUS_MODEL ?? '',
        BEDROCK_SONNET_MODEL: env.BEDROCK_SONNET_MODEL ?? '',
        BEDROCK_DEFAULT_MODEL:
          env.BEDROCK_DEFAULT_MODEL ?? env.BEDROCK_SONNET_MODEL ?? env.BEDROCK_HAIKU_MODEL ?? '',
        BEDROCK_HAIKU_MODEL: env.BEDROCK_HAIKU_MODEL ?? '',
        BEDROCK_OPUS_1M_MODEL: env.BEDROCK_OPUS_1M_MODEL ?? '',
        BEDROCK_SONNET_1M_MODEL: env.BEDROCK_SONNET_1M_MODEL ?? '',
        BEDROCK_EMBED_MODEL: env.BEDROCK_EMBED_MODEL ?? 'amazon.titan-embed-text-v2:0',
        // Optional ACM cert for HTTPS listener (Block 2 C7)
        ACM_CERT_ARN: env.ACM_CERT_ARN ?? '',
        // Optional domain name. If set, CDK auto-issues cert + DNS record
        // via Route 53 (requires the apex zone to be in Route 53).
        DOMAIN_NAME: env.DOMAIN_NAME ?? '',
        CCE_CODEBUILD_ENABLED: env.CCE_CODEBUILD_ENABLED ?? '',
        // Opt-in IAM-copilot write grant (default off). Set CCE_IAM_COPILOT_WRITE=1
        // in .env to keep the in-dashboard IAM-apply capability across deploys;
        // without it iam-stack omits the write grant (and a clean deploy drops it).
        CCE_IAM_COPILOT_WRITE: env.CCE_IAM_COPILOT_WRITE ?? '',
        CCE_GITHUB_OWNER: env.CCE_GITHUB_OWNER ?? 'earlyaidopters',
        CCE_GITHUB_REPO: env.CCE_GITHUB_REPO ?? 'claudeclaw-enterprise',
        CCE_GITHUB_BRANCH: env.CCE_GITHUB_BRANCH ?? 'main',
      },
    },
  );
  if (code !== 0) {
    // eslint-disable-next-line no-console
    console.log(fail('cdk deploy failed. Inspect CloudFormation events:'));
    // eslint-disable-next-line no-console
    console.log(
      info(`aws cloudformation describe-stack-events --stack-name ${env.CDK_STACK_NAME}-Compute --region ${env.AWS_REGION}`),
    );
    closePrompt();
    process.exit(1);
  }
  if (!existsSync(outputsPath)) {
    // eslint-disable-next-line no-console
    console.log(fail('cdk-outputs.json missing after deploy'));
    closePrompt();
    process.exit(1);
  }
  return JSON.parse(readFileSync(outputsPath, 'utf-8')) as Record<string, Record<string, string>>;
}

// ─────────────────────────────────────────────────────────────────────
// Populate Secrets Manager values from .env
// ─────────────────────────────────────────────────────────────────────
async function populateSecrets(env: EnvBag): Promise<void> {
  section('Populating Secrets Manager from .env');
  // Secret paths follow `/claudeclaw[-suffix]/...`. CCE_NAME_SUFFIX is
  // empty for prod and `staging` for the staging env (set above before
  // any cdk command). We mirror that here so this script writes to the
  // matching path.
  const nameSuffix = process.env.CCE_NAME_SUFFIX ?? '';
  const secretBase = nameSuffix ? `/claudeclaw-${nameSuffix}` : '/claudeclaw';
  const writes: Array<{ secretId: string; value: string; label: string }> = [];

  // Slack
  if (env.SLACK_BOT_TOKEN || env.SLACK_SIGNING_SECRET || env.SLACK_APP_TOKEN) {
    writes.push({
      secretId: `${secretBase}/slack`,
      value: JSON.stringify({
        bot_token: env.SLACK_BOT_TOKEN ?? '',
        signing_secret: env.SLACK_SIGNING_SECRET ?? '',
        app_token: env.SLACK_APP_TOKEN ?? '',
      }),
      label: 'Slack',
    });
  }

  // Telegram (tokens map + webhook secret as separate fields)
  if (env.TELEGRAM_TOKENS_JSON || env.TELEGRAM_WEBHOOK_SECRET) {
    writes.push({
      secretId: `${secretBase}/telegram`,
      value: JSON.stringify({
        tokens: env.TELEGRAM_TOKENS_JSON ?? '{}',
        webhook_secret: env.TELEGRAM_WEBHOOK_SECRET ?? '',
      }),
      label: 'Telegram',
    });
  }

  // Dashboard token + PIN hash + kill phrase
  writes.push({
    secretId: `${secretBase}/dashboard`,
    value: JSON.stringify({
      token: env.DASHBOARD_TOKEN ?? '',
      pin_hash: env.SECURITY_PIN_HASH ?? '',
      kill_phrase: env.EMERGENCY_KILL_PHRASE ?? '',
    }),
    label: 'Dashboard',
  });

  // App encryption key
  if (env.APP_ENCRYPTION_KEY) {
    writes.push({
      secretId: `${secretBase}/db-encryption`,
      value: JSON.stringify({ key: env.APP_ENCRYPTION_KEY }),
      label: 'DB encryption',
    });
  }

  for (const w of writes) {
    const result = await capture('aws', [
      'secretsmanager',
      'put-secret-value',
      '--secret-id',
      w.secretId,
      '--secret-string',
      w.value,
      '--region',
      env.AWS_REGION,
    ]);
    if (result.code === 0) {
      // eslint-disable-next-line no-console
      console.log(ok(`${w.label} secret populated`));
    } else {
      // eslint-disable-next-line no-console
      console.log(warn(`${w.label} secret write failed: ${result.stderr.trim()}`));
    }
  }
}

// ─────────────────────────────────────────────────────────────────────
// Deploy manifest
// ─────────────────────────────────────────────────────────────────────
async function writeDeployManifest(
  env: EnvBag,
  imageTag: string,
  outputs: Record<string, Record<string, string>>,
): Promise<void> {
  section('Deploy manifest');
  const manifest = {
    version: imageTag,
    deployedAt: new Date().toISOString(),
    tier: Number(env.DEPLOY_TIER ?? '1'),
    region: env.AWS_REGION,
    account: env.AWS_ACCOUNT_ID,
    stack: env.CDK_STACK_NAME,
    outputs,
  };
  const tmpPath = join(repoRoot, 'deployment-manifest.json');
  writeFileSync(tmpPath, JSON.stringify(manifest, null, 2));

  if (env.DEPLOY_MANIFEST_BUCKET) {
    // Ensure bucket exists; create if not.
    const headBucket = await capture('aws', [
      's3api',
      'head-bucket',
      '--bucket',
      env.DEPLOY_MANIFEST_BUCKET,
      '--region',
      env.AWS_REGION,
    ]);
    if (headBucket.code !== 0) {
      // eslint-disable-next-line no-console
      console.log(info(`creating deployment manifest bucket ${env.DEPLOY_MANIFEST_BUCKET}`));
      const createArgs =
        env.AWS_REGION === 'us-east-1'
          ? ['s3api', 'create-bucket', '--bucket', env.DEPLOY_MANIFEST_BUCKET, '--region', env.AWS_REGION]
          : [
              's3api',
              'create-bucket',
              '--bucket',
              env.DEPLOY_MANIFEST_BUCKET,
              '--region',
              env.AWS_REGION,
              '--create-bucket-configuration',
              `LocationConstraint=${env.AWS_REGION}`,
            ];
      await run('aws', createArgs);
    }
    const cp = await run('aws', [
      's3',
      'cp',
      tmpPath,
      `s3://${env.DEPLOY_MANIFEST_BUCKET}/deployments/${imageTag}/manifest.json`,
      '--region',
      env.AWS_REGION,
    ]);
    if (cp === 0) {
      // eslint-disable-next-line no-console
      console.log(ok(`manifest uploaded to s3://${env.DEPLOY_MANIFEST_BUCKET}/deployments/${imageTag}/manifest.json`));
    } else {
      // eslint-disable-next-line no-console
      console.log(warn('manifest upload failed; local copy retained'));
    }
  } else {
    // eslint-disable-next-line no-console
    console.log(dim('  no DEPLOY_MANIFEST_BUCKET configured; skipping S3 upload'));
  }
}

// ─────────────────────────────────────────────────────────────────────
// Post-deploy instructions
// ─────────────────────────────────────────────────────────────────────
async function postDeployInstructions(
  env: EnvBag,
  outputs: Record<string, Record<string, string>>,
): Promise<void> {
  section('Post-deploy · manual steps');

  const computeOutputs = findStackOutputs(outputs, 'Compute');
  const albDns = computeOutputs?.AlbDnsName ?? null;

  if (!albDns) {
    // eslint-disable-next-line no-console
    console.log(
      warn(
        'ALB DNS name not found in CDK outputs yet. Compute stack will expose it in session 3.',
      ),
    );
    return;
  }
  const useHttps = Boolean(env.DOMAIN_NAME || env.ACM_CERT_ARN);
  const scheme = useHttps ? 'https' : 'http';
  // Prefer the friendly DOMAIN_NAME for URL strings if configured
  const publicHost = env.DOMAIN_NAME && env.DOMAIN_NAME.length > 0 ? env.DOMAIN_NAME : albDns;
  if (!useHttps) {
    // eslint-disable-next-line no-console
    console.log(
      warn(
        'ALB is HTTP-only. Slack and Telegram webhooks require HTTPS and will NOT accept this URL. Set DOMAIN_NAME (Route 53 auto-cert) or ACM_CERT_ARN and re-deploy.',
      ),
    );
  }
  // eslint-disable-next-line no-console
  console.log(ok(`ALB ${bold(albDns)}`));
  if (publicHost !== albDns) {
    // eslint-disable-next-line no-console
    console.log(ok(`Domain ${bold(publicHost)}`));
  }
  // eslint-disable-next-line no-console
  console.log('\n  1. Slack Event Subscription URL:');
  // eslint-disable-next-line no-console
  console.log('     ' + cyan(`${scheme}://${publicHost}/slack/events`));
  // eslint-disable-next-line no-console
  console.log('     ' + dim('paste into api.slack.com > your app > Event Subscriptions'));

  const envParsed = parseEnvFile(readFileSync(envPath, 'utf-8'));
  if (envParsed.TELEGRAM_TOKENS_JSON && scheme === 'https') {
    // eslint-disable-next-line no-console
    console.log('\n  2. Telegram webhook URL:');
    // eslint-disable-next-line no-console
    console.log('     ' + cyan(`${scheme}://${publicHost}/tg/main/webhook`));
    // eslint-disable-next-line no-console
    console.log('     ' + dim('we can set this for you now'));
    const autoSet = await confirm('Auto-set Telegram webhook?', true);
    if (autoSet) {
      try {
        const tokens = JSON.parse(envParsed.TELEGRAM_TOKENS_JSON) as Record<string, string>;
        const mainToken = tokens.main;
        if (mainToken) {
          const setResult = await fetch(
            `https://api.telegram.org/bot${mainToken}/setWebhook`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                url: `${scheme}://${publicHost}/tg/main/webhook`,
                secret_token: envParsed.TELEGRAM_WEBHOOK_SECRET ?? '',
                allowed_updates: ['message', 'callback_query', 'my_chat_member'],
              }),
            },
          );
          const json = (await setResult.json()) as { ok: boolean; description?: string };
          if (json.ok) {
            // eslint-disable-next-line no-console
            console.log(ok('Telegram webhook set'));
          } else {
            // eslint-disable-next-line no-console
            console.log(warn(`Telegram webhook failed: ${json.description ?? 'unknown'}`));
          }
        }
      } catch (err) {
        const e = err as { message?: string };
        // eslint-disable-next-line no-console
        console.log(warn(`Telegram setWebhook error: ${e.message ?? err}`));
      }
    }
  }

  // Persist ALB DNS to .env for status to find
  const updatedEnv = parseEnvFile(readFileSync(envPath, 'utf-8'));
  updatedEnv.ALB_DNS_NAME = albDns;
  updatedEnv.DASHBOARD_URL = `https://${albDns}`;
  updatedEnv.DEPLOYED_AT = new Date().toISOString();
  writeFileSync(
    envPath,
    Object.entries(updatedEnv)
      .filter(([_, v]) => v != null && v !== '')
      .map(([k, v]) => `${k}=${v}`)
      .join('\n') + '\n',
    { mode: 0o600 },
  );
}

function findStackOutputs(
  outputs: Record<string, Record<string, string>>,
  partialName: string,
): Record<string, string> | undefined {
  const key = Object.keys(outputs).find((k) => k.includes(partialName));
  return key ? outputs[key] : undefined;
}

// ─────────────────────────────────────────────────────────────────────
// ALB health poll
// ─────────────────────────────────────────────────────────────────────
async function waitForAlbHealthy(
  outputs: Record<string, Record<string, string>>,
): Promise<void> {
  section('ALB health · waiting for healthy target');
  const compute = findStackOutputs(outputs, 'Compute');
  const albDns = compute?.AlbDnsName;
  if (!albDns) {
    // eslint-disable-next-line no-console
    console.log(dim('  no ALB DNS yet, skipping health poll'));
    return;
  }
  // Prefer HTTPS if a domain or ACM cert is configured; otherwise HTTP.
  const envCheck = parseEnvFile(readFileSync(envPath, 'utf-8'));
  const useHttps = Boolean(envCheck.DOMAIN_NAME || envCheck.ACM_CERT_ARN);
  const scheme = useHttps ? 'https' : 'http';
  const publicHost =
    envCheck.DOMAIN_NAME && envCheck.DOMAIN_NAME.length > 0
      ? envCheck.DOMAIN_NAME
      : albDns;
  const stop = spinner(`polling ${scheme}://${publicHost}/health`);
  for (let i = 1; i <= 20; i++) {
    try {
      const r = await fetch(`${scheme}://${publicHost}/health`, {
        signal: AbortSignal.timeout(5_000),
      });
      if (r.ok) {
        stop(ok(`ALB healthy in ${i * 15}s`));
        return;
      }
    } catch {
      // expected during early boot; keep polling
    }
    await sleep(15_000);
  }
  stop(warn('ALB never reached healthy in 5 minutes. Check CloudWatch logs.'));
}

// ─────────────────────────────────────────────────────────────────────
// Fargate image-only redeploy
// ─────────────────────────────────────────────────────────────────────
async function rollFargateService(env: EnvBag): Promise<void> {
  section('Rolling Fargate service');
  // Read the cluster + service names from the latest cdk-outputs.json if it
  // exists, falling back to the deterministic resource names. This ensures
  // image-only deploys target the correct service even if the user renamed
  // the stack prefix.
  let cluster = 'claudeclaw-cluster';
  let service = 'claudeclaw-service';
  if (existsSync(outputsPath)) {
    try {
      const outputs = JSON.parse(readFileSync(outputsPath, 'utf-8')) as Record<
        string,
        Record<string, string>
      >;
      for (const stackOut of Object.values(outputs)) {
        if (stackOut.FargateClusterArn) {
          cluster = stackOut.FargateClusterArn.split('/').pop() ?? cluster;
        }
        if (stackOut.FargateServiceName) service = stackOut.FargateServiceName;
      }
    } catch {
      // fall back to deterministic names
    }
  }
  const code = await run('aws', [
    'ecs',
    'update-service',
    '--cluster',
    cluster,
    '--service',
    service,
    '--force-new-deployment',
    '--region',
    env.AWS_REGION,
  ]);
  if (code === 0) {
    // eslint-disable-next-line no-console
    console.log(ok(`rolling deployment started for ${service}`));
  } else {
    // eslint-disable-next-line no-console
    console.log(warn('update-service failed (service may not exist yet)'));
  }
}

// ─────────────────────────────────────────────────────────────────────
// Utils
// ─────────────────────────────────────────────────────────────────────
function parseEnvFile(content: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of content.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

// ─────────────────────────────────────────────────────────────────────
// Webhook smoke test
// ─────────────────────────────────────────────────────────────────────
async function webhookSmokeTest(env: EnvBag): Promise<void> {
  section('Webhook smoke test');
  if (!env.TELEGRAM_TOKENS_JSON) {
    // eslint-disable-next-line no-console
    console.log(dim('  no Telegram tokens, skipping'));
    return;
  }
  let mainToken: string;
  try {
    mainToken = (JSON.parse(env.TELEGRAM_TOKENS_JSON) as Record<string, string>).main;
    if (!mainToken) throw new Error('no main token');
  } catch {
    // eslint-disable-next-line no-console
    console.log(dim('  could not parse main bot token, skipping'));
    return;
  }

  // Wait for new tasks to be healthy before testing
  await sleep(30_000);

  // 1. Check getWebhookInfo
  const stop1 = spinner('checking Telegram webhook info');
  try {
    const r = await fetch(`https://api.telegram.org/bot${mainToken}/getWebhookInfo`, {
      signal: AbortSignal.timeout(10_000),
    });
    const data = await r.json() as { ok: boolean; result: { url: string; last_error_message?: string; pending_update_count: number } };
    if (!data.ok || !data.result.url) {
      stop1(warn('webhook not configured'));
      return;
    }
    const webhookUrl = data.result.url;
    stop1(ok(`webhook URL: ${webhookUrl}`));

    // 2. Synthetic POST to the webhook URL
    const stop2 = spinner('sending synthetic webhook POST');
    const secret = env.TELEGRAM_WEBHOOK_SECRET ?? '';
    const probe = await fetch(webhookUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(secret ? { 'X-Telegram-Bot-Api-Secret-Token': secret } : {}),
      },
      body: JSON.stringify({ update_id: 0 }),
      signal: AbortSignal.timeout(10_000),
    });
    if (probe.status === 200) {
      stop2(ok('webhook accepts POST (200)'));
    } else {
      stop2(fail(`webhook returned ${probe.status}. WAF or ALB may be blocking Telegram.`));
      // eslint-disable-next-line no-console
      console.log(
        warn(
          '  This means Telegram cannot deliver messages to your bot.\n' +
          '  Check WAF rules: /tg/ and /slack/ must be excluded from\n' +
          '  AWSManagedRulesCommonRuleSet and AWSManagedRulesAnonymousIpList.',
        ),
      );
    }

    // 3. Check for recent errors
    if (data.result.last_error_message) {
      // eslint-disable-next-line no-console
      console.log(warn(`last webhook error: ${data.result.last_error_message}`));
    }
    if (data.result.pending_update_count > 0) {
      // eslint-disable-next-line no-console
      console.log(warn(`${data.result.pending_update_count} pending updates (messages queued)`));
    }
  } catch (err) {
    stop1(warn(`webhook check failed: ${err instanceof Error ? err.message : String(err)}`));
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(red('\nfatal error during deploy:'));
  // eslint-disable-next-line no-console
  console.error(err);
  closePrompt();
  process.exit(1);
});

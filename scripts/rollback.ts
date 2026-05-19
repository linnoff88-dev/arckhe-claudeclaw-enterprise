/**
 * Rollback CLI.
 *
 *   npm run deploy:rollback                # one step back
 *   npm run deploy:rollback -- --to=<sha>  # explicit
 *   npm run deploy:rollback -- --list       # show recent manifests
 *
 * What it does:
 *   1. Lists the deploy manifests in S3 (sorted newest first).
 *   2. Picks the target manifest (one back by default, or --to=<sha>).
 *   3. Pulls the image SHA from the manifest, retags ECR :latest to it.
 *   4. Forces ECS service to roll so the new task pulls the retagged image.
 *
 * The ECS service always pulls :latest; that's why retagging is enough.
 */

import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const repoRoot = dirname(dirname(__filename));
const envPath = join(repoRoot, '.env');

function readEnv(): Record<string, string> {
  if (!existsSync(envPath)) return {};
  const out: Record<string, string> = {};
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function sh(cmd: string): string {
  return execSync(cmd, { encoding: 'utf8' }).trim();
}

interface Manifest {
  gitSha: string;
  imageDigest: string;
  imageTag: string;
  ecrRepo: string;
  deployedAt: string;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const listOnly = args.includes('--list');
  const toArg = args.find((a) => a.startsWith('--to='))?.split('=')[1];

  const env = readEnv();
  const bucket = env.DEPLOY_MANIFEST_BUCKET ?? process.env.DEPLOY_MANIFEST_BUCKET;
  const cluster = env.ECS_CLUSTER ?? 'claudeclaw-cluster';
  const service = env.ECS_SERVICE ?? 'claudeclaw-service';
  const ecrRepo = env.ECR_REPO_NAME ?? 'claudeclaw-orchestrator';
  if (!bucket) {
    console.error('DEPLOY_MANIFEST_BUCKET not set in .env');
    process.exit(1);
  }

  console.log(`Listing manifests in s3://${bucket}/deployments/`);
  const raw = sh(
    `aws s3api list-objects-v2 --bucket ${bucket} --prefix deployments/ --query 'Contents[].[Key,LastModified]' --output text --no-cli-pager`,
  );
  const lines = raw.split('\n').filter(Boolean);
  const entries = lines
    .map((l) => {
      const [key, lastModified] = l.split('\t');
      return { key, lastModified };
    })
    .filter((e) => e.key.endsWith('/manifest.json'))
    .sort((a, b) => b.lastModified.localeCompare(a.lastModified));

  if (entries.length === 0) {
    console.error('No deploy manifests found in bucket.');
    process.exit(1);
  }

  if (listOnly) {
    console.log('Recent deploys (newest first):');
    for (const e of entries.slice(0, 10)) {
      const sha = e.key.split('/').slice(-2)[0];
      console.log(`  ${e.lastModified}  ${sha}`);
    }
    return;
  }

  // Pick target. Default: the second-newest manifest. With --to=<sha>:
  // find that exact one.
  let target: { key: string; lastModified: string } | undefined;
  if (toArg) {
    target = entries.find((e) => e.key.includes(`/${toArg}/`));
    if (!target) {
      console.error(`No manifest matches --to=${toArg}`);
      process.exit(1);
    }
  } else {
    if (entries.length < 2) {
      console.error('Only one deploy on record; nothing to roll back to.');
      process.exit(1);
    }
    target = entries[1];
  }

  console.log(`Target manifest: ${target.key} (${target.lastModified})`);
  const manifestJson = sh(
    `aws s3 cp s3://${bucket}/${target.key} - --no-cli-pager`,
  );
  const manifest = JSON.parse(manifestJson) as Manifest;
  console.log(`  git sha:   ${manifest.gitSha}`);
  console.log(`  image SHA: ${manifest.imageDigest}`);
  console.log(`  ECR repo:  ${manifest.ecrRepo}`);

  console.log(`\nRetagging ECR :latest → ${manifest.imageDigest}`);
  const imageManifest = sh(
    `aws ecr batch-get-image --repository-name ${ecrRepo} --image-ids imageDigest=${manifest.imageDigest} --query 'images[0].imageManifest' --output text --no-cli-pager`,
  );
  if (!imageManifest || imageManifest === 'None') {
    console.error(
      `Image ${manifest.imageDigest} not found in ECR (may have been GC'd). Cannot roll back.`,
    );
    process.exit(1);
  }
  // Write the imageManifest to a tempfile then put-image with file:// reference.
  const tmpFile = `/tmp/cce-rollback-${Date.now()}.json`;
  execSync(`cat > ${tmpFile}`, { input: imageManifest });
  sh(
    `aws ecr put-image --repository-name ${ecrRepo} --image-tag latest --image-manifest file://${tmpFile} --no-cli-pager`,
  );

  console.log(`Forcing ECS rollout: ${cluster}/${service}`);
  sh(
    `aws ecs update-service --cluster ${cluster} --service ${service} --force-new-deployment --no-cli-pager`,
  );

  console.log('Rollback complete. Watch the rollout with:');
  console.log(
    `  aws ecs describe-services --cluster ${cluster} --services ${service} --query 'services[0].deployments[?status==\`PRIMARY\`].[runningCount,desiredCount,rolloutState]' --output text`,
  );
}

main().catch((err) => {
  console.error('rollback failed:', err);
  process.exit(1);
});

# Roll back a bad deploy

## Symptom

You just shipped (CI or local) and something is broken:

- `/health` is 503 / connection refused
- ECS service has tasks in `PROVISIONING` → `STOPPED` loop
- New tasks crash with `exec format error` (the ARM64 class of bug)
- New tasks start cleanly but turns fail (the empty-env class of bug)

## Verify the deploy is the cause

```bash
aws ecs describe-services --cluster claudeclaw-cluster --services claudeclaw-service \
  --no-cli-pager --query 'services[0].events[0:5].[createdAt,message]' --output text
```

If you see "begin draining" + "stopped N pending tasks" within the last 10 min, the deploy is in flight. If you see "circuit breaker triggered", CFN already auto-rolled the compute stack — proceed to "Auto-rollback already happened".

## Fix path 1 — `npm run deploy:rollback`

The cleanest path. Retags ECR `:latest` to the previous image SHA, then force-rolls ECS. Recovery ~60s.

```bash
npm run deploy:rollback
```

## Fix path 2 — manual ECR retag

When the rollback script is unavailable or didn't help:

```bash
# 1. List recent images by push time
aws ecr describe-images --repository-name claudeclaw-orchestrator \
  --no-cli-pager --max-items 10 \
  --query 'sort_by(imageDetails,&imagePushedAt)[-5:].[imagePushedAt,imageDigest,imageTags]' \
  --output table

# 2. Pick the digest from BEFORE the bad deploy. Skip any whose tag
#    is `latest` — that's the current (broken) one.
GOOD_DIGEST=sha256:<digest>

# 3. Re-tag it as :latest
MANIFEST=$(aws ecr batch-get-image --repository-name claudeclaw-orchestrator \
  --image-ids imageDigest="$GOOD_DIGEST" \
  --query 'images[0].imageManifest' --output text)
aws ecr put-image --repository-name claudeclaw-orchestrator \
  --image-tag latest --image-manifest "$MANIFEST" --no-cli-pager

# 4. Force ECS to pull :latest again
aws ecs update-service --cluster claudeclaw-cluster --service claudeclaw-service \
  --force-new-deployment --no-cli-pager > /dev/null
aws ecs wait services-stable --cluster claudeclaw-cluster --services claudeclaw-service
```

## Fix path 3 — auto-rollback already happened

If you see `circuit breaker triggered` events: ECS already rolled the service back to the previous task definition. The bad `:latest` image is still in ECR, but running tasks have the cached previous image. Two follow-ups:

```bash
# (a) Re-push a known-good :latest so any new task launch isn't broken
#     (autoscale event, spot replacement, future deploy). Easiest:
#     rebuild from the last known-good commit on your laptop.
git checkout <last-good-sha>
npm run deploy -- --image-only --yes
git checkout main

# (b) Investigate the original failure offline — see "Why this happened" below.
```

## After recovery — verify fully

Run `deploy-validation.md` to confirm not just liveness but actual function.

## Why these bugs slip past CI

Both ARM64 mismatch and empty-Bedrock-env are class of bugs where the orchestrator BOOTS cleanly (`/health` 200) but DOESN'T FUNCTION (turns fail). The CI smoke test only checks liveness. Mitigations:

1. `deploy-validation.md` step 4 (test turn) catches both classes
2. Pre-flight: `npx cdk synth CCE-Compute | grep BEDROCK_` after every deploy to see if env vars are populated
3. Long-term (F1 stretch): integration tests with a real ECS task spin up against LocalStack before CI accepts the build

## What NOT to do

- Don't `git revert` and re-deploy — that ships a NEW image with revert-bytes, which is slower than retagging an existing known-good image
- Don't `git reset --hard` — destructive; loses any unmerged work
- Don't bypass the kill switch by `force-new-deployment` without first identifying the bad image; you'll just roll the broken image again

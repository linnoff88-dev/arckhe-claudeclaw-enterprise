# Chaos testing (F3)

Three pre-defined AWS FIS experiments that validate ClaudeClaw degrades gracefully under specific failure modes. Each experiment is **operator-initiated** — the CDK stack ships the templates, the operator decides when to fire them.

> Cost: ~$0.10 per action-minute. The kill-task experiment is sub-minute, the throttle experiments are 1-2 min each. Running the full suite costs less than $1.

> Blast radius: the throttle experiments scope by IAM role (the orchestrator's task role), so other workloads in the account are unaffected. The kill-task experiment scopes by ECS cluster + service tags to the orchestrator.

## Prerequisites

- Tier 2 or 3 deploy (templates are not provisioned at T0/T1)
- AWS CLI configured with `iam:GetRole`, `fis:StartExperiment`, `fis:GetExperiment` on the account
- A second terminal open to `tail` orchestrator logs: `aws logs tail /claudeclaw/orchestrator --follow --region us-east-1`

## Discover template IDs

```bash
aws cloudformation describe-stacks \
  --stack-name CCE-Chaos \
  --region us-east-1 \
  --query 'Stacks[0].Outputs[?contains(OutputKey, `TemplateId`)].[OutputKey, OutputValue]' \
  --output table
```

Save them as environment variables to keep the rest of this page tidy:

```bash
KILL_TASK_ID=$(aws cloudformation describe-stacks --stack-name CCE-Chaos --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='KillTaskTemplateId'].OutputValue" --output text)
BEDROCK_THROTTLE_ID=$(aws cloudformation describe-stacks --stack-name CCE-Chaos --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='BedrockThrottleTemplateId'].OutputValue" --output text)
SECRETS_THROTTLE_ID=$(aws cloudformation describe-stacks --stack-name CCE-Chaos --region us-east-1 \
  --query "Stacks[0].Outputs[?OutputKey=='SecretsThrottleTemplateId'].OutputValue" --output text)
```

## Experiment 1: kill one Fargate task

**Hypothesis**: surviving tasks absorb traffic, ECS replaces the stopped task within ~60s, ALB health stays green throughout.

```bash
aws fis start-experiment \
  --experiment-template-id "$KILL_TASK_ID" \
  --region us-east-1
```

**Watch**:

- `aws ecs describe-services --cluster claudeclaw-cluster --services claudeclaw-service --query 'services[0].deployments'` — should show one new task launching while the others stay `RUNNING`
- ALB target group health: `aws elbv2 describe-target-health --target-group-arn $(aws elbv2 describe-target-groups --names claudeclaw-tg --query 'TargetGroups[0].TargetGroupArn' --output text)` — at most one target goes `draining` then a new one comes online `healthy`
- Hit `/health` from outside: should stay 200 throughout

**Pass criteria**: zero 5xx at the ALB during the experiment.

## Experiment 2: throttle Bedrock

**Hypothesis**: the Bedrock client wrapper retries with exponential backoff and falls back through the Opus → Sonnet → Haiku chain. Users may see slower replies but not failed turns.

```bash
aws fis start-experiment \
  --experiment-template-id "$BEDROCK_THROTTLE_ID" \
  --region us-east-1
```

**Watch**:

- Orchestrator logs for `ThrottlingException` lines and the wrapper's retry/fallback messages
- `/api/test-turn` from the dashboard during the 2-minute window: turn should complete (slower than usual) and `costUsd` should be non-zero
- CloudWatch metric `ClaudeClaw/ToolLatency` p95 will spike but ToolInvocation count should keep flowing

**Pass criteria**: zero "turn failed" errors in audit log; latency p95 < 30s.

## Experiment 3: throttle SecretsManager

**Hypothesis**: secret-fetch path retries on `ThrottlingException` and falls back to the in-memory cached value when retries exhaust.

```bash
aws fis start-experiment \
  --experiment-template-id "$SECRETS_THROTTLE_ID" \
  --region us-east-1
```

**Watch**:

- Orchestrator logs for SecretsManager error lines + cache-hit fallback messages
- Slack and Telegram webhook delivery during the 1-minute window — both should keep replying (signing-secret cache must hold)
- `/ready` endpoint should still report ready

**Pass criteria**: bot keeps replying on both surfaces; no fatal logs.

## Aborting an experiment

```bash
EXPERIMENT_ID=<id returned by start-experiment>
aws fis stop-experiment --id "$EXPERIMENT_ID" --region us-east-1
```

The throttle experiments self-terminate after their declared duration; kill-task self-terminates as soon as ECS confirms task replacement.

## What to do if a hypothesis fails

| Experiment | What "fail" looks like | First place to look |
|---|---|---|
| kill-fargate-task | 5xx during the replacement window | `minHealthyPercent` on the ECS service (should be 100); ALB `deregistration_delay` (should be 20s) |
| bedrock-throttle | turns return errors | Bedrock client retry/backoff config in `src/lib/bedrock/client.ts`; ensure fallback chain is enabled |
| secrets-throttle | Slack/Telegram stop replying | SecretsManager cache TTL in the orchestrator's secret-fetch helper; consider increasing the cache lifetime |

## Rollback

These are read/inject experiments — nothing is permanently mutated. If something does go wrong:

1. `aws fis stop-experiment --id <id>` — halts the action immediately
2. For kill-fargate-task: `aws ecs update-service --cluster claudeclaw-cluster --service claudeclaw-service --force-new-deployment` — forces ECS to refresh the deployment if it gets stuck
3. For throttle experiments: no rollback needed, errors clear when the experiment ends

## When to run

- After any change to `src/lib/bedrock/client.ts` (retry/fallback logic)
- After any change to `infra/lib/compute-stack.ts` (ECS service shape)
- Quarterly as part of SOC 2 prep
- Never run all three concurrently — each one wants a clean baseline to measure against

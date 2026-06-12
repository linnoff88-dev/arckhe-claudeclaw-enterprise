# Rotate the X-CloudFront-Origin secret

The CloudFront origin sends `X-CloudFront-Origin: <secret>`; the ALB listener rule only forwards requests carrying it. Both sides compute the value from `infra/lib/cf-origin-secret.ts`. To rotate the secret you change what both sides compute.

## When to rotate

- The current value leaked (visible in a log, posted somewhere)
- Quarterly hygiene rotation
- After offboarding someone who had access to the AWS account

## Approach

Two-phase deploy to avoid downtime. Same approach used when B1 first shipped.

```
T = 0    : update CloudFront origin to send the NEW secret. ALB still
           forwards everything because the listener rule still matches
           the OLD value (anyone hitting via CF works; gate is wide).
T = 0    : start CF edge propagation timer (~5–15 min)
T = 15m  : update ALB listener rule to require the NEW secret. From
           here, only NEW-secret traffic passes; CF (sending NEW) works,
           direct ALB hits with the OLD secret start 403'ing.
```

Reversing the order would 403 every CloudFront request for the duration of CF propagation.

## Fix

### Option A — explicit override (recommended for emergencies)

```bash
# Pick a new value
NEW_SECRET=$(openssl rand -hex 16)
export CCE_CF_ORIGIN_SECRET="$NEW_SECRET"

# Your deploy context (values from .env)
export AWS_ACCOUNT_ID=<your-aws-account-id>
export DOMAIN_NAME=<your-domain>

# Phase 1 — update CloudFront origin
CCE_TIER=3 DOMAIN_NAME="$DOMAIN_NAME" \
  CDK_DEFAULT_ACCOUNT="$AWS_ACCOUNT_ID" CDK_DEFAULT_REGION=us-east-1 \
  npx cdk deploy CCE-Security --require-approval never

# Wait for global CloudFront propagation. Stay on coffee for 15 min.
sleep 900

# Phase 2 — flip the ALB gate
CCE_TIER=3 DOMAIN_NAME="$DOMAIN_NAME" \
  CDK_DEFAULT_ACCOUNT="$AWS_ACCOUNT_ID" CDK_DEFAULT_REGION=us-east-1 \
  npx cdk deploy CCE-Compute --require-approval never

# Pin the override into .env so subsequent deploys don't regress
echo "CCE_CF_ORIGIN_SECRET=$NEW_SECRET" >> .env

echo "Rotated to: $NEW_SECRET"
```

### Option B — bump the deterministic version tag

Edit `infra/lib/cf-origin-secret.ts`:

```ts
const VERSION_TAG = 'v2';  // was 'v1'
```

Then do the same two-phase deploy (without the env var override). The hash function recomputes from the new tag.

This is the cleaner long-term path because it doesn't require keeping the secret in `.env`; the secret is purely a function of `(account, region, tag)` and lives in code.

## Verify

```bash
echo "=== Through CloudFront (should 200) ==="
curl -sS -o /dev/null -w "%{http_code}\n" https://claudeclaw-enterprise.com/health

echo "=== Direct ALB with new header (should 200) ==="
curl -sS -o /dev/null -w "%{http_code}\n" \
  -H "X-CloudFront-Origin: $NEW_SECRET" \
  https://origin.claudeclaw-enterprise.com/health

echo "=== Direct ALB no header (should 403) ==="
curl -sS -o /dev/null -w "%{http_code}\n" https://origin.claudeclaw-enterprise.com/health

aws elbv2 describe-target-health \
  --target-group-arn "$(aws elbv2 describe-target-groups --names claudeclaw-tg --query 'TargetGroups[0].TargetGroupArn' --output text)" \
  --no-cli-pager --query 'TargetHealthDescriptions[*].TargetHealth.State' --output text
# expect: healthy healthy healthy
```

## Rollback

If Phase 2 broke something:

```bash
# Restore the previous ALB listener default + delete the new rule via
# the AWS console, or temporarily switch the default to forward:
LISTENER_ARN=$(aws elbv2 describe-listeners \
  --load-balancer-arn "$(aws elbv2 describe-load-balancers --names claudeclaw-alb --query 'LoadBalancers[0].LoadBalancerArn' --output text)" \
  --query 'Listeners[?Port==`443`].ListenerArn' --output text)
TG_ARN=$(aws elbv2 describe-target-groups --names claudeclaw-tg --query 'TargetGroups[0].TargetGroupArn' --output text)
aws elbv2 modify-listener --listener-arn "$LISTENER_ARN" \
  --default-actions Type=forward,TargetGroupArn="$TG_ARN"
```

Then investigate Phase 2 with the gate disarmed. Re-arm via `cdk deploy CCE-Compute`.

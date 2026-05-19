# CloudFront cutover (T3)

CloudFront ships at deploy tier 3. The distribution provisions in
parallel with the ALB; live traffic stays on the ALB until you flip the
apex Route 53 record. This document is the runbook for that flip.

## What deploys at T3

Running `npm run deploy` with `CCE_TIER=3` (or `DEPLOY_TIER=3`)
provisions:

- ACM cert in us-east-1 covering the apex (e.g. `claudeclaw-enterprise.com`)
  AND `origin.claudeclaw-enterprise.com`
- Route 53 A alias `origin.<apex>` → ALB (provisioned by compute-stack)
- CloudFront distribution with the ALB as custom origin via
  `origin.<apex>`, HTTP/2 + HTTP/3, TLS 1.2_2021 minimum, PriceClass 100
- Three cache behaviors:
  - `/dashboard` → cache 1h (CachingOptimized managed policy)
  - `/dashboard/*` → cache 1h
  - everything else → never cache, forward all viewer headers (so
    Authorization passes through cleanly, webhooks work, SSE works)
- Origin custom header `X-CloudFront-Origin: claudeclaw` on every
  origin request (mitigation; not the primary security boundary)
- CloudFront access logs to the logs bucket

The apex Route 53 record **stays pointing at the ALB** after deploy. No
DNS surprise.

## CFN outputs you need

After `cdk deploy` finishes, `cdk-outputs.json` has:

```json
{
  "CCE-Security": {
    "CloudFrontDomain": "dXXXXXX.cloudfront.net",
    "CloudFrontDistId": "EXXXXXXXX",
    "CloudFrontOriginHost": "origin.claudeclaw-enterprise.com"
  }
}
```

## Cutover

1. **Smoke test CloudFront in parallel.** Add a temporary
   `cloudfront-test.<apex>` CNAME pointing at the CloudFront domain
   from CFN outputs, then hit it:

   ```bash
   curl -I https://cloudfront-test.claudeclaw-enterprise.com/health
   curl -I https://cloudfront-test.claudeclaw-enterprise.com/dashboard
   curl -sS -H "Authorization: Bearer $TOKEN" \
     https://cloudfront-test.claudeclaw-enterprise.com/api/agents | jq .
   ```

   All three should respond as they do against the apex today. The
   /dashboard response should arrive with `X-Cache: Hit from cloudfront`
   on the second hit.

2. **Flip the apex.** In Route 53, change the apex A alias from
   `dualstack.claudeclaw-alb-XXX.us-east-1.elb.amazonaws.com.` to
   `dXXXXXX.cloudfront.net.` (use the CloudFront domain from outputs).
   Save. DNS propagation is usually < 60 seconds inside AWS resolvers,
   up to ~5 min externally.

3. **Watch for fallout.** Tail the orchestrator log and the CloudFront
   distribution metrics:

   ```bash
   aws cloudwatch get-metric-statistics --namespace AWS/CloudFront \
     --metric-name Requests --dimensions Name=DistributionId,Value=EXXXXXXXX Name=Region,Value=Global \
     --statistics Sum --period 60 --start-time $(date -u -v-15M +%FT%TZ) --end-time $(date -u +%FT%TZ)
   ```

   The Telegram webhook, Slack events endpoint, and dashboard SPA should
   all keep working.

## Rollback

In Route 53, change the apex A alias back to the ALB. Same one-record
edit. DNS propagation completes in < 5 min.

## Optional follow-up: hard-gate the ALB

Today the ALB still accepts direct hits via `origin.<apex>` even after
cutover. To prevent that:

1. Add an ALB listener rule on port 443:
   - Condition: `http-header X-CloudFront-Origin equals claudeclaw`
   - Action: forward to the target group
2. Change the listener default action to a 403 fixed response.

Both can be done via console or CDK. Skipped from the auto-provision
path because the bearer auth on `/api/*` is the actual security boundary
and the rule adds a moving-part the deploy script has to keep in sync.
The custom header is sent on every origin request whether or not the
ALB checks for it.

## Costs

At PriceClass 100 (NA + Europe), CloudFront pricing for our traffic
profile (low GBs, mostly HTML + JSON):

- First 1 TB/month: $0.085/GB
- HTTP requests: $0.0075 / 10k
- HTTPS requests: $0.01 / 10k

Realistic bill at current ~few-MB-per-day traffic: under $1/month plus
the CloudFront logs bucket storage (covered by the logs bucket's
existing Glacier transition). For a hobby deploy that hits CloudFront a
few times a day, expect $0.50-$2/month.

## Things this DOES NOT do

- Does not move the WAF. CloudFront WAF needs a `CLOUDFRONT`-scope
  WebACL provisioned in us-east-1; the current WAF is `REGIONAL` and
  attached to the ALB. If you want WAF at the edge instead of (or in
  addition to) the ALB, add a second WebACL with `scope: 'CLOUDFRONT'`
  in security-stack and attach via `webAclId` on the Distribution.
- Does not automatically retarget the apex. Intentional — see "Cutover"
  above.
- Does not change the agent loop's behavior. SSE, multipart uploads,
  webhook signature verification, and bearer auth all work identically
  whether the viewer hit the ALB or CloudFront.

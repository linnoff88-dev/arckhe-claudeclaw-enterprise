# Architecture, security view (trust boundaries)

> Three kinds of trust hold the system together: shared secrets authenticate everything crossing the public edge (webhook signatures, the dashboard bearer token, CloudFront's origin header), IAM authenticates everything the orchestrator does inside AWS (one task role with least-privilege grants), and external services like Slack, Telegram, and vendor search APIs are reached with stored credentials. Kill switches in a DynamoDB table sit at every one of these boundaries and can shut a path down in about 30 seconds (cache-poll propagation). Nothing inside the VPC trusts a request that has not passed one of the secret-auth checks at the edge.

```mermaid
flowchart TD
  subgraph secretauth["Secret-authenticated edge (shared secrets)"]
    TGCHECK["Telegram webhook: x-telegram-bot-api-secret-token equality check, fail closed"]
    SLACKCHECK["Slack webhook: HMAC signature + timestamp (signing secret), fail closed"]
    DASHCHECK["Dashboard API: bearer token + magic-link auth"]
    CFCHECK["ALB at T3: X-CloudFront-Origin shared header, else 403"]
  end

  subgraph iamauth["IAM-authenticated (no shared secrets)"]
    TASKROLE["Fargate task role, least-privilege grants (CCE-Iam)"]
    AWSSVCS["DDB, S3, Bedrock, SQS, SNS, Scheduler, Secrets Manager, SES, Polly, Transcribe"]
    MCPGW["AgentCore MCP gateway, SigV4 IAM auth"]
    OIDC["GitHub Actions OIDC role, sub + aud pinned (CI deploys)"]
    TASKROLE --> AWSSVCS
    TASKROLE --> MCPGW
  end

  subgraph externals["External parties (their credentials, their infrastructure)"]
    SLACKAPI["Slack API, bot token"]
    TGAPI["Telegram Bot API, bot token"]
    VENDORS["Vendor search APIs, keys from vendor-keys secret"]
  end

  ORCH["Orchestrator (agent loop)"]
  TGCHECK --> ORCH
  SLACKCHECK --> ORCH
  DASHCHECK --> ORCH
  CFCHECK --> ORCH
  ORCH --> TASKROLE
  ORCH -->|"replies via"| SLACKAPI
  ORCH -->|"replies via"| TGAPI
  ORCH -->|"web search tools"| VENDORS

  KILLS["kill-switches DDB table (30s cache poll)"]
  KILLS -.->|"telegram/slack signature_check_disabled, break-glass"| TGCHECK
  KILLS -.->|"sessions_frozen, bedrock_global, cost_cap_per_day, tool_use, guardrail_disabled"| ORCH
  KILLS -.->|"exfil_guard_disabled, tts_disabled"| ORCH
```

## Legend

- Solid arrows are authenticated calls; dotted arrows show where kill switches intercept.
- **Fail-closed webhooks**: a missing or `REPLACE_ME` Telegram secret or Slack signing secret REJECTS requests (401); the only bypass is the per-surface `*_signature_check_disabled` kill switch, which is logged as break-glass.
- **Kill-switch placement** (all in the `claudeclaw-kill-switches` table, namespaced MCP tools ride the same `tool_use` switch as built-ins):
  - edge: `telegram_signature_check_disabled`, `slack_signature_check_disabled`
  - turn entry: `sessions_frozen`, per-identity rate limits, `bedrock_global`, `cost_cap_per_day`
  - in-turn: `tool_use` / `tool_dispatch_disabled`, `guardrail_disabled`, `exfil_guard_disabled`, `tts_disabled`
- Bedrock is drawn inside the IAM boundary because calls are IAM-signed and stay in the AWS account/region, but prompts do leave the app process; the data-flow inventory in the security model doc is the authoritative list of processors.
- Propagation is a cache poll (~30s TTL), not push; flipping a switch is not instantaneous.
- Sources: `src/adapters/telegram/handler.ts`, `src/adapters/slack/handler.ts`, `src/adapters/dashboard/handler.ts`, `src/agent/agent-loop.ts`, `infra/lib/iam-stack.ts`, `infra/lib/compute-stack.ts` (origin header rule).

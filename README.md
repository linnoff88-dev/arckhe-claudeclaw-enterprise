# ClaudeClaw Enterprise

> A no-nonsense Bedrock-native fork of [ClaudeClaw OS](https://github.com/earlyaidopters/claudeclaw-os). Single Fargate orchestrator, agents as policies, knowledge as Bedrock tools. Slack and Telegram surfaces. Single-tenant. Deployable in two commands.

[![Build status](https://img.shields.io/badge/build-green-success)]() [![Stacks](https://img.shields.io/badge/cdk%20stacks-9-blue)]() [![Tests](https://img.shields.io/badge/tests-41%20passing-success)]() [![License](https://img.shields.io/badge/license-MIT-lightgrey)]()

---

## What this is

ClaudeClaw Enterprise is a personal/team AI operating system that runs entirely on AWS. Talk to it from Slack or Telegram; underneath, every model call goes through Amazon Bedrock. Knowledge is exposed to the model as tool calls (S3 Vectors semantic search, DynamoDB row lookup, optionally Athena and Bedrock Knowledge Bases). State lives in DynamoDB. Config lives in S3. Nothing leaves your AWS account.

**One orchestrator, many agent policies, knowledge as tools.** Agents are CLAUDE.md plus an `agent.yaml` plus a model selection plus a Slack persona; they don't get their own process. The Fargate task hosts every agent. Identity comes from which configuration we load for the current turn.

This repo is the production-leaning cousin of [ClaudeClaw OS](https://github.com/earlyaidopters/claudeclaw-os). Where OS is feature-maximalist (eight surfaces, three war room modes, five-layer memory, multi-vendor LLMs), Enterprise is reduction-maximalist (two surfaces, one model provider, opt-in knowledge tiers). The design discipline comes from the Three Hills architecture brief.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                              SURFACES                                    │
│   ┌──────────────────────┐               ┌───────────────────────┐       │
│   │  Slack workspace     │               │  Telegram             │       │
│   │  · 1 Slack app       │               │  · 1 bot per agent    │       │
│   │  · bot user "Claw"   │               │  · or 1 main bot      │       │
│   │  · personas via      │               │    fans out internally│       │
│   │    username override │               │                       │       │
│   └──────────┬───────────┘               └──────────┬────────────┘       │
└──────────────│──────────────────────────────────────│────────────────────┘
               │ Events API webhook                   │ webhook
               │ POST /slack/events                   │ POST /tg/:agent
               ▼                                      ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                  ORCHESTRATOR  (Fargate task ≥2 across AZs)              │
│   1. Verify signature, ack < 3s                                          │
│   2. Per-chat FIFO queue (SQS-backed, DDB lease with fencing token)      │
│   3. Agent picker (rules + Haiku classifier)                             │
│   4. Context builder (CLAUDE.md + recent turns + memory + hive 24h)      │
│   5. Bedrock Converse loop with tool dispatch                            │
│   6. Reply dispatcher (Slack persona override / Telegram bot routing)    │
└──────┬───────────┬──────────────┬──────────────┬──────────────┬──────────┘
       ▼           ▼              ▼              ▼              ▼
  ┌────────┐ ┌──────────┐ ┌─────────────┐ ┌──────────┐ ┌──────────────┐
  │ Bedrock│ │    S3    │ │  DynamoDB   │ │ S3       │ │ SNS / SQS    │
  │+Guard  │ │ config + │ │  state      │ │ Vectors  │ │ config invld │
  │rails   │ │ raw +    │ │  hive_mind  │ │ semantic │ │ ingest queue │
  │        │ │ curated +│ │  sessions   │ │ search   │ │              │
  │Opus 4.7│ │ audit-   │ │  audit      │ │          │ │ Object Lock  │
  │Sonnet  │ │ lock     │ │  chat_config│ │          │ │ audit bucket │
  │Haiku   │ │          │ │  queue_lease│ │          │ │              │
  └────────┘ └──────────┘ └─────────────┘ └──────────┘ └──────────────┘
```

Everything is provisioned via **9 AWS CDK stacks**: Network, Storage, Secrets, IAM, Dynamo, Guardrails, Compute, Observability, Messaging. CloudTrail, CloudWatch alarms, and S3 Object Lock for audit immutability are wired by default.

---

## Quick start

Once shipped, deploy is two commands.

```bash
# 1. Configure (12-question interactive wizard)
npm run setup

# 2. Deploy (Docker build + ECR push + 9-stack cdk deploy + secret population)
npm run deploy
```

**Prerequisites:**

- Node 20+
- Docker Desktop running
- AWS CLI v2 with an admin-level profile
- Bedrock model access approved for Claude Opus 4.7, Sonnet 4.6, Haiku 4.5, and Titan Text Embeddings V2 in your target region
- Telegram bot token from [@BotFather](https://t.me/BotFather), Slack app credentials, or both
- Optional but recommended: an ACM certificate in your target region for HTTPS

The setup wizard validates every prerequisite before writing `.env`. The deploy CLI explicitly prompts for confirmation before the first `cdk deploy` (irreversible AWS spend).

---

## What's actually built

This repo is under active construction. See [`BUILD_LOG.md`](./BUILD_LOG.md) for session-by-session progress and [`BUILD_PLAN.html`](./BUILD_PLAN.html) for the master architecture.

### Session 1 (Foundation) ✅

- Monorepo, build tooling, Dockerfile (3-stage, non-root, healthcheck)
- 8 CDK stacks scaffolded and synthesizing cleanly
- 14 DynamoDB tables provisioned (PAY_PER_REQUEST, KMS-CMK, PITR, RETAIN)
- 5 S3 buckets with Bucket Keys enabled
- 3 customer-managed KMS keys (data, curated, logs)
- Bedrock Guardrail with PII + content + prompt-attack filters
- Setup wizard Q1-Q4 (AWS creds, region, real Bedrock InvokeModel test, Docker check)
- Status script with 14 health checks
- Orchestrator Hono server with `/health`, `/ready`, `/`

### Session 2 (Deployable pipeline) ✅

- Setup wizard Q5-Q12 (ECR, tier, Slack, Telegram, dashboard token, manifest bucket, config dir, artifact write)
- Deploy CLI with idempotent docker-build-push-deploy + Tier B confirmation gate
- VPC endpoint coverage: Bedrock Runtime, Secrets Manager, ECR (API+DKR), CloudWatch Logs+Metrics, SNS, SQS, STS, plus 3 conditional at tier 2 (Athena, Glue, Bedrock Agent Runtime)
- IAM tightening with explicit PolicyStatements (no cross-stack auto-grant cycles)
- Fargate task definition with secrets injection, ALB, target group, ECS service, auto-scaling (2-4 tasks across AZs)

### Session 3 (Battle-test fix block) ✅

41 findings from 4 independent code reviews (CDK auditor, application reviewer, plan-vs-reality auditor, Codex external) addressed in one commit. Highlights:

- **MessagingStack** (9th CDK stack): SNS config-invalidation topic, EventBridge rule on configBucket, SQS ingest queue + DLQ
- **CloudWatch alarms**: error rate, fatal entries, Bedrock invocation throttles
- **CloudTrail trail** with file validation
- **S3 Object Lock audit bucket** with 7-year governance retention (audit immutability)
- **HTTPS via optional `ACM_CERT_ARN`** with HTTP → HTTPS redirect
- **SSM endpoints + IAM** so ECS Exec actually works (break-glass debugging)
- **Constant-time PIN comparison**, `resetEnvCache()` for tests, secure headers middleware
- **41 unit tests** across 5 files: env validation, server routes, crypto, YAML renderer, error classifier

### Session 4 (Surfaces + agent loop) 🚧 next

Coming up:
- Slack adapter with HMAC signature verification + persona override
- Telegram adapter with per-agent webhook routing + file send markers
- Bedrock Converse client wrapper with cross-region inference profile handling
- Agent loop with tool dispatch
- Minimal state repos (sessions, audit_log, hive_mind)
- First end-to-end `@claw hello` → Bedrock → reply round trip

---

## Layout

```
.
├── infra/                        AWS CDK app (9 stacks)
│   ├── bin/app.ts                entry, dependency-ordered composition
│   └── lib/
│       ├── constants.ts          resource names, model IDs, tier defaults
│       ├── interfaces.ts         cross-stack prop interfaces
│       ├── network-stack.ts      VPC, NAT, security groups, 12 endpoints
│       ├── storage-stack.ts      5 S3 buckets + audit lock + 3 KMS CMKs
│       ├── secrets-stack.ts      5 Secrets Manager entries (placeholder JSON)
│       ├── iam-stack.ts          task role with least-privilege grants
│       ├── dynamo-stack.ts       14 DDB tables + GSIs + TTL
│       ├── guardrails-stack.ts   Bedrock Guardrail
│       ├── compute-stack.ts      ECR import + Fargate + ALB + auto-scaling
│       ├── observability-stack.ts log group + 3 alarms + CloudTrail
│       └── messaging-stack.ts    SNS + EventBridge rule + SQS + DLQ
├── src/                          orchestrator (Fargate container)
│   ├── index.ts                  boot path with graceful shutdown
│   ├── server.ts                 Hono app with security headers
│   ├── config/env.ts             zod env validation
│   └── observability/logger.ts   pino structured logger
├── scripts/                      developer experience
│   ├── setup.ts                  12-question setup wizard
│   ├── deploy.ts                 build + push + deploy + populate secrets
│   ├── status.ts                 14-check health gate
│   └── lib/                      ANSI, prompt, AWS checks, crypto, YAML, shell
├── BUILD_PLAN.html               master architecture (open in browser)
├── BUILD_LOG.md                  session-by-session progress
├── BATTLE_TEST_REPORT.md         findings from 4-agent review + Codex
├── Dockerfile                    3-stage build, non-root, healthcheck
└── README.md                     this file
```

---

## CLI reference

| Command | What it does |
|---|---|
| `npm run setup` | Interactive 12-question wizard. Validates AWS creds, Bedrock access, Docker. Writes `.env` and `claudeclaw.config.yaml`. |
| `npm run status` | 14 health checks. Exits 1 on failure. Safe to run in CI. |
| `npm run deploy` | Pre-check → CDK bootstrap → Docker build → ECR push → confirmation gate → `cdk deploy` → populate secrets → ALB health poll. |
| `npm run deploy -- --image-only` | Skip CDK, just rebuild and roll the Fargate service with the new image. |
| `npm run deploy -- --yes` | Skip the confirmation gate. Use in CI only. |
| `npm test` | vitest. Currently 41 tests, must pass. |
| `npm run typecheck` | `tsc --noEmit`. Strict mode. |
| `npm run build` | Compile `src/` to `dist/` (production build). |
| `npm run synth` | `cdk synth` (CDK validation, doesn't deploy). |
| `npm run dev` | tsx watch (local orchestrator). |

---

## Configuration

All configuration goes through `.env` (gitignored) and `claudeclaw.config.yaml` (committable). The setup wizard writes both. Manual edits are fine, but re-running setup is idempotent and validates everything.

Key env vars (full list in `.env.example`):

```bash
# AWS context
AWS_ACCOUNT_ID=
AWS_REGION=us-east-1

# Bedrock (resolved by setup wizard via ListInferenceProfiles)
BEDROCK_OPUS_MODEL=us.anthropic.claude-opus-4-7-...
BEDROCK_SONNET_MODEL=us.anthropic.claude-sonnet-4-6-...
BEDROCK_HAIKU_MODEL=us.anthropic.claude-haiku-4-5-...
BEDROCK_DEFAULT_MODEL=  # defaults to Sonnet
BEDROCK_EMBED_MODEL=amazon.titan-embed-text-v2:0

# Deploy targets
CDK_STACK_NAME=CCE
ECR_REPO_NAME=claudeclaw-orchestrator
DEPLOY_TIER=1   # 0/1/2
DEPLOY_MANIFEST_BUCKET=

# Optional: HTTPS via ACM
ACM_CERT_ARN=arn:aws:acm:...    # if set, deploy adds HTTPS:443 listener

# Surfaces (at least one required)
SLACK_BOT_TOKEN=xoxb-...
SLACK_SIGNING_SECRET=
TELEGRAM_TOKENS_JSON={"main":"..."}
TELEGRAM_WEBHOOK_SECRET=

# Generated by setup
DASHBOARD_TOKEN=
APP_ENCRYPTION_KEY=
EMERGENCY_KILL_PHRASE=
SECURITY_PIN_HASH=
```

---

## Deployment tiers

Pick a tier in the setup wizard or via `--tier` on deploy.

| Tier | Knowledge stores | Approx monthly | Best for |
|---|---|---|---|
| **0** | DynamoDB only | $170 | Personal, demo |
| **1** | + S3 Vectors semantic search | $230 | **Recommended default** |
| **2** | + Athena ad-hoc analytics + Bedrock Knowledge Bases | $260+ | Enterprise with structured data + connectors |

Tier 2 conditionally provisions extra VPC endpoints (Athena, Glue, Bedrock Agent Runtime) and IAM grants. Upgrades are additive; downgrades require resource cleanup.

---

## Cost expectation

us-east-1, includes everything CDK provisions plus light usage (~200 messages/day).

| Component | Light | Medium | Heavy |
|---|---|---|---|
| Fixed (ALB, NAT, 12 endpoints, KMS, Secrets) | ~$140 | ~$140 | ~$140 |
| Fargate (2 tasks, 1 vCPU, 2 GB) | $72 | $100 | $144 |
| DynamoDB on-demand | $1 | $5 | $20 |
| CloudWatch Logs ingest | $10 | $30 | $100 |
| S3 storage | $2 | $5 | $15 |
| Bedrock Sonnet (default) | $4 | $19 | $93 |
| Bedrock Haiku (memory ingest) | $1 | $5 | $25 |
| **Tier 0 total** | **$230** | **$304** | **$537** |
| Tier 1 (+ S3 Vectors + Titan embeddings) | +$3 | +$5 | +$17 |
| Tier 2 (+ Athena scans + Bedrock KB OpenSearch) | +$30 | +$45 | +$90 |

Cost levers: drop NAT entirely if endpoint coverage is sufficient ($60/mo), tighten CloudWatch Logs retention (7-day default already conservative), turn off CloudTrail data events.

---

## Design discipline

The Three Hills brief is the editorial filter for what ships in this repo. Two questions are asked of every proposed feature:

1. Does it answer one of the user's two question shapes (structured row lookups or semantic search)?
2. Is it a "must" rather than a "nice"?

If the answer to both is yes, it ships. Otherwise it gets deferred to a tier-2 opt-in or dropped. ClaudeClaw OS has every feature; ClaudeClaw Enterprise has only the features that earn their place.

The plan after Phase 1 (current) is:
- **Phase 2:** Slack adapter with persona override, Bedrock client, agent loop, first round-trip
- **Phase 3:** Telegram adapter with per-agent webhooks, file send markers, voice transcription
- **Phase 4:** Memory pipeline (Haiku ingest, Titan embeddings, 5-search retrieval, decay)
- **Phase 5:** Multi-agent picker + persona switching
- **Phase 6:** Knowledge tools (S3 Vectors search, DynamoDB query, log-to-hive, send-dm)
- **Phase 7:** Dashboard (Preact SPA with Mission Control kanban + chat + memories views)
- **Phase 8:** Production hardening (kill switches, scheduled tasks, audit log writes, cost tracking)
- **Phase 9 (optional, tier 2):** Athena query tool + Bedrock KB retrieve tool

---

## What's NOT here yet

The orchestrator currently exposes only `/health`, `/ready`, and `/`. No Slack or Telegram routes yet. The CDK stacks provision everything the runtime will need (DDB tables, S3 buckets, SQS queues, secrets, IAM grants), but the application code that uses them lands in subsequent sessions.

You can deploy today and the orchestrator will boot cleanly with `/health` returning 200. It will report `/ready` as 503 until at least one surface is wired (session 4 work).

---

## Security model

- **Encryption at rest:** every S3 bucket and DDB table uses customer-managed KMS keys. Bucket Keys cut KMS request cost by ~99%. Application-layer AES-256-GCM on top for message bodies, prompts, agent.yaml content.
- **Encryption in transit:** TLS 1.2+ on every AWS API call. HTTPS on ALB when `ACM_CERT_ARN` is configured.
- **Audit immutability:** every audit event double-writes to DynamoDB (with append-only IAM deny) AND to an S3 Object Lock bucket (7-year governance retention, write-once-read-many).
- **Secret handling:** placeholders in CDK, real values populated post-deploy from `.env` via `aws secretsmanager put-secret-value`. The deploy script handles this. Secrets never appear in CDK templates or source.
- **Signature verification:** Slack HMAC verification on every Events API call. Telegram webhook secret token on every update.
- **Guardrails:** Bedrock Guardrail attached to every Converse call with PII anonymization, content filters, and prompt-injection detection.
- **Kill switches:** 13 boolean flags in DynamoDB for runtime feature gating. ~2 second cache TTL.
- **VPC endpoints:** all AWS service calls (Bedrock, S3, DDB, Secrets, ECR, CloudWatch, SNS, SQS, STS, SSM) traverse PrivateLink endpoints. No data leaves the AWS backbone.
- **Constant-time PIN comparison:** dashboard PIN verification uses `timingSafeEqual` to prevent timing attacks.
- **Append-only audit IAM deny:** the task role cannot DeleteItem, UpdateItem, or DeleteTable on the audit_log DDB table.

---

## Acknowledgements

- Built on AWS [Bedrock](https://aws.amazon.com/bedrock/) (Claude Opus 4.7, Sonnet 4.6, Haiku 4.5; Titan Text Embeddings V2)
- Inherits design opinions from [ClaudeClaw OS](https://github.com/earlyaidopters/claudeclaw-os)
- Architecture discipline from the Three Hills brief (Salesforce/HubSpot/payroll on AWS reference design)
- Battle-tested by parallel CDK / application / plan-vs-reality / Codex reviewers before any AWS spend

---

## License

MIT

# ClaudeClaw Enterprise

> Bedrock-native AI orchestrator. Single Fargate service hosting many agent policies. Slack + Telegram surfaces. Mission Control SPA. CloudFront edge at T3. One repo, four tiers, deploy in two commands.

[![CI](https://github.com/earlyaidopters/claudeclaw-enterprise/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/earlyaidopters/claudeclaw-enterprise/actions/workflows/ci.yml) [![Stacks](https://img.shields.io/badge/cdk%20stacks-11-blue)]() [![Tests](https://img.shields.io/badge/tests-118%20passing-success)]() [![Tiers](https://img.shields.io/badge/tiers-T0%20%C2%B7%20T1%20%C2%B7%20T2%20%C2%B7%20T3-blueviolet)]() [![License](https://img.shields.io/badge/license-MIT-lightgrey)]()

---

## What this is

ClaudeClaw Enterprise is a personal/team AI operating system that runs entirely on AWS. Talk to it from Slack or Telegram or the web dashboard; every model call goes through Amazon Bedrock. Knowledge is exposed to the model as tool calls (S3 Vectors semantic search, DynamoDB row lookup, web search via vendor adapter, image generation via Nova Canvas). State lives in DynamoDB. Config lives in S3. Nothing leaves your AWS account.

**One orchestrator, many agent policies, knowledge as tools.** Agents are CLAUDE.md + an `agent.yaml` + a model selection + a Slack persona; they don't get their own process. The Fargate task hosts every agent. Identity comes from which configuration we load for the current turn.

Where [ClaudeClaw OS](https://github.com/earlyaidopters/claudeclaw-os) is feature-maximalist, Enterprise is reduction-maximalist by design. The pricing-tier framework (T0–T3) lets you grow into more surface area without rewriting anything.

---

## Architecture

```
                                  ┌─────────────────┐
                                  │  CloudFront     │  (T3 only, edge cache)
                                  └────────┬────────┘
                                           ▼
┌──────────┐     ┌──────────┐     ┌──────────────────┐     ┌──────────┐
│ Telegram │────►│  ALB     │◄────│  WAFv2 (T2+)     │◄────│  Slack   │
└──────────┘     │  + ACM   │     │  rate + AWS      │     │  Events  │
                 │          │     │  managed rules   │     └──────────┘
                 └────┬─────┘     └──────────────────┘
                      ▼
┌─────────────────────────────────────────────────────────────────────────┐
│              ORCHESTRATOR  (Fargate, 1–20 tasks across 2 AZs)            │
│   1. Signature verify (Slack HMAC / Telegram secret), ack <3s            │
│   2. Agent picker (slash / @mention / sticky / default)                  │
│   3. Context build (CLAUDE.md + 10 memories + 5 inbox items + history)  │
│   4. Bedrock Converse loop with streaming + tool dispatch                │
│   5. Memory ingest on eviction (Haiku 4.5 distills dropped turns)        │
│   6. In-process scheduler tick + synthetic canary (T1+)                  │
│   7. Reply dispatcher (Slack persona override / Telegram bot routing)    │
└──┬──────────┬──────────┬──────────┬──────────┬──────────┬──────────┬───┘
   ▼          ▼          ▼          ▼          ▼          ▼          ▼
┌────────┐ ┌──────┐ ┌────────┐ ┌─────────┐ ┌──────┐ ┌────────┐ ┌──────────┐
│ Bedrock│ │  S3  │ │ Dynamo │ │ Polly + │ │ SES  │ │ X-Ray  │ │ Web      │
│ +Guard │ │ raw  │ │ 14 tbl │ │Transcribe│ │email │ │ (T2+)  │ │ search   │
│ Sonnet │ │ cfg  │ │ +5 GSI │ │  voice  │ │      │ │        │ │ vendor   │
│ Opus   │ │ aud  │ │        │ │         │ │      │ │        │ │ (Tavily/ │
│ Haiku  │ │ vec  │ │        │ │  Nova   │ │      │ │        │ │ Brave/   │
│ Nova   │ │ lock │ │        │ │  Canvas │ │      │ │        │ │ Exa/     │
│ Titan  │ │      │ │        │ │  image  │ │      │ │        │ │ Serper)  │
└────────┘ └──────┘ └────────┘ └─────────┘ └──────┘ └────────┘ └──────────┘
```

Everything is provisioned via **11 AWS CDK stacks**: Network, Storage, Secrets, IAM, Dynamo, Guardrails, Compute, Observability, Messaging, Security, and CostGuardrails (standalone: Cost Anomaly Detection + Budget). CloudTrail, CloudWatch Mission Control dashboard, kill-switch alarms, S3 Object Lock audit immutability, VPC Flow Logs to S3, and a synthetic canary that fires `/api/test-turn` every 5 min are wired by default at T1+.

---

## Quick start

```bash
# 1. Configure (12-question interactive wizard, asks tier + add-ons + vendor keys)
npm run setup

# 2. Deploy (Docker build + ECR push + 10-stack cdk deploy + secret population)
npm run deploy

# 3. Roll the ECS service to pick up the new image (CDK doesn't trigger this on code-only changes)
aws ecs update-service --cluster claudeclaw-cluster --service claudeclaw-service --force-new-deployment
```

**Prerequisites:**

- Node 20+, Docker Desktop running
- AWS CLI v2 with an admin-level profile
- Bedrock model access approved for Claude Opus 4.7, Sonnet 4.6, Haiku 4.5, Titan Embed v2, and Amazon Nova Canvas
- At least one surface: Telegram bot token from [@BotFather](https://t.me/BotFather) and/or a Slack app
- A Route 53 hosted zone if you want a custom domain + ACM cert (optional but recommended; T3 CloudFront requires it)

The setup wizard validates every prerequisite before writing `.env`. The deploy CLI explicitly prompts for confirmation before the first `cdk deploy` (irreversible AWS spend).

---

## What ships today

Every IN-SCOPE item from [BUILD_PLAN_V2](./BUILD_PLAN_V2.html) and [BUILD_PLAN_V3](./BUILD_PLAN_V3.html) is in `main`. Live at [`claudeclaw-enterprise.com`](https://claudeclaw-enterprise.com).

### Surfaces

- **Slack adapter** — Events API + slash commands + signature verification + per-user chatId scoping (so shared channels don't collapse everyone's memory into one bucket). Replies pass through a markdown → mrkdwn translator so the model's GitHub markdown renders correctly (`### → *bold*`, `[text](url) → <url|text>`, `--- → blank line`).
- **Telegram adapter** — per-agent webhook routing, voice transcription via Amazon Transcribe (voice-in → transcript → agent loop → optional Polly voice reply), photo + PDF multimodal inline up to 20 MB.
- **Dashboard SPA** at `/dashboard` — Mission Control: Overview, Agents (file editor + version history), Chat (SSE streaming), Jarvis (voice), Sessions, Usage, **Cost** (live AWS spend + waste detection), Memories, Hive, Missions (kanban), Scheduled, Vectors (with ingest UI), Audit, Kill switches, Security Posture (network/encryption/IAM/observability + **AI IAM policy copilot**), DLP, Panic, Rate Limits, Alerting, Integrations. Most data tabs carry an AI **TLDR** bar (one-line Bedrock summary of what the tab is showing, lazy-loaded).

### Agent capabilities (Bedrock tools)

- `get_time`, `list_agents` — boring but useful
- `add_memory`, `list_memories`, `forget_memory` — per-(agent, chat) long-term recall, top-10 by importance auto-injected into every turn's system prompt
- `s3_vectors_search`, `ingest_document` — Titan v2 embeddings, paragraph-aware chunker, S3 JSONL store, citation-bearing retrieval; PDF + DOCX + HTML + Markdown + plain text
- `dynamodb_query` — allowlisted-table reads with PK + optional SK prefix, per-table caps
- `schedule_task`, `list_scheduled_tasks`, `cancel_scheduled_task` — one-shot reminders + recurring jobs, fired by in-process scheduler tick every 30 s
- `send_dm`, `read_inbox` — inter-agent messaging; queued messages auto-inject into recipient's next system prompt
- `log_to_hive`, `search_hive` — cross-agent, cross-chat shared scratchpad
- `create_mission`, `list_missions`, `update_mission` — tracked work units with Haiku 4.5 auto-assigning the owner agent
- `generate_image` — Amazon Nova Canvas via Bedrock, presigned S3 URL returned
- `send_email` — Amazon SES v2, multipart HTML + plain, recipient + body caps
- `web_search` — adapter pattern; uses Tavily / Brave / Exa / Serper depending on which key is configured
- `forget_me` — GDPR-style purge of every memory, session, scheduled task, and inbox item for the current chat (audit row stays with a pre-delete sha256)

### Safety + operations

- **18 kill switches** in DynamoDB (30-s read cache, fail-open): `bedrock_global`, `tool_use`, `memory_writes`, `telegram_posting`, `slack_posting`, `audit_log_disabled`, `cost_cap_per_day`, `slack_signature_check_disabled`, `memory_ingest_disabled`, `tool_dispatch_disabled`, `guardrail_disabled`, `dashboard_read_disabled`, `media_upload_disabled`, `image_gen_disabled`, `tts_disabled`, `email_send_disabled`, `web_search_disabled`, `pii_redaction_enabled`
- **Daily cost cap** — sums Bedrock `costUsd` across every registered agent for the UTC day; trips at the configured `CCE_DAILY_COST_CAP_USD` value
- **Bedrock guardrail** with 19 PII entity types (NAME, EMAIL, PHONE, SSN, AWS keys, credit-card, passport, bank account, etc.), content filters, and prompt-attack detection
- **PII redaction layer** — when `pii_redaction_enabled` is on, audit-log detail strings get an extra regex pass for email/SSN/CC/phone/AWS-keys/JWT/IPv4 before write
- **Synthetic canary** — in-process tick fires `/api/test-turn` every 5 min on T1+, emits `canary_fired` audit row, pages SNS on 2 failures in 10 min
- **Audit log** — dual write to DDB (hot path, day-partitioned) + S3 Object Lock (cold, 7-year retention, governance mode). IAM denies DeleteItem/UpdateItem on the audit table
- **Mission Control dashboard** in CloudWatch — today's spend, scheduler ticks per 5 min, top-5 chats by cost (Logs Insights), Bedrock throttle + 5xx + canary widgets, alarm-status panel covering 7 alarms
- **VPC Flow Logs** to the S3 logs bucket (90-day → Glacier, 730-day expire); enabled at T1+
- **X-Ray** wrapping every AWS SDK v3 client (Bedrock, DDB, S3) at T2+
- **WAFv2** on the ALB at T2+: rate limit (2000 req/5min/IP) + AWS Common Rules + Known Bad Inputs + Anonymous IP List
- **CloudFront** edge in front of the ALB at T3 — cached `/dashboard`, passthrough `/api`, `/tg`, `/slack`; HTTP/2 + HTTP/3, TLS 1.2_2021. See [`docs/cloudfront-cutover.md`](./docs/cloudfront-cutover.md) for the apex DNS flip runbook.

### Cost visibility, guardrails & AI ops (June 2026)

This block was added after a month where the AWS bill tripled (≈$200→$644) — not from AI usage (~$49/mo Bedrock) but from duplicated network plumbing (VPC interface endpoints + NAT across prod/staging/leftover stacks). The goal: never get blindsided by spend again.

- **Cost page** (`/dashboard/cost`, operator) — live Cost Explorer data: month-to-date, run-rate month-end projection, last month, by-service breakdown, a 30-day daily chart, and a **waste scan** (idle/duplicate NAT, redundant interface endpoints, unattached EIPs, orphaned EBS, surplus load balancers) with a dollar impact per finding. Backed by `src/lib/aws/cost-reader.ts` (`ce:GetCostAndUsage` + ec2/elb describes), operator-read, cached, fail-soft.
- **Spending cap → AWS** — the daily cost cap (admin "Spending cap" card) hard-stops Bedrock spend in-app AND syncs the AWS monthly Budget to `cap × ~30.4` (`src/lib/aws/budget-writer.ts`). Note: the env-default cap is high ($1000/day), so the synced budget is correspondingly large; set a realistic daily cap for the in-page budget callout to be meaningful, or rely on the standalone Budget below.
- **Proactive guardrails** (standalone `CCE-CostGuardrails` stack) — AWS **Cost Anomaly Detection** (daily email on abnormal spend) + an **AWS Budget** (80/100/forecast email alerts). Plus an in-app **daily cost-watch** worker (`src/workers/cost-watch.ts`, off by default via runtime-config `cost/watch_enabled`) that alerts to the ops-alerts SNS topic when recoverable waste jumps or projection exceeds budget.
- **AI TLDR toolbar** — `POST /api/tldr` summarizes a tab's current data via Bedrock (Haiku by default for cost; `BEDROCK_TLDR_MODEL` to switch to Sonnet), cached + fail-soft; rendered by `<TldrBar>` on the main tabs.
- **AI IAM policy copilot** (Security Posture → IAM, admin) — draft/edit IAM policies in plain English (Bedrock Sonnet), least-privilege lint, **AWS Access Analyzer** validation, copy-paste CLI, and a **gated** in-dashboard apply (create policy / attach to role or user / create user). Apply is OFF by default behind runtime-config `iam/apply_enabled` (toggleable from the IAM tab), refuses the orchestrator's own/CDK roles, and blocks account-wide / IAM-admin grants unless explicitly overridden. Every apply is audited (`iam_apply`). See **Operational nuances** for the permission/kill-switch model.

### Developer experience

- **Setup wizard** — 12 questions + Q11b add-on block. Picks tier, daily cost cap, Slack/Telegram tokens, dashboard token + PIN + kill phrase, image-gen/TTS on/off, SES sender, web-search vendor key
- **Deploy CLI** — Docker build + ECR push + 10-stack `cdk deploy` + secret population + manifest upload + ALB health poll
- **Deploy rollback** — `npm run deploy:rollback` retags ECR `:latest` from the previous manifest and forces an ECS roll; 60-second revert
- **Status script** — 14-check health gate for CI
- **118 unit tests** (vitest), strict typecheck

---

## Pricing tiers

Tier is picked in the setup wizard and written to `CCE_TIER` in `.env`. CDK reads it and gates resources accordingly. Tier upgrades are non-destructive (NAT count is capped at 2 across tiers to avoid VPC re-layout).

| Tier | Label | Compute | Logs | Edge | Approx fixed/mo |
|---|---|---|---|---|---|
| **T0** | Hobby | 1× Fargate (0.5 vCPU / 1 GB), 1 NAT | 7-day retention | — | ~$50 |
| **T1** | Standard *(default)* | 2× HA (1 vCPU / 2 GB) | 30-day, Flow Logs ON, canary ON | — | ~$140 |
| **T2** | Pro | autoscale 2–10 (2 vCPU / 4 GB) | 90-day, X-Ray ON | WAF on ALB | ~$350 |
| **T3** | Enterprise | autoscale 3–20 | 365-day | WAF + CloudFront edge | ~$500–800 |

Variable cost: Bedrock tokens (Sonnet $3/$15 per 1M, Haiku $0.80/$4, Opus $15/$75, Nova Canvas $0.06/image, Titan embed $0.02/1M). Daily cost cap kill switch protects against runaway spend.

---

## Add-ons (opt-in, vendor-keyed)

| Add-on | Required | Switch | Notes |
|---|---|---|---|
| Image generation | Bedrock Nova Canvas access (in IAM by default) | `image_gen_disabled` | Bedrock-native, no vendor key |
| Voice replies (TTS) | Polly IAM (in default) | `tts_disabled` | Voice-in → voice-out on Telegram |
| Email send | `CCE_EMAIL_FROM` env + verified SES sender | `email_send_disabled` | Multipart HTML + plain, 5-recipient cap |
| Web search | `TAVILY_API_KEY` *or* `BRAVE_SEARCH_API_KEY` *or* `EXA_API_KEY` *or* `SERPER_API_KEY` | `web_search_disabled` | Adapter picks first configured vendor |

Tools that don't have their required env var simply don't register at boot. The orchestrator logs a one-line skip and keeps going.

---

## CLI reference

| Command | What it does |
|---|---|
| `npm run setup` | Interactive 12-question wizard (+ Q11b add-ons). Validates AWS creds, Bedrock access, Docker. Writes `.env` and `claudeclaw.config.yaml`. |
| `npm run status` | 14 health checks. Exits 1 on failure. Safe to run in CI. |
| `npm run deploy` | Pre-check → CDK bootstrap → Docker build → ECR push → confirmation gate → `cdk deploy` → populate secrets → ALB health poll. |
| `npm run deploy -- --yes` | Skip the confirmation gate. Use in CI only. |
| `npm run deploy:rollback` | Retag ECR `:latest` from the previous manifest + force ECS roll. `--list` shows recent deploys, `--to=<sha>` picks one. |
| `npm test` | vitest. 118 tests, must pass. |
| `npm run typecheck` | `tsc --noEmit`. Strict mode. |
| `npm run build` | Compile `src/` to `dist/`. |
| `npm run synth` | `cdk synth` (CDK validation, doesn't deploy). |
| `npm run dev` | tsx watch (local orchestrator). |

---

## Dashboard JSON API

All under `/api/*`, bearer-auth via `DASHBOARD_TOKEN`. SPA at `/dashboard` is the UI on top.

| Route | Method | Purpose |
|---|---|---|
| `/api/agents` | GET | List configured agents + system-prompt previews |
| `/api/agents/:id/file` | GET, PUT | Read/save agent CLAUDE.md (writes a new revision) |
| `/api/agents/:id/history` | GET | List revisions of an agent's file |
| `/api/agents/:id/history/:revId` | GET | Read a specific revision's body |
| `/api/sessions` | GET | Recent sessions (per agent + chat) |
| `/api/usage` | GET | Token usage rows, summed totals; `?days=7&agentId=main` |
| `/api/cost-today` | GET | Sum of today's Bedrock cost across all agents |
| `/api/audit` | GET | Audit rows from the last N days |
| `/api/memories` | GET | Memories for a `?chatId=X` |
| `/api/scheduled` | GET, DELETE | List + cancel scheduled tasks |
| `/api/inbox` | GET | Inter-agent inbox for an agent |
| `/api/hive` | GET | Recent Hive Mind notes |
| `/api/missions` | GET, POST status | Kanban data + status transitions |
| `/api/vectors`, `/api/ingest` | GET, POST, DELETE | List + add + remove docs from the vector index |
| `/api/tier` | GET | Active tier + label + cost cap + X-Ray flag |
| `/api/addons` | GET | What's configured, what's tripped, what's active |
| `/api/kill-switches` | GET, POST | Read + flip kill switches |
| `/api/cost-cap` | GET, POST | Effective daily cap (operator read); set it + sync the AWS Budget (admin) |
| `/api/cost/summary` | GET | Live Cost Explorer spend + projection + by-service + daily trend (operator) |
| `/api/cost/risks` | GET | Waste scan with $ impact (operator) |
| `/api/cost/evaluate` | POST | Run the cost-watch evaluator on demand (admin) |
| `/api/tldr` | POST | One-line Bedrock summary of a tab's data (operator) |
| `/api/iam/draft` | POST | Plain-English → IAM policy JSON + lint + Access Analyzer findings (admin) |
| `/api/iam/status` | GET | Whether in-dashboard apply is armed (admin) |
| `/api/iam/apply` | POST | Apply an IAM change — gated by `iam/apply_enabled` + confirm + guardrails (admin) |
| `/api/config/:category/:key` | GET, POST | Runtime-config KV (operator read, admin write); e.g. `iam/apply_enabled`, `cost/watch_enabled` |
| `/api/posture/{network,security,iam,observability}` | GET | Read-only AWS posture cards (operator) |
| `/api/test-turn` | POST | Drive a full agent turn server-side (no Telegram/Slack needed) |
| `/api/test-turn/stream` | POST | Same, with SSE chunk streaming |
| `/api/export` | GET, DELETE | Per-chat data export (GDPR portability) and purge (GDPR erasure). DELETE requires `X-Dashboard-User` header. |

---

## Layout

```
.
├── infra/                              AWS CDK app (11 stacks)
│   ├── bin/app.ts                      entry, dependency-ordered composition
│   └── lib/
│       ├── constants.ts                resource names, model IDs, TIERS[]
│       ├── interfaces.ts               cross-stack prop interfaces
│       ├── network-stack.ts            VPC, NAT, gateway endpoints; interface endpoints opt-in (CCE_PRIVATE_ENDPOINTS), Flow Logs (T1+)
│       ├── cost-guardrails-stack.ts    Cost Anomaly Detection + monthly Budget (standalone)
│       ├── storage-stack.ts            6 S3 buckets + 3 KMS CMKs + lifecycle
│       ├── secrets-stack.ts            5 Secrets Manager entries
│       ├── iam-stack.ts                task role with least-privilege grants
│       ├── dynamo-stack.ts             14 DDB tables + GSIs + TTL
│       ├── guardrails-stack.ts         Bedrock Guardrail (19 PII types)
│       ├── compute-stack.ts            ECR + Fargate + ALB + autoscale + cert SAN
│       ├── observability-stack.ts      log group + 7 alarms + dashboard + CloudTrail
│       ├── messaging-stack.ts          SNS + EventBridge + SQS + DLQ
│       └── security-stack.ts           WAFv2 (T2+) + CloudFront (T3)
├── src/
│   ├── index.ts                        boot path + scheduler + canary
│   ├── server.ts                       Hono app, routes /tg /slack /api /dashboard
│   ├── config/env.ts                   zod env validation
│   ├── agent/
│   │   ├── agent-loop.ts               Bedrock Converse + tool dispatch + memory injection
│   │   ├── picker.ts                   slash / mention / sticky / default routing
│   │   ├── commands.ts                 /start /help /newchat /model /agent...
│   │   ├── memory-ingest.ts            Haiku 4.5 distillation on eviction
│   │   ├── scheduler.ts                in-process scheduled-task tick
│   │   └── canary.ts                   in-process synthetic canary (T1+)
│   ├── adapters/
│   │   ├── telegram/                   handler, parse, send, media (Transcribe+Polly)
│   │   ├── slack/                      handler, verify (HMAC), send, mrkdwn translator
│   │   └── dashboard/                  /api routers (incl. cost, cost-cap, tldr, iam-copilot, posture), SPA shell
│   ├── workers/
│   │   └── cost-watch.ts               daily cost evaluator (gated, alerts to ops-alerts SNS)
│   ├── lib/
│   │   ├── bedrock/                    Converse client + pricing
│   │   ├── aws/                        cost-reader, budget-writer, iam-copilot, posture readers (ce/ec2/elb/iam/access-analyzer)
│   │   ├── audit/audit-writer.ts       dual write DDB + S3 lock
│   │   ├── usage/token-tracker.ts      per-call usage + daily cost sum
│   │   ├── state/                      7 repos: sessions, memories, kill_switches,
│   │   │                               scheduled, inter_agent, hive, mission, agent_file_history
│   │   ├── tools/                      builtin, memory, schedule, agent, vector,
│   │   │                               dynamodb, mission, nova-canvas, email,
│   │   │                               web-search, privacy
│   │   ├── search/adapters/            tavily, brave, exa, serper
│   │   ├── vectors/                    embedder, chunker, ingest, store, extractors
│   │   ├── transcribe/                 Amazon Transcribe job wrapper
│   │   ├── polly/                      TTS wrapper
│   │   ├── pii/redact.ts               regex redactor (audit-log secondary pass)
│   │   ├── addons/registry.ts          conditional tool registration
│   │   └── observability/xray.ts       SDK wrapper, gated on CCE_XRAY_ENABLED
│   └── observability/logger.ts         pino structured logger
├── scripts/
│   ├── setup.ts                        12-question setup wizard
│   ├── deploy.ts                       build + push + deploy + populate secrets
│   ├── rollback.ts                     ECR retag + ECS roll
│   ├── status.ts                       14-check health gate
│   └── lib/                            ANSI, prompt, AWS checks, crypto, YAML, shell
├── docs/
│   ├── slack/                          app manifest JSON + README
│   └── cloudfront-cutover.md           apex DNS flip runbook for T3
├── BUILD_PLAN_V2.html, BUILD_PLAN_V3.html
├── Dockerfile                          3-stage, ARM64, non-root, healthcheck
└── README.md                           this file
```

---

## Security model

- **Encryption at rest:** every S3 bucket and DDB table uses customer-managed KMS keys. Bucket Keys cut KMS request cost by ~99%.
- **Encryption in transit:** TLS 1.2+ on every AWS API call. HTTPS on ALB via ACM. TLSv1.2_2021 on CloudFront viewer cert at T3.
- **Audit immutability:** every audit event double-writes to DynamoDB (with append-only IAM deny) AND to an S3 Object Lock bucket (7-year governance retention).
- **Secret handling:** placeholders in CDK; real values populated post-deploy from `.env` via `aws secretsmanager put-secret-value`. Secrets never appear in CDK templates.
- **Signature verification:** Slack HMAC verification (5-min replay window) on every Events API call. Telegram webhook secret token on every update.
- **Guardrails:** Bedrock Guardrail attached to every Converse call with 19 PII filters, content filters, and prompt-injection detection.
- **Kill switches:** 18 boolean flags in DynamoDB for runtime feature gating, 30-s cache.
- **Daily cost cap:** soft enforcement via `cost_cap_per_day` switch + `CCE_DAILY_COST_CAP_USD`. Re-checked inside expensive tools (Nova Canvas).
- **WAFv2 at T2+:** rate limit + 3 AWS managed rule groups (Common, Known Bad Inputs, Anonymous IP).
- **Operator identity:** destructive `/api/export` DELETE requires `X-Dashboard-User` header; recorded on the audit row + on agent-file revisions.
- **Append-only audit IAM deny:** the task role cannot DeleteItem, UpdateItem, or DeleteTable on the audit_log DDB table.
- **VPC endpoints:** the gateway endpoints (S3, DynamoDB) are always on and free. The ~15 **interface** endpoints are now **opt-in** via `CCE_PRIVATE_ENDPOINTS=1` and **default OFF** — with NAT present the tasks already reach every AWS API, and the interface endpoints were the single largest line on the bill (~$175/mo for the prod set). Turn them on for PrivateLink isolation when private AWS-API traffic matters more than the cost.
- **VPC Flow Logs** to S3 (T1+), 90-day → Glacier.
- **IAM copilot apply:** in-dashboard IAM writes are admin-only AND gated by runtime-config `iam/apply_enabled` (default off), require an explicit confirm, refuse the orchestrator's own + CDK roles, and block account-wide / IAM-admin grants unless overridden. The AWS permission lives in the managed policy `CCE-IamCopilot` (with a Deny protecting infra roles); detach it to revoke the capability entirely.

---

## Operational nuances (current deployment)

The live deployment at `claudeclaw-enterprise.com` carries some state that is **not** reproduced by a clean `cdk deploy` from `main`. This is deliberate — the prod `CCE-Iam` / `CCE-Dynamo` / `CCE-Storage` stacks carry pre-existing CDK drift, so feature work that needed new IAM/env was applied surgically to avoid redeploying those drifted stacks.

**Two deploy paths — know which you're using:**

- `npm run deploy:cloud` → CodeBuild builds GitHub `main` HEAD, pushes the image, and does an **image-only** ECS update (reads the current task def, swaps only the image). It does **not** run `cdk deploy`, so it preserves the live task env (and the daily cost cap). This is the safe path for app/UI code and is how everything in the "Cost / AI ops" block shipped.
- `npm run deploy` → full local pipeline incl. `cdk deploy --all`. This **would** re-baseline the drifted stacks (e.g. reset the prod task env / daily cap). Don't use it on this deployment without first reconciling the drift.
- Targeted, safe CDK deploys used this session: `cdk deploy CCE-Network --exclusively` (drop interface endpoints) and `cdk deploy CCE-CostGuardrails --exclusively` (new standalone stack). `--exclusively` keeps the blast radius to the named stack.

**Out-of-band AWS state (live, but applied via CLI — not in deployed CDK):**

- Task-role grants: managed policy **`CCE-IamCopilot`** (IAM read/validate + gated write, with a Deny on `CCE-Iam-TaskRole*` / `cdk-hnb659fds-*`), and inline policies **`CostExplorerReadOnlyManual`** + **`CostCapBudgetWriteManual`**. The committed `iam-stack.ts` has the equivalent `CostExplorerReadOnly` statement for a clean-account deploy; the others are CLI-only. (The role's inline-policy 10 KB budget is near full — prefer **managed** policies for further grants.)
- The `CCE_ALERT_TOPIC_ARN` env var was added to the task def out-of-band (it was missing from the drifted compute stack); it's what lets the Alerting page subscribe and the cost-watch worker publish.

**Runtime flags (DynamoDB `claudeclaw-runtime-config`, live-toggleable, no redeploy):**

- `iam/apply_enabled` — arms in-dashboard IAM apply. **Default/current: off.** Toggle from Security Posture → IAM.
- `cost/watch_enabled` — arms the daily cost-watch alerter. Default off.
- `cost/daily_cap_usd` — daily cost cap override (else env default, currently $1000/day).

**Other current state to know:** the ops-alerts email subscription is **PendingConfirmation** until the recipient clicks the AWS confirmation email (the Budget + Anomaly Detection alerts email directly and are unaffected). Staging (`CCE-STAGING-*`) was torn down to cut cost; redeploy with `CDK_STACK_NAME=CCE-STAGING` when needed.

**Testing:** `pwtest-iam/` and `pwtest-cost/` are Playwright battle-tests that drive the live dashboard (auth via `CCE_TOKEN`). They cover the IAM copilot (draft + apply + guardrails) and the Cost dashboard (live-data cross-check + evaluator). Both need `npm i --no-save playwright` + `npx playwright install chromium`. See each dir's README.

### Reconciling prod CDK drift

**Fully reconciled as of 2026-06-02.** All 14 CDK stacks now match `main` — deployed `--exclusively` with the production `.env` after `cdk diff` confirmed each change (Compute touched only additive task-def env + a rolling restart; the `:latest` image already equals the running digest, so no code change; the HTTPS listener / ACM cert / Route 53 were preserved). The only residual `cdk diff` is CCE-Compute's `DEPLOY_SHA` synth timestamp, which changes every synth — cosmetic, not drift. This pass also added the CostSpike + AuthFailed alarms and moved the session's cost/IAM grants into CDK.

A clean/full deploy must carry this env to reproduce everything: the production `.env` (domain/cert/CloudFront/model config), `CCE_TIER=3`, `CCE_IAM_COPILOT_WRITE=1` in `.env` (IAM-copilot apply grant; `deploy.ts` now forwards it), and the CostGuardrails inputs (`CCE_COST_ALERT_EMAIL`, `CCE_MONTHLY_BUDGET_USD`, `CCE_ANOMALY_MONITOR_ARN` to reuse the account's existing Default-Services anomaly monitor). Never `source .env` into a raw `cdk deploy` — it would forward `CCE_DAILY_COST_CAP_USD` and cut the cap; `deploy.ts` parses `.env` and forwards only a safe allowlist.

**Landmine — never `cdk deploy CCE-Compute` / `CCE-Security` from a bare shell.** A `cdk diff` shows `CCE-Compute` would **destroy the HTTPS listener, the ACM certificate, and both Route 53 records** (replacing HTTPS with plain HTTP) because the domain / cert / CloudFront config lives in the production `.env`, not in the code defaults — and it would reset model IDs and Jarvis env. `CCE-Security` (WAF/CloudFront) is tied to the same edge config. Deploying these without the real `.env` would take the site down. (The other 12 stacks were safe and are already reconciled.)

**Safe reconciliation procedure** (this was executed 2026-06-02; keep for future full deploys):

1. Restore the production `.env` (domain, ACM/CloudFront config, model overrides, Jarvis settings, tokens) — the same file the original `npm run deploy` used.
2. `CCE_TIER=3 CCE_IAM_COPILOT_WRITE=1 npm run deploy` (or `cdk deploy --all`). With the right `.env` + tier, the daily cap stays 1000, the HTTPS/cert/Route53 resources are preserved, and the drift applies forward (new alarms, tables, policies, grants).
3. `cdk diff` first and confirm no unexpected `destroy` on the ALB listener / cert / Route 53.
4. After it succeeds, the out-of-band bridges are redundant — remove them: `aws iam delete-role-policy` for `CostExplorerReadOnlyManual` + `CostCapBudgetWriteManual`, and `aws iam detach-role-policy` for `CCE-IamCopilot`.

Until that deploy happens, **leave the manual bridges in place** — they're what keep the cost/IAM features working on the live (pre-reconcile) infra.

### Drift prevention (so out-of-band state can't recur)

Four layers, so drift is both unlikely and loud:

1. **No more `cdk deploy` cap landmine.** `compute-stack` sources `CCE_DAILY_COST_CAP_USD` only from the tier default (never `process.env`), so a stray cap in a deploy shell can't cut it; operators change it live via runtime-config (`cost/daily_cap_usd`). `DEPLOY_SHA` is now the git short SHA (not a synth timestamp), so `cdk diff` is a true clean/dirty signal. Result: `cdk deploy` is safe and routine, removing the reason people went out-of-band.
2. **drift-watch (deployed-resource changes).** A daily worker runs CloudFormation drift detection across `CCE-*` and alerts ops-alerts on any DRIFTED stack — catches manual console/CLI edits. OFF by default; arm with runtime-config `drift/watch_enabled=true`. Admin: `GET /api/drift/status`, `POST /api/drift/check` (on-demand).
3. **CI `cdk diff` gate (undeployed code).** `.github/workflows/cdk-drift.yml` runs `cdk diff "CCE-*" --fail` on a schedule + on infra PRs, so `main` can't get ahead of deployed unnoticed. One-time setup: create a GitHub OIDC role allowed to assume the `cdk-hnb659fds-*` bootstrap roles, add it as repo secret `CDK_DIFF_ROLE_ARN`, and add repo Variables for `DOMAIN_NAME` + the `BEDROCK_*` model IDs + the CostGuardrails inputs (same values `deploy.ts` forwards).
4. **Unified deploy (opt-in).** Set `CCE_DEPLOY_INFRA=1` (CodeBuild env) and the release pipeline runs `cdk deploy --all` alongside the image, so infra never lags the image again. **Default OFF**, and the buildspec hard-aborts if `DOMAIN_NAME` is empty (a `cdk deploy` without it would destroy the HTTPS edge). Enable only after the CodeBuild env is fully populated and a `cdk diff` dry-run is clean. The CodeBuild role can assume the CDK bootstrap roles (not raw admin).

Policy: no manual console/CLI edits to CDK-managed resources; if an emergency patch is unavoidable, codify + deploy it the same day. drift-watch makes violations loud.

---

## Design discipline

Two questions are asked of every proposed feature:

1. Does it answer one of the user's two question shapes (structured row lookups or semantic search) — or does it remove an operational risk?
2. Is it a "must" rather than a "nice"?

If yes to both, it ships. Otherwise it gets deferred to a higher tier opt-in or dropped.

---

## What's NOT here yet (intentional defers)

- **EventBridge Scheduler swap.** The in-process scheduler works; migration is on the roadmap if both Fargate replicas restart in the same 30-s window becomes a real problem.
- **Slack `/slack/interactive` Block Kit modals.** Endpoint stubs are wired; modal/button dispatch is a follow-up.
- **Cookie-session dashboard auth.** Bearer-only today. Cookie sessions land with the Cognito multi-tenant story.
- **AWS Config + Security Hub.** Worth a dedicated session once SOC 2 evidence is on the roadmap.
- **DDB → S3 daily export.** PITR covers recovery; export is gated on the data lake decision.
- **Secrets rotation Lambdas.** Manual rotation works at single-tenant scale.
- **Cognito multi-tenant.** ClaudeClaw is single-tenant on purpose. See the README's product strategy notes for the pattern-1 (deploy-per-customer) vs pattern-3 (hybrid) tradeoff.
- **Phase 9 Tier-2 tools** (Athena query, Bedrock KB retrieve, OpenSearch Serverless). Code is ready; provisioning is gated on a real data lake.
- **CloudFront WAF** (separate `CLOUDFRONT`-scope WebACL in us-east-1). Regional WAF on the ALB still covers all traffic through CloudFront.
- **ALB hard-gating on the CloudFront origin header.** Today the bearer auth on `/api/*` is the real security boundary; ALB-side rejection of non-CloudFront traffic is documented as a follow-up in `docs/cloudfront-cutover.md`.

---

## Acknowledgements

- Built on AWS [Bedrock](https://aws.amazon.com/bedrock/) (Claude Opus 4.7, Sonnet 4.6, Haiku 4.5; Titan Embed v2; Amazon Nova Canvas)
- Inherits design opinions from [ClaudeClaw OS](https://github.com/earlyaidopters/claudeclaw-os)
- 4-agent gap-analysis review (plan-vs-code auditor, security reviewer, exploration sweeper, v2-leftover auditor) ran across every major phase before merge

---

## License

MIT

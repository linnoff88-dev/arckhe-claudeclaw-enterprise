# ClaudeClaw Enterprise

> Bedrock-native AI orchestrator. Single Fargate service hosting many agent policies. Slack + Telegram surfaces. Mission Control SPA. CloudFront edge at T3. One repo, four tiers, deploy in two commands.

[![CI](https://github.com/earlyaidopters/claudeclaw-enterprise/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/earlyaidopters/claudeclaw-enterprise/actions/workflows/ci.yml) [![Stacks](https://img.shields.io/badge/cdk%20stacks-10-blue)]() [![Tests](https://img.shields.io/badge/tests-118%20passing-success)]() [![Tiers](https://img.shields.io/badge/tiers-T0%20%C2%B7%20T1%20%C2%B7%20T2%20%C2%B7%20T3-blueviolet)]() [![License](https://img.shields.io/badge/license-MIT-lightgrey)]()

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

Everything is provisioned via **10 AWS CDK stacks**: Network, Storage, Secrets, IAM, Dynamo, Guardrails, Compute, Observability, Messaging, Security. CloudTrail, CloudWatch Mission Control dashboard, kill-switch alarms, S3 Object Lock audit immutability, VPC Flow Logs to S3, and a synthetic canary that fires `/api/test-turn` every 5 min are wired by default at T1+.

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
- **Dashboard SPA** at `/dashboard` — Mission Control: Overview (today spend, kill-switch status, active add-ons), Agents (file editor + version history), Chat (SSE streaming), Sessions, Usage, Memories, Hive, Missions (kanban), Scheduled, Vectors (with ingest UI), Audit, Kill switches.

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
| `/api/test-turn` | POST | Drive a full agent turn server-side (no Telegram/Slack needed) |
| `/api/test-turn/stream` | POST | Same, with SSE chunk streaming |
| `/api/export` | GET, DELETE | Per-chat data export (GDPR portability) and purge (GDPR erasure). DELETE requires `X-Dashboard-User` header. |

---

## Layout

```
.
├── infra/                              AWS CDK app (10 stacks)
│   ├── bin/app.ts                      entry, dependency-ordered composition
│   └── lib/
│       ├── constants.ts                resource names, model IDs, TIERS[]
│       ├── interfaces.ts               cross-stack prop interfaces
│       ├── network-stack.ts            VPC, 12 endpoints, Flow Logs to S3 (T1+)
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
│   │   └── dashboard/                  /api router, SPA shell, public/{index.html,app.js}
│   ├── lib/
│   │   ├── bedrock/                    Converse client + pricing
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
- **VPC endpoints:** 12 PrivateLink endpoints (Bedrock, S3, DDB, Secrets, ECR ×2, CloudWatch ×2, SNS, SQS, STS, SSM); 3 more at T2+ (Athena, Glue, Bedrock Agent Runtime).
- **VPC Flow Logs** to S3 (T1+), 90-day → Glacier.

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

# ClaudeClaw Enterprise

> Bedrock-native AI orchestrator. Single Fargate service hosting many agent policies. Slack + Telegram + browser voice surfaces. Mission Control SPA. CloudFront edge at T3. One repo, four tiers, deploy in two commands.

[![CI](https://github.com/earlyaidopters/claudeclaw-enterprise/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/earlyaidopters/claudeclaw-enterprise/actions/workflows/ci.yml) [![Stacks](https://img.shields.io/badge/cdk%20stacks-15-blue)]() [![Tests](https://img.shields.io/badge/tests-611%20passing-success)]() [![Tiers](https://img.shields.io/badge/tiers-T0%20%C2%B7%20T1%20%C2%B7%20T2%20%C2%B7%20T3-blueviolet)]() [![License](https://img.shields.io/badge/license-MIT-lightgrey)]()

---

## What this is

ClaudeClaw Enterprise is a personal/team AI operating system that runs entirely on AWS. Talk to it from Slack, Telegram, or the web dashboard (including a browser voice co-pilot); every model call goes through Amazon Bedrock. Knowledge is exposed to the model as tool calls (S3 Vectors semantic search, DynamoDB row lookup, web search via vendor adapter, image and document generation). State lives in DynamoDB. Config lives in S3. Nothing leaves your AWS account.

**One orchestrator, many agent policies, knowledge as tools.** Agents are a CLAUDE.md + an `agent.yaml` + a model selection + a Slack persona; they don't get their own process. The Fargate task hosts every agent. Identity comes from which configuration we load for the current turn.

Where [ClaudeClaw OS](https://github.com/earlyaidopters/claudeclaw-os) is feature-maximalist, Enterprise is reduction-maximalist by design. The pricing-tier framework (T0 to T3) lets you grow into more surface area without rewriting anything.

![ClaudeClaw OS vs Enterprise: same brain, very different bodies](docs/diagrams/os-vs-enterprise/01_comparison_table.png)

---

## Architecture

The request path at a glance, a message becomes a reply:

![ClaudeClaw Enterprise: message to reply](docs/diagrams/system-flow/00_master_flow.png)

The same path in detail, with what each stage talks to:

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
│              ORCHESTRATOR  (Fargate, 1-20 tasks across 2 AZs)            │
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
│ +Guard │ │ raw  │ │ 31 tbl │ │Transcribe│ │email │ │ (T2+)  │ │ search   │
│ Sonnet │ │ cfg  │ │        │ │  voice  │ │      │ │        │ │ vendor   │
│ Opus   │ │ aud  │ │        │ │  + Nova │ │      │ │GuardDuty│ │ (Tavily/ │
│ Haiku  │ │ vec  │ │        │ │  Sonnet │ │      │ │ Config │ │ Brave/   │
│ Nova   │ │ lock │ │        │ │ (Jarvis)│ │      │ │ (T3)   │ │ Exa/     │
│ Titan  │ │      │ │        │ │  Canvas │ │      │ │        │ │ Serper)  │
└────────┘ └──────┘ └────────┘ └─────────┘ └──────┘ └────────┘ └──────────┘
```

Everything is provisioned via **15 AWS CDK stacks**, instantiated in dependency order: Network, Storage, Guardrails, Secrets, Dynamo, Messaging, IAM, Compute, Observability, Security, Backup, Chaos, Extensions, and the standalone CostGuardrails, plus an opt-in CodeBuild deploy stack (`CCE_CODEBUILD_ENABLED=1`). CloudTrail, a CloudWatch Mission Control dashboard, 9 alarms, S3 Object Lock audit immutability, VPC Flow Logs to S3, a daily DynamoDB point-in-time export, and a synthetic canary that fires `/api/test-turn` every 5 min are wired by default at T1+. GuardDuty threat detection and AWS Config compliance recording come online at T3.

![The 15 CDK stacks, grouped by role and deployed in dependency order](docs/diagrams/architecture/01_infra_stacks.png)

---

## How a message becomes a reply

The seven stages of the request path, rendered with Gemini 3 Pro Image. Each one maps to a step in the orchestrator pipeline above.

**1. Slack / Telegram.** The user types a message in a chat surface.

![Slack and Telegram surfaces](docs/diagrams/system-flow/01_slack_telegram.png)

**2. ALB + WAF.** TLS termination at the load balancer, with WAF rate limiting and AWS managed rule groups at the edge (T2+).

![ALB and WAF](docs/diagrams/system-flow/02_alb_waf.png)

**3. Fargate orchestrator.** Verifies the Slack HMAC or Telegram secret token and acknowledges in under three seconds.

![Fargate orchestrator](docs/diagrams/system-flow/03_fargate_orchestrator.png)

**4. Agent picker.** Chooses which agent policy handles this turn (slash command, @mention, sticky, or default).

![Agent picker](docs/diagrams/system-flow/04_agent_picker.png)

**5. Context builder.** Loads the agent CLAUDE.md, the top memories, inbox items, and recent history into the system prompt.

![Context builder](docs/diagrams/system-flow/05_context_builder.png)

**6. Bedrock + tools.** Claude runs the Converse loop, calling tools until the answer is ready, and streams the reply.

![Bedrock and tools](docs/diagrams/system-flow/06_bedrock_tools.png)

**7. Reply dispatcher.** Sends the streamed reply back to Slack or Telegram, applying any per-surface formatting.

![Reply dispatcher](docs/diagrams/system-flow/07_reply_dispatcher.png)

---

## Quick start

```bash
# 1. Configure (interactive setup wizard: tier + add-ons + vendor keys)
npm run setup

# 2. Deploy (Docker build + ECR push + 15-stack cdk deploy + secret population)
npm run deploy

# 3. Roll the ECS service to pick up the new image (CDK doesn't trigger this on code-only changes)
aws ecs update-service --cluster claudeclaw-cluster --service claudeclaw-service --force-new-deployment
```

**Prerequisites:**

- Node 20+, Docker Desktop running
- AWS CLI v2 with an admin-level profile
- Bedrock model access approved for Claude Opus 4.7, Sonnet 4.6, Haiku 4.5, Titan Embed v2, Amazon Nova Canvas, and (for Jarvis voice) Nova Sonic
- At least one surface: a Telegram bot token from [@BotFather](https://t.me/BotFather) and/or a Slack app
- A Route 53 hosted zone if you want a custom domain + ACM cert (optional but recommended; T3 CloudFront requires it)

The setup wizard validates every prerequisite before writing `.env`. The deploy CLI explicitly prompts for confirmation before the first `cdk deploy` (irreversible AWS spend).

---

## What ships today

Live at [`claudeclaw-enterprise.com`](https://claudeclaw-enterprise.com).

### Surfaces

- **Slack adapter.** Events API + slash commands + signature verification + per-user chatId scoping (so shared channels don't collapse everyone's memory into one bucket), with optional per-agent token connections. Replies pass through a markdown to mrkdwn translator so the model's GitHub markdown renders correctly (`### → *bold*`, `[text](url) → <url|text>`, `--- → blank line`).
- **Telegram adapter.** Per-agent webhook routing, voice transcription via Amazon Transcribe (voice-in, transcript, agent loop, optional Polly voice reply), photo + PDF multimodal inline up to 20 MB.
- **Dashboard SPA** at `/dashboard`, a Vite + Preact Mission Control. Tabs: Overview, Agents (file editor + version history + per-surface connections), Chat (SSE streaming), Playground (multi-model compare), Jarvis (browser voice), Sessions, Usage, **Cost** (live AWS spend + waste detection), Audit Log, Kill Switches, **DLP & Exfil**, Panic, Rate Limits, Security Posture (network/encryption/IAM/observability + **AI IAM policy copilot**), **Compliance** (SOC 2 / HIPAA control scoring), Alerting, Integrations, **Knowledge** (vector search + ingest UI), Missions (kanban), Memories, Hive Mind, Scheduled, War Room, Members (team RBAC), and Settings. Five tabs carry an AI **TLDR** bar (a one-line Bedrock summary, lazy-loaded): Overview, Agents, Sessions, Usage, Cost.
- **Jarvis voice co-pilot.** A browser voice interface backed by Amazon Nova Sonic bidirectional streaming, with a fail-closed role manifest so a voice command can only reach surfaces the caller is allowed to use.

![Mission Control dashboard, the tabs grouped by section](docs/diagrams/architecture/02_dashboard_tour.png)

### Agent capabilities (Bedrock tools)

26 tools register at boot; the env-gated add-ons (`generate_image`, `generate_document`, `web_search`, `send_email`) only register when their key or config is present, and each is paired with a kill switch.

- `get_time`, `list_agents`, boring but useful
- `add_memory`, `list_memories`, `search_memories`, `forget_memory`, per-(agent, chat) long-term recall, top-10 by importance auto-injected into every turn's system prompt
- `s3_vectors_search`, `ingest_document`, Titan v2 embeddings, paragraph-aware chunker, S3 JSONL store, citation-bearing retrieval; PDF + DOCX + HTML + Markdown + plain text
- `dynamodb_query`, allowlisted-table reads with PK + optional SK prefix, per-table caps
- `schedule_task`, `list_scheduled_tasks`, `cancel_scheduled_task`, one-shot reminders + recurring jobs, fired by the in-process scheduler tick (default every 30 s, tunable)
- `send_dm`, `read_inbox`, inter-agent messaging; queued messages auto-inject into the recipient's next system prompt
- `log_to_hive`, `search_hive`, cross-agent, cross-chat shared scratchpad
- `create_mission`, `list_missions`, `update_mission`, tracked work units with Haiku 4.5 auto-assigning the owner agent
- `generate_image`, Amazon Nova Canvas via Bedrock, presigned S3 URL returned
- `generate_document`, downloadable PDF / DOCX / XLSX, presigned S3 URL returned
- `send_email`, Amazon SES v2, multipart HTML + plain, recipient + body caps
- `web_search`, adapter pattern; uses Tavily / Brave / Exa / Serper depending on which key is configured
- `start_identity_claim`, `complete_identity_claim`, link the same person across Slack/Telegram/web with a 6-digit code
- `forget_me`, GDPR-style purge of every memory, session, scheduled task, and inbox item for the current chat (an audit row stays with a pre-delete sha256)

### Safety + operations

- **37 kill switches** in DynamoDB (30-s read cache, fail-open), grouped by area: cost (`bedrock_global`, `cost_cap_per_day`); safety and guardrails (`tool_use`, `tool_dispatch_disabled`, `guardrail_disabled`, `exfil_guard_disabled`, `exfil_custom_patterns_disabled`, `pii_redaction_enabled`); memory and agent behavior (`memory_writes`, `memory_ingest_disabled`, `memory_consolidation_disabled`, `memory_context_v2_disabled`, `hooks_disabled`, `skills_disabled`, `sessions_frozen`); Jarvis (`jarvis_disabled`, `jarvis_voice_disabled`, `jarvis_canary_mode`); War Room (`warroom_disabled`, `warroom_router_disabled`, `warroom_intervention_disabled`); surfaces and add-ons (`telegram_posting`, `slack_posting`, `slack_signature_check_disabled`, `telegram_signature_check_disabled`, `media_upload_disabled`, `image_gen_disabled`, `tts_disabled`, `email_send_disabled`, `web_search_disabled`, `document_gen_disabled`); system (`audit_log_disabled`, `dashboard_read_disabled`, `extension_deployer_disabled`); and chaos fault-injection (`chaos_bedrock_throttle_opus/sonnet/haiku`, `chaos_secrets_throttle`)
- **Daily cost cap**, sums Bedrock `costUsd` across every registered agent for the UTC day; trips at the effective cap (runtime-config `cost/daily_cap_usd`, else the tier default)
- **Bedrock guardrail** with 20 PII entity types (NAME, EMAIL, PHONE, SSN, AWS keys, credit-card, passport, bank account, and more) and 6 content filters (hate, insults, sexual, violence, misconduct, prompt-attack)
- **PII redaction layer**, when `pii_redaction_enabled` is on, audit-log detail strings get an extra regex pass for email/SSN/CC/phone/AWS-keys/JWT/IPv4 before write
- **Synthetic canary**, an in-process tick fires `/api/test-turn` every 5 min on T1+, emits a `canary_fired` audit row, pages SNS on 2 failures in 10 min
- **Audit log**, dual write to DDB (hot path, day-partitioned) + S3 Object Lock (cold, 7-year retention, governance mode). IAM denies DeleteItem/UpdateItem on the audit table
- **Daily DynamoDB backup**, a Lambda runs ExportTableToPointInTime for the core tables to `s3://logs/ddb-exports/` on a 02:00 UTC schedule (T1+), with missing-run and error alarms
- **Mission Control dashboard** in CloudWatch, today's spend, scheduler ticks, top-5 chats by cost (Logs Insights), Bedrock throttle + 5xx + canary widgets, and an alarm-status panel covering all 9 alarms (Error, Fatal, BedrockThrottle, BedrockServerError, KillSwitchBlocked, AuthFailed, CostSpike, SchedulerStalled, CanaryError)
- **VPC Flow Logs** to the S3 logs bucket (90-day to Glacier, 730-day expire); enabled at T1+
- **X-Ray** wrapping every AWS SDK v3 client (Bedrock, DDB, S3) at T2+
- **WAFv2** on the ALB at T2+: rate limit (2000 req/5min/IP) + AWS Common Rules + Known Bad Inputs + Anonymous IP List
- **Chaos engineering**, an AWS FIS `kill-fargate-task` experiment template (operator-run, T2+) that validates ECS task-replacement resilience, plus in-app Bedrock/Secrets throttle fault-injection switches
- **GuardDuty + AWS Config** at T3, threat detection (findings to SNS) and managed-rule compliance recording (Config additionally behind `CCE_CONFIG_ENABLED=1`)
- **CloudFront** edge in front of the ALB at T3, cached `/dashboard`, passthrough `/api`, `/tg`, `/slack`; HTTP/2 + HTTP/3, TLS 1.2_2021. See [`docs/cloudfront-cutover.md`](./docs/cloudfront-cutover.md) for the apex DNS flip runbook.

### Cost visibility, guardrails & AI ops

This block was added after a month where the AWS bill tripled (≈$200 to $644), not from AI usage (~$49/mo Bedrock) but from duplicated network plumbing (VPC interface endpoints + NAT across prod/staging/leftover stacks). The goal is to never get blindsided by spend again.

- **Cost page** (`/dashboard/cost`, operator), live Cost Explorer data: month-to-date, run-rate month-end projection, last month, by-service breakdown, a 30-day daily chart, and a **waste scan** (idle/duplicate NAT, redundant interface endpoints, unattached EIPs, orphaned EBS, surplus load balancers) with a dollar impact per finding. Backed by `src/lib/aws/cost-reader.ts`, operator-read, cached, fail-soft.
- **Spending cap to AWS**, the daily cost cap (admin "Spending cap" card) hard-stops Bedrock spend in-app AND syncs the AWS monthly Budget to `cap × ~30.4` (`src/lib/aws/budget-writer.ts`). The env-default cap is high at T3 ($1000/day), so set a realistic daily cap for the in-page budget callout to be meaningful, or rely on the standalone Budget below.
- **Proactive guardrails** (standalone `CCE-CostGuardrails` stack), AWS Cost Anomaly Detection (daily email on abnormal spend) + an AWS Budget (80/100/forecast email alerts). Plus an in-app **daily cost-watch** worker (`src/workers/cost-watch.ts`, off by default via runtime-config `cost/watch_enabled`) that alerts the ops-alerts SNS topic when recoverable waste jumps or the projection exceeds budget.
- **AI TLDR toolbar**, `POST /api/tldr` summarizes a tab's current data via Bedrock (Haiku by default; `BEDROCK_TLDR_MODEL` to switch), cached + fail-soft; rendered by `<TldrBar>` on Overview, Agents, Sessions, Usage, and Cost.
- **AI IAM policy copilot** (Security Posture, IAM, admin), draft/edit IAM policies in plain English (Bedrock Sonnet), least-privilege lint, AWS Access Analyzer validation, copy-paste CLI, and a **gated** in-dashboard apply. Apply is OFF by default behind runtime-config `iam/apply_enabled`, refuses the orchestrator's own/CDK roles, and blocks account-wide / IAM-admin grants unless explicitly overridden. Every apply is audited (`iam_apply`). See **Operational nuances** for the permission/kill-switch model.
- **Drift detection**, an in-app daily `drift-watch` worker (`src/workers/drift-watch.ts`, off by default via `drift/watch_enabled`) runs CloudFormation drift detection across `CCE-*` and alerts ops on any DRIFTED stack; on-demand via `POST /api/drift/check`.

### Developer experience

- **Setup wizard**, an interactive first-run wizard that picks tier, daily cost cap, Slack/Telegram tokens, dashboard token + PIN + kill phrase, image-gen/TTS on/off, SES sender, and web-search vendor key
- **Two deploy paths**, a full local `npm run deploy` (Docker build + ECR push + 15-stack `cdk deploy` + secret population + manifest upload + ALB health poll), and a cloud `npm run deploy:cloud` that triggers a CodeBuild image-only roll (no `cdk deploy`, so it cannot drift infra)
- **Deploy rollback**, `npm run deploy:rollback` rolls the ECS service back to a previous task-def revision; ~60-second revert
- **Status script**, a 14-check health gate for CI
- **611 unit tests** (vitest) + 14 LocalStack integration tests, strict typecheck

---

## Pricing tiers

Tier is picked in the setup wizard and written to `CCE_TIER` in `.env`. CDK reads it and gates resources accordingly. Tier upgrades are non-destructive (NAT count is capped at 2 across all tiers because the VPC is pinned to 2 AZs, avoiding a CIDR re-layout).

| Tier | Label | Compute | Logs / ops | Edge & security | Daily cap | ~Fixed/mo |
|---|---|---|---|---|---|---|
| **T0** | Hobby | 1× Fargate (0.5 vCPU / 1 GB), 1 NAT | 7-day retention | none | $5 | ~$50 |
| **T1** | Standard *(default)* | 2× HA (1 vCPU / 2 GB), 2 NAT | 30-day, Flow Logs, canary, DDB backup | none | $50 | ~$140 |
| **T2** | Pro | autoscale 2-10 (2 vCPU / 4 GB) | 90-day, X-Ray | WAF on ALB, FIS chaos | $200 | ~$350 |
| **T3** | Enterprise | autoscale 3-20 (2 vCPU / 4 GB) | 365-day | WAF + CloudFront + GuardDuty + AWS Config | $1000 | ~$500-800 |

Variable cost: Bedrock tokens (Sonnet $3/$15 per 1M, Haiku $0.80/$4, Opus $15/$75, Nova Canvas $0.06/image, Titan embed $0.02/1M). The daily cost cap protects against runaway spend; the "daily cap" column is the per-tier default, overridable live via runtime-config `cost/daily_cap_usd`.

![The tier ladder, what unlocks from T0 to T3](docs/diagrams/architecture/04_tier_ladder.png)

---

## Add-ons (opt-in, vendor-keyed)

| Add-on | Required | Switch | Notes |
|---|---|---|---|
| Image generation | Bedrock Nova Canvas access (in IAM by default) | `image_gen_disabled` | Bedrock-native, no vendor key |
| Document generation | none (in default) | `document_gen_disabled` | PDF / DOCX / XLSX, presigned URL |
| Voice replies (TTS) | Polly IAM (in default) | `tts_disabled` | Voice-in to voice-out on Telegram |
| Email send | `CCE_EMAIL_FROM` env + verified SES sender | `email_send_disabled` | Multipart HTML + plain, 5-recipient cap |
| Web search | `TAVILY_API_KEY` *or* `BRAVE_SEARCH_API_KEY` *or* `EXA_API_KEY` *or* `SERPER_API_KEY` | `web_search_disabled` | Adapter picks first configured vendor |

Tools that don't have their required env var simply don't register at boot. The orchestrator logs a one-line skip and keeps going.

---

## CLI reference

| Command | What it does |
|---|---|
| `npm run setup` | Interactive setup wizard. Validates AWS creds, Bedrock access, Docker. Writes `.env` and `claudeclaw.config.yaml`. |
| `npm run status` | 14 health checks. Exits 1 on failure. Safe to run in CI. |
| `npm run deploy` | Pre-check, CDK bootstrap, Docker build, ECR push, confirmation gate, full `cdk deploy`, populate secrets, ALB health poll. `-- --yes` skips the gate (CI only). |
| `npm run deploy:cloud` | Trigger the CodeBuild image-only deploy (builds + pushes the image, swaps only the container image on the live task def; does not run `cdk deploy`). |
| `npm run deploy:rollback` | Roll the ECS service back to a previous task-def revision. `--list` shows recent deploys, `--to=<sha>` picks one. |
| `npm test` | vitest unit run (611 tests, must pass). `npm run test:watch` for watch mode. |
| `npm run test:integration` | LocalStack integration suite (`test:integration:up` / `:down` / `:all` manage the container). |
| `npm run typecheck` | `tsc --noEmit`. Strict mode. |
| `npm run build` | Compile `src/` to `dist/` via `tsconfig.build.json`. |
| `npm run synth` / `npm run cdk` | `cdk synth` (validation only) / raw `cdk` passthrough. |
| `npm run dev` | tsx watch (local orchestrator). |
| `npm run restore:ddb` | DDB restore CLI (PITR or export restore, typed confirm). |
| `npm run mission` / `npm run schedule:cli` / `npm run audit-query` | Terminal CLIs for missions, scheduled tasks, and saved Athena audit queries. |
| `npm run battle` / `npm run loadtest` | Behavior battle harness (`--chaos`) and the k6 load test (`tests/load/test-turn.js`). |

---

## Dashboard JSON API

All under `/api/*`. Auth is capability-based: a magic-link login + session, a bearer `DASHBOARD_TOKEN`, or a minted dashboard token, each resolving to a permission profile (viewer / analyst / operator / admin / owner). The backend is the real authority; the SPA only hides surfaces. The list below is grouped by area; `(op)` = operator, `(admin)` = admin.

| Route(s) | Methods | Purpose |
|---|---|---|
| `/api/auth/login`, `/verify`, `/logout`, `/invite/:token`(+`/accept`) | GET, POST | Magic-link login, token verify, logout, invite accept (login + invite are public) |
| `/api/whoami` | GET | Current principal + role + capabilities |
| `/api/agents` | GET | List agents + system-prompt previews |
| `/api/agents/create`, `/validate-id`, `/templates` | GET, POST | Agent creation, id availability, starter templates |
| `/api/agents/:id` | PATCH, DELETE | Edit / delete an agent |
| `/api/agents/:id/activate`, `/deactivate` | POST | Toggle an agent active |
| `/api/agents/:id/file`, `/history`, `/history/:revId` | GET, PUT | Read/save agent CLAUDE.md (new revision) + revision history |
| `/api/agents/:id/{telegram,slack}/{validate-token,connect,disconnect}` | GET, POST | Per-agent surface connections; `/slack/manifest` returns the app manifest |
| `/api/agents/health`, `/:id/health` | GET | Per-agent health rollup |
| `/api/models`, `/api/playground/models`, `/api/playground/run` | GET, POST | Live model catalog + multi-model Playground compare |
| `/api/test-turn`, `/test-turn/stream` | POST | Drive a full server-side agent turn (plain + SSE) |
| `/api/sessions`(+`/transcript`,`/export`) | GET | Recent sessions, one transcript, CSV export |
| `/api/usage`(+`/daily`,`/export`), `/api/cost-today` | GET | Token usage rows + totals + per-day + CSV; today's Bedrock cost sum |
| `/api/cost/summary`, `/cost/risks` (op), `/cost/evaluate` (admin), `/api/cost-cap` | GET, POST | Live Cost Explorer spend + projection, waste scan, on-demand evaluator, read/set the daily cap + sync the AWS Budget |
| `/api/tldr` | POST | One-line Bedrock summary of a tab's data |
| `/api/iam/status`, `/iam/draft`, `/iam/apply` (admin) | GET, POST | Plain-English to IAM policy + lint + Access Analyzer; gated apply |
| `/api/drift/status`, `/drift/check` (admin) | GET, POST | Drift-watch arm state + on-demand CFN drift detection |
| `/api/posture/{network,security,iam,observability}` (op) | GET | Read-only AWS posture cards |
| `/api/compliance/summary`, `/brief`, `/analyze` | GET, POST | SOC 2 / HIPAA control scoring + AI analyst (read-only) |
| `/api/audit`(+`/export`) | GET | Audit rows from the last N days + CSV |
| `/api/kill-switches` | GET, POST | Read + flip kill switches |
| `/api/dlp/{test,patterns,patterns/:id,validate}` | GET, POST, DELETE | Test text + manage DLP/exfil patterns |
| `/api/panic`(+`/restore`,`/force-release`) | GET, POST | Read/trigger/lift the global panic stop |
| `/api/rate-limits/:key/{policy,usage,reset}` | GET, POST | Per-key rate-limit policy, usage, reset |
| `/api/alerts/subscribe`, `/subscriptions`(+`/:email`) | GET, POST, DELETE | Manage ops-alert recipients |
| `/api/integrations`(+`/secrets-posture`) | GET | Integration inventory + secrets-config posture |
| `/api/memories`, `/api/hive` | GET | Memories for a `?chatId`; recent Hive Mind notes |
| `/api/missions`(+`/:owner/:id/status`,`/reassign`) | GET, POST | Kanban data + status transitions + reassign |
| `/api/scheduled`(+`/:agentId/:taskId`), `/api/inbox` | GET, DELETE | List + cancel scheduled tasks; inter-agent inbox |
| `/api/vectors`(+`/search`,`/answer`,`/upload-url`,`/:scope/:docId`), `/api/ingest`(+`/stream`) | GET, POST, DELETE | List/search/answer over the vector index, presigned upload (WAF 8 KB bypass), add (streamed) + remove docs |
| `/api/warroom`(+`/:id`,`/history`,`/turn`,`/stream`,`/participants`,`/end`) | GET, POST | Multi-agent War Room sessions (SSE stream) |
| `/api/jarvis/{manifest,text-turn,ws-ticket,canary/:tokenHash}` | GET, POST, DELETE | Voice co-pilot manifest, text turn, voice-WS ticket, canary token |
| `/api/members`(+`/invite`,`/:id`,`/:id/disable`), `/api/profiles` | GET, POST, PATCH | Team RBAC: members + permission profiles |
| `/api/tokens`(+`/:hashPrefix`), `/api/notifications`, `/api/whoami` | GET, POST, DELETE | Mint/revoke dashboard tokens, actionable notifications, principal info |
| `/api/tier`, `/api/addons`, `/api/config`(+`/:category`,`/:category/:key`) | GET, POST | Active tier + caps + flags, add-on status, runtime-config KV (op read, admin write) |
| `/api/export` | GET, DELETE | Per-chat GDPR export + purge. DELETE requires an `X-Dashboard-User` header. |

---

## Layout

```
.
├── infra/                              AWS CDK app (15 stacks)
│   ├── bin/app.ts                      entry, dependency-ordered composition
│   └── lib/
│       ├── constants.ts                resource names, model IDs, TIERS[]
│       ├── interfaces.ts               cross-stack prop interfaces
│       ├── network-stack.ts            VPC (2 AZs), NAT, gateway endpoints; interface endpoints opt-in (CCE_PRIVATE_ENDPOINTS), Flow Logs (T1+)
│       ├── storage-stack.ts            6 S3 buckets + 3 KMS CMKs + lifecycle/Object Lock
│       ├── guardrails-stack.ts         Bedrock Guardrail (20 PII types + 6 content filters)
│       ├── secrets-stack.ts            5 Secrets Manager entries
│       ├── dynamo-stack.ts             31 DDB tables + GSIs + TTL + PITR
│       ├── messaging-stack.ts          SNS + EventBridge + ingest SQS/DLQ + scheduler fire queue
│       ├── iam-stack.ts                task role (least-privilege) + GitHub OIDC provider
│       ├── compute-stack.ts            ECR + Fargate + ALB + HTTPS listener + Route53 + autoscale (X-Ray sidecar T2+)
│       ├── observability-stack.ts      log group + 9 alarms + dashboard + CloudTrail
│       ├── security-stack.ts           WAFv2 (T2+) + CloudFront/ACM/GuardDuty/Config (T3)
│       ├── backup-stack.ts             daily DDB PITR export to S3 (T1+)
│       ├── chaos-stack.ts              AWS FIS kill-task experiment template (T2+)
│       ├── extensions-stack.ts         v5.6 extensions Object-Lock bucket + hook/consolidation DLQs
│       ├── cost-guardrails-stack.ts    Cost Anomaly Detection + monthly Budget (standalone)
│       └── codebuild-stack.ts          image-only deploy project (opt-in CCE_CODEBUILD_ENABLED)
├── src/
│   ├── index.ts                        boot path + scheduler + canary
│   ├── server.ts                       Hono app, routes /tg /slack /api /dashboard, tool wiring
│   ├── config/env.ts                   zod env validation
│   ├── agent/
│   │   ├── agent-loop.ts               Bedrock Converse + tool dispatch + memory injection
│   │   ├── picker.ts                   slash / mention / sticky / default routing
│   │   ├── commands.ts                 /start /help /newchat /model /context /status /warroom /agent...
│   │   ├── memory-ingest.ts            Haiku 4.5 distillation on eviction + hive auto-promotion
│   │   ├── scheduler.ts                in-process scheduled-task tick (CCE_SCHEDULER_TICK_SEC)
│   │   └── canary.ts                   in-process synthetic canary (T1+)
│   ├── adapters/
│   │   ├── telegram/                   handler, parse, send, media (Transcribe + Polly)
│   │   ├── slack/                      handler, verify (HMAC), send, mrkdwn translator
│   │   └── dashboard/                  /api routers (agents, cost, iam-copilot, drift, posture,
│   │                                   compliance, dlp, panic, rate-limits, alerts, warroom,
│   │                                   jarvis, members, auth, playground), SPA shell
│   ├── workers/
│   │   ├── cost-watch.ts               daily cost evaluator (gated, alerts ops-alerts SNS)
│   │   ├── drift-watch.ts              daily CFN drift detection (gated, alerts ops)
│   │   └── consolidation-worker.ts     one-shot Fargate memory-consolidation entry point
│   ├── lib/
│   │   ├── bedrock/                    Converse client + pricing + playground catalog
│   │   ├── aws/                        cost-reader, budget-writer, iam-copilot, posture readers
│   │   ├── audit/audit-writer.ts       dual write DDB + S3 lock
│   │   ├── usage/token-tracker.ts      per-call usage + daily cost sum
│   │   ├── state/                      repos: sessions, memories, kill-switches, runtime-config,
│   │   │                               scheduled, inter-agent, hive, mission, agent-file-history, users
│   │   ├── tools/                      builtin, memory, schedule, agent, vector, dynamodb, mission,
│   │   │                               nova-canvas, document-generation, email, web-search, privacy, identity
│   │   ├── search/adapters/            tavily, brave, exa, serper
│   │   ├── vectors/                    embedder, chunker, ingest, store, extractors
│   │   ├── jarvis/                     route-manifest, ws-schema, voice/text orchestration
│   │   ├── transcribe/ + polly/        Amazon Transcribe + Polly wrappers
│   │   ├── pii/redact.ts               regex redactor (audit-log secondary pass)
│   │   ├── addons/registry.ts          conditional tool registration
│   │   └── observability/xray.ts       SDK wrapper, gated on CCE_XRAY_ENABLED
│   └── observability/logger.ts         pino structured logger
├── web/                                Vite + Preact dashboard SPA (builds to dist/web/)
│   ├── index.html, vite.config.ts      entry + base /dashboard/, outDir ../dist/web, dev proxy
│   └── src/
│       ├── App.tsx                     route table + per-tab capability gates
│       ├── pages/                      one file per tab (Overview ... Members, Login)
│       ├── routes/Jarvis.tsx           voice co-pilot route
│       ├── components/                 Sidebar, Header, TldrBar, JarvisWidget, IamCopilot...
│       └── lib/                        api (15s SWR cache), auth (capabilities), jarvis/, theme
├── scripts/
│   ├── setup.ts / status.ts            setup wizard + 14-check health gate
│   ├── deploy.ts / rollback.ts         full CDK deploy + ECS rollback
│   ├── restore-ddb.ts                  DDB PITR/export restore
│   ├── mission.ts / schedule.ts / audit-query.ts   terminal CLIs
│   ├── battle.ts / knowledge-battle.ts jarvis-nova-*.ts   battle + probe harnesses
│   └── lib/                            ANSI, prompt, AWS checks, crypto, YAML, shell, api-client
├── tests/
│   ├── load/test-turn.js               k6 load test
│   └── e2e/                            battle, cost, iam, knowledge, perf, jarvis (Playwright)
├── docs/
│   ├── adr/                            architecture decision records
│   ├── runbooks/                       ops runbooks (deploy, rollback, kill switches, rotation...)
│   ├── channels/, slack/               channel onboarding + Slack app manifest
│   ├── mcp/                            connect MCP tool servers (AgentCore Gateway + vendor remote MCP)
│   ├── diagrams/                       generated system diagrams + .excalidraw sources
│   └── cloudfront-cutover.md, staging.md, tunnel-setup.md
├── buildspec.yml                       CodeBuild image-only / unified deploy
├── Dockerfile                          multi-stage, ARM64, non-root, healthcheck
└── README.md                           this file
```

---

## Security model

![Security and data model, everything stays inside your AWS account](docs/diagrams/architecture/03_security_data.png)

- **Encryption at rest:** every S3 bucket and DDB table uses customer-managed KMS keys. Bucket Keys cut KMS request cost by ~99%.
- **Encryption in transit:** TLS 1.2+ on every AWS API call. HTTPS on ALB via ACM. TLSv1.2_2021 on CloudFront viewer cert at T3.
- **Audit immutability:** every audit event double-writes to DynamoDB (with append-only IAM deny) AND to an S3 Object Lock bucket (7-year governance retention).
- **Secret handling:** placeholders in CDK; real values populated post-deploy from `.env` via `aws secretsmanager put-secret-value`. Secrets never appear in CDK templates.
- **Signature verification:** Slack HMAC verification (5-min replay window) on every Events API call. Telegram webhook secret token on every update.
- **Guardrails:** a Bedrock Guardrail attached to every Converse call with 20 PII filters, 6 content filters, and prompt-injection detection.
- **Kill switches:** 37 boolean flags in DynamoDB for runtime feature gating, 30-s cache, fail-open.
- **Daily cost cap:** soft enforcement via `cost_cap_per_day` switch + the effective cap. Re-checked inside expensive tools (Nova Canvas).
- **WAFv2 at T2+:** rate limit + 3 AWS managed rule groups (Common, Known Bad Inputs, Anonymous IP).
- **Threat detection + compliance at T3:** GuardDuty (findings to SNS) and AWS Config managed rules (recorder behind `CCE_CONFIG_ENABLED=1`).
- **Capability-based dashboard auth:** magic-link sessions, bearer `DASHBOARD_TOKEN`, or minted tokens, each resolving to a permission profile; destructive `/api/export` DELETE requires an `X-Dashboard-User` header, recorded on the audit row.
- **Append-only audit IAM deny:** the task role cannot DeleteItem, UpdateItem, or DeleteTable on the audit_log DDB table.
- **VPC endpoints:** the gateway endpoints (S3, DynamoDB) are always on and free. The ~15 interface endpoints are opt-in via `CCE_PRIVATE_ENDPOINTS=1` and default OFF; with NAT present the tasks already reach every AWS API, and the interface endpoints were the single largest line on the bill (~$175/mo for the prod set). Turn them on for PrivateLink isolation when private AWS-API traffic matters more than the cost.
- **VPC Flow Logs** to S3 (T1+), 90-day to Glacier.
- **IAM copilot apply:** in-dashboard IAM writes are admin-only AND gated by runtime-config `iam/apply_enabled` (default off), require an explicit confirm, refuse the orchestrator's own + CDK roles, and block account-wide / IAM-admin grants unless overridden. The AWS permission lives in the managed policy `CCE-IamCopilot` (with a Deny protecting infra roles); detach it to revoke the capability entirely.

---

## Operational nuances (current deployment)

The live deployment at `claudeclaw-enterprise.com` carries some state that is **not** reproduced by a clean `cdk deploy` from `main`. This is deliberate: the prod `CCE-Iam` / `CCE-Dynamo` / `CCE-Storage` stacks once carried CDK drift, so feature work that needed new IAM/env was applied surgically to avoid redeploying drifted stacks.

**Two deploy paths, know which you're using:**

![The two deploy paths, full CDK versus image-only](docs/diagrams/architecture/05_deploy_paths.png)

- `npm run deploy:cloud` triggers CodeBuild against GitHub `main` HEAD, pushes the image, and does an **image-only** ECS update (reads the current task def, swaps only the image). It does **not** run `cdk deploy`, so it preserves the live task env (and the daily cost cap). This is the safe path for app/UI code.
- `npm run deploy` runs the full local pipeline incl. `cdk deploy --all`. This **would** re-baseline any drifted stacks. Don't use it on this deployment without first reconciling the drift.
- Targeted, safe CDK deploys use `--exclusively` to keep the blast radius to the named stack (e.g. `cdk deploy CCE-Network --exclusively`).

**Out-of-band AWS state (live, but applied via CLI, not in deployed CDK):**

- Task-role grants: managed policy **`CCE-IamCopilot`** (IAM read/validate + gated write, with a Deny on `CCE-Iam-TaskRole*` / `cdk-hnb659fds-*`), and inline policies **`CostExplorerReadOnlyManual`** + **`CostCapBudgetWriteManual`**. The committed `iam-stack.ts` has the equivalent statements for a clean-account deploy; some remain CLI-only. (The role's inline-policy budget is near full; prefer **managed** policies for further grants.)
- The `CCE_ALERT_TOPIC_ARN` env var was added to the task def out-of-band; it is what lets the Alerting page subscribe and the cost-watch worker publish.

**Runtime flags (DynamoDB `claudeclaw-runtime-config`, live-toggleable, no redeploy):**

- `iam/apply_enabled`, arms in-dashboard IAM apply. Default off. Toggle from Security Posture, IAM.
- `cost/watch_enabled`, arms the daily cost-watch alerter. Default off.
- `cost/daily_cap_usd`, daily cost cap override (else the tier default).
- `drift/watch_enabled`, arms the daily drift-watch alerter. Default off.
- `memory/ingest_every_n_turns` and `memory/hive_promote_min_confidence`, tune memory ingest cadence and hive auto-promotion.

**Other current state to know:** the ops-alerts email subscription is **PendingConfirmation** until the recipient clicks the AWS confirmation email (the Budget + Anomaly Detection alerts email directly and are unaffected). Staging (`CCE-STAGING-*`) was torn down to cut cost; redeploy with `CDK_STACK_NAME=CCE-STAGING` when needed.

**Testing:** `tests/e2e/iam/` and `tests/e2e/cost/` are Playwright battle-tests that drive the live dashboard (auth via `CCE_TOKEN`). They cover the IAM copilot (draft + apply + guardrails) and the Cost dashboard (live-data cross-check + evaluator). Both need `npm i --no-save playwright` + `npx playwright install chromium`. See each dir's README.

### Reconciling prod CDK drift

**Fully reconciled as of 2026-06-02.** All CDK stacks then matched `main`, deployed `--exclusively` with the production `.env` after `cdk diff` confirmed each change. The only residual `cdk diff` is CCE-Compute's `DEPLOY_SHA`, now the git short SHA, so `cdk diff` is a true clean/dirty signal.

A clean/full deploy must carry the production `.env` (domain/cert/CloudFront/model config), `CCE_TIER=3`, `CCE_IAM_COPILOT_WRITE=1` (IAM-copilot apply grant, forwarded by `deploy.ts`), and the CostGuardrails inputs (`CCE_COST_ALERT_EMAIL`, `CCE_MONTHLY_BUDGET_USD`, `CCE_ANOMALY_MONITOR_ARN`). Never `source .env` into a raw `cdk deploy`, it would forward `CCE_DAILY_COST_CAP_USD` and cut the cap; `deploy.ts` parses `.env` and forwards only a safe allowlist.

**Landmine, never `cdk deploy CCE-Compute` / `CCE-Security` from a bare shell.** A `cdk diff` shows `CCE-Compute` would **destroy the HTTPS listener, the ACM certificate, and both Route 53 records** (replacing HTTPS with plain HTTP) because the domain / cert / CloudFront config lives in the production `.env`, not in the code defaults, and it would reset model IDs and Jarvis env. `CCE-Security` (WAF/CloudFront) is tied to the same edge config. Deploying these without the real `.env` would take the site down.

### Drift prevention (so out-of-band state can't recur)

Four layers, so drift is both unlikely and loud:

1. **No more `cdk deploy` cap landmine.** `compute-stack` sources `CCE_DAILY_COST_CAP_USD` only from the tier default (never `process.env`), so a stray cap in a deploy shell can't cut it; operators change it live via runtime-config. `DEPLOY_SHA` is the git short SHA, so `cdk diff` is a true clean/dirty signal.
2. **drift-watch (deployed-resource changes).** A daily worker runs CloudFormation drift detection across `CCE-*` and alerts ops-alerts on any DRIFTED stack. OFF by default; arm with runtime-config `drift/watch_enabled=true`. Admin: `GET /api/drift/status`, `POST /api/drift/check`.
3. **CI `cdk diff` gate (undeployed code).** `.github/workflows/cdk-drift.yml` runs `cdk diff "CCE-*" --fail` on a schedule + on infra PRs, so `main` can't get ahead of deployed unnoticed. It assumes the GitHub OIDC role `CDK_DIFF_ROLE_ARN` and reads repo Variables for `DOMAIN_NAME` + the `BEDROCK_*` model IDs + the CostGuardrails inputs.
4. **Unified deploy (opt-in).** Set `CCE_DEPLOY_INFRA=1` (CodeBuild env) and the release pipeline runs `cdk deploy --all` alongside the image. **Default OFF**, and the buildspec hard-aborts if `DOMAIN_NAME` is empty (a `cdk deploy` without it would destroy the HTTPS edge).

Policy: no manual console/CLI edits to CDK-managed resources; if an emergency patch is unavoidable, codify + deploy it the same day. drift-watch makes violations loud.

---

## Design discipline

Two questions are asked of every proposed feature:

1. Does it answer one of the user's two question shapes (structured row lookups or semantic search), or does it remove an operational risk?
2. Is it a "must" rather than a "nice"?

If yes to both, it ships. Otherwise it gets deferred to a higher tier opt-in or dropped.

---

## What's NOT here yet (intentional defers)

- **EventBridge Scheduler cutover.** The fire queue + exec role are provisioned, but the in-process scheduler is still the active path; full migration lands if both Fargate replicas restart in the same tick window becomes a real problem.
- **Slack `/slack/interactive` Block Kit modals.** Endpoint stubs are wired; modal/button dispatch is a follow-up.
- **AWS Security Hub.** GuardDuty + AWS Config are live at T3; Security Hub aggregation is worth a dedicated session once SOC 2 evidence is on the roadmap.
- **DDB to S3 daily export to a data lake.** The daily PITR export (backup-stack) covers recovery; a queryable lake export is gated on the data-lake decision.
- **Secrets rotation Lambdas.** Manual rotation works at single-tenant scale.
- **Cognito multi-tenant.** ClaudeClaw is single-tenant on purpose; the in-app Members/RBAC model covers team access within one tenant.
- **Phase 9 Tier-2 tools** (Athena query, Bedrock KB retrieve, OpenSearch Serverless). Code is ready; provisioning is gated on a real data lake.
- **CloudFront-scope WAF in us-east-1.** Regional WAF on the ALB still covers all traffic through CloudFront.
- **ALB hard-gating on the CloudFront origin header.** Today the capability auth on `/api/*` is the real security boundary; ALB-side rejection of non-CloudFront traffic is documented as a follow-up in `docs/cloudfront-cutover.md`.

---

## Acknowledgements

- Built on AWS [Bedrock](https://aws.amazon.com/bedrock/) (Claude Opus 4.7, Sonnet 4.6, Haiku 4.5; Titan Embed v2; Amazon Nova Canvas + Nova Sonic)
- Inherits design opinions from [ClaudeClaw OS](https://github.com/earlyaidopters/claudeclaw-os)
- Multi-agent gap-analysis review (plan-vs-code auditor, security reviewer, exploration sweeper, leftover auditor) ran across every major phase before merge

---

## License

MIT

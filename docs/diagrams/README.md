# Diagrams

## system-walkthrough.excalidraw

A story-style end-to-end of how the system works when someone says hi. Each microservice is personified with a friendly name + a one-line role.

### How to open

Drag the file onto [excalidraw.com](https://excalidraw.com/), or open it in the Excalidraw VS Code extension / desktop app.

### How to regenerate

```bash
node docs/diagrams/build-walkthrough.mjs
```

The script is the source of truth — edit it (add a character, change colours, rewire an arrow) and re-run.

### Cast

| Character | Role | Real service |
|---|---|---|
| **Sally 📱** | Slack DMs / channel mentions | `src/adapters/slack/` |
| **Tom 💬** | Telegram (voice in/out) | `src/adapters/telegram/` |
| **Mira 🖥️** | Mission Control SPA | `/dashboard` |
| **Eddie 🌐** | Global edge | CloudFront (T3) |
| **Wally 🛡️** | OWASP + rate-limit | WAFv2 regional |
| **Bob 🚪** | "origin only" gate | ALB listener rule (B1) |
| **Carla 🎩** | The conductor | Fargate orchestrator |
| **Dex 🕵️** | Note-taker | X-Ray daemon sidecar (D1) |
| **Saanvi 🧙** | The wise advisor | Bedrock Claude (Sonnet/Opus/Haiku via inference profile) |
| **Phil 🧹** | PII + prompt-injection cleaner | Bedrock Guardrail |
| **Memo 📓** | Sessions | `claudeclaw-sessions` DDB |
| **Rosa 🌱** | Memories | `claudeclaw-memories` DDB |
| **Cal 📅** | Scheduled tasks | `claudeclaw-scheduled-tasks` DDB |
| **Tess 📝** | Audit log (append-only) | `claudeclaw-audit-log` DDB |
| **Ben 🛑** | 19 kill switches | `claudeclaw-kill-switches` DDB |
| **Ada 🎨** | Image generation | Nova Canvas |
| **Stella 📄** | PDF / DOCX / XLSX | `generate_document` tool (C1) |
| **Scarlet 🔍** | Live web search | Tavily / Brave / Exa adapter |
| **Pete 📬** | Email send | SES v2 |
| **Polly 🔊** | Text → voice | Amazon Polly |
| **Tina 🎙️** | Voice → text | Amazon Transcribe |
| **Vex 🧭** | Semantic search | S3 Vectors |
| **Vinnie 📦** | Generated files | `claudeclaw-raw` S3 |
| **Annie 🗄️** | Logs + DDB exports | `claudeclaw-logs` S3 (Glacier 90d) |
| **Sealed Sam 🔒** | Audit immutability | `claudeclaw-audit-lock` S3 (Object Lock) |
| **Cathy 📁** | Config | `claudeclaw-config` S3 |
| **Curated Curt 📚** | Cleaned-up docs | `claudeclaw-curated` S3 |
| **Stage Stu ⏳** | Ingest staging | `claudeclaw-vectors-staging` S3 |
| **Beth ⏰** | Daily DDB backup at 02:00 UTC | A4 BackupLambda |
| **Winnie 👀** | Alarms + dashboards | CloudWatch |
| **Sentry Sam 👮** | Threat detection | GuardDuty (B2) |
| **Luca 🔑** | KMS keys | 3 customer-managed CMKs |
| **Victor 🗝️** | Secret storage | Secrets Manager |
| **Dave 🚀** | CI deploys | GitHub Actions + OIDC (A2) |
| **Calendar Cal 📆** | In-process scheduler tick | `src/agent/scheduler.ts` |
| **Canary Coco 🐦** | Synthetic test turn every 15 min | `src/agent/canary.ts` |
| **Config Conrad 📋** | Compliance recording | AWS Config (B2, gated) |
| **Ratel Ronnie ⚡** | Rate limiter inside the WAF | WAFv2 rate-based rule |
| **Hot-reload Hattie ♻️** | Agent config fan-out | SNS → SQS per-task → in-memory reload |
| **Cost-cap Casey 💰** | Daily budget watcher | `getDailyCostUsd` + kill switch |

### Reading the arrows

- **Solid blue** = the live conversation (request path)
- **Solid green** = the reply path back to the user
- **Dashed gray** = always-on background helpers that don't sit on the request path

### Layout

Eight zones, top → bottom:

1. Where people say hi (the three surfaces)
2. The gatekeepers (front door — Eddie / Wally / Bob)
3. The conductor (Carla + Dex)
4. The library (DDB)
5. The wise advisor (Bedrock + Guardrail)
6. The helper crew (tools)
7. The warehouse (S3)
8. Behind the scenes (always-running helpers)

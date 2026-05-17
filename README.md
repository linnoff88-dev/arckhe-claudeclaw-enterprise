# ClaudeClaw Enterprise

Bedrock-native AI orchestrator. Single Fargate task on AWS. Slack and Telegram surfaces. Multi-agent, single-tenant.

This is a Bedrock-flavored fork of [ClaudeClaw OS](../claudeclaw-os) with the design discipline of the Three Hills architecture brief.

## Status

Under active construction. See [`BUILD_LOG.md`](./BUILD_LOG.md) for session-by-session progress.

The full master build plan is in [`BUILD_PLAN.html`](./BUILD_PLAN.html). Open it in a browser.

## Quick start (once shipped)

```bash
npm install
npm run setup    # 12-question wizard, writes .env
npm run deploy   # builds image, pushes to ECR, deploys CDK stack
npm run status   # verify health
```

## Layout

```
.
├── infra/           CDK app (8 stacks)
│   ├── bin/         entry point
│   └── lib/         stack definitions
├── src/             orchestrator (Fargate container)
│   ├── adapters/    Slack and Telegram
│   ├── agent/       Bedrock Converse loop
│   ├── config/      env and config cache
│   ├── context/     prompt building
│   ├── dispatcher/  reply routing
│   ├── observability/ logger and metrics
│   ├── picker/      agent routing
│   ├── queue/       per-chat FIFO via SQS
│   └── server.ts    Hono HTTP server
├── web/             Preact dashboard SPA
├── scripts/         setup, deploy, status, CLI
└── BUILD_PLAN.html  master architecture and phase plan
```

## Build philosophy

- **Agents are policies, not processes.** One orchestrator handles every agent.
- **Knowledge is tools, not RAG-in-the-prompt.** The model decides what to query.
- **State in DynamoDB, config in S3.** Every layer is auditable, every layer is killable.
- **No feature ships without a kill switch.**

## Engines

Node 20+. AWS account with Bedrock model access for Claude Opus 4.7, Sonnet 4.6, Haiku 4.5, and Titan Text Embeddings V2.

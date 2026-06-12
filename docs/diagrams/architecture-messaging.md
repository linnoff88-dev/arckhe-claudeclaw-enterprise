# Architecture, messaging view

> Asynchronous work flows through two SQS pipelines: scheduled tasks fire from EventBridge Scheduler into the scheduled-fire queue, and config changes fan out from an SNS topic to per-task queues so every running orchestrator task hot-reloads. Each due scheduled task is a one-shot EventBridge schedule created at runtime inside the `claudeclaw` scheduler group. Memory consolidation is a separate nightly path: an EventBridge rule triggers a spawner Lambda that launches one Fargate worker task per agent-and-chat pair with pending memories.

```mermaid
flowchart TD
  subgraph sched["Scheduled tasks"]
    GROUP["EventBridge Scheduler group claudeclaw"]
    SCHEDS["Runtime one-shot schedules, one per due task (created by eb-scheduler.ts)"]
    EXECROLE["Scheduler exec role: sqs SendMessage only"]
    FIREQ["SQS claudeclaw-scheduled-fire"]
    FIREDLQ["scheduled-fire DLQ"]
    DRAIN["Orchestrator in-process drain (queue-drain.ts)"]
    SCHEDS --> GROUP
    GROUP -->|"assumes"| EXECROLE
    EXECROLE --> FIREQ
    FIREQ --> DRAIN
    FIREQ -.->|"5 failures"| FIREDLQ
  end

  subgraph cfg["Config hot-reload fan-out"]
    CONFIGB["S3 config bucket object change"]
    RULE["EventBridge rule ConfigChangeRule"]
    TOPIC["SNS claudeclaw-config-invalidation"]
    PERTASK["Per-task SQS queues, runtime-created (config-invalidation-task-*)"]
    RELOAD["In-memory config reload in each task"]
    CONFIGB --> RULE
    RULE --> TOPIC
    TOPIC --> PERTASK
    PERTASK --> RELOAD
  end

  subgraph ingest["Knowledge ingest"]
    INGESTQ["SQS claudeclaw-ingest"]
    INGESTDLQ["ingest DLQ"]
    INGESTQ -.->|"5 failures"| INGESTDLQ
  end

  subgraph consolidation["Nightly memory consolidation"]
    NIGHTLY["EventBridge rule, daily 02:30 UTC"]
    SPAWNER["Spawner Lambda claudeclaw-consolidation-spawner"]
    CWORKER["Fargate consolidation worker task, one per agent+chat"]
    CDLQ["hook DLQ + consolidation DLQ (CCE-Extensions)"]
    NIGHTLY --> SPAWNER
    SPAWNER -->|"ecs RunTask"| CWORKER
    CWORKER -.-> CDLQ
  end

  ALERTS["SNS claudeclaw-ops-alerts (CloudWatch alarms to email)"]
```

## Legend

- Dotted arrows are failure paths into dead-letter queues; solid arrows are the happy path.
- The scheduler GROUP is a deploy-verified prerequisite (`verifySchedulerGroup` in `scripts/deploy.ts` runs right after the foundation stacks); the SCHEDULES inside it are app data, created and deleted at runtime by `src/lib/scheduler/eb-scheduler.ts` and owned by maintenance mode and teardown, not CDK.
- Per-task config-invalidation queues are created at runtime by `src/lib/config/invalidation-listener.ts` with the `claudeclaw-config-invalidation-task-` prefix, one per running Fargate task.
- A daily DDB-export Lambda (CCE-Backup, 02:00 UTC cron, T1+) and a Jarvis lease-reaper Lambda (CCE-Dynamo) also run on EventBridge rules; they are deliberately omitted here to keep this view on the message-flow concern.
- Sources: `infra/lib/messaging-stack.ts`, `infra/lib/compute-stack.ts` (spawner + nightly rule), `infra/lib/extensions-stack.ts` (DLQs), `src/lib/scheduler/eb-scheduler.ts`, `src/lib/config/invalidation-listener.ts`.

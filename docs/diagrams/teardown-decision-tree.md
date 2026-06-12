# Teardown decision tree

> Teardown inventories everything from CloudFormation, tags, the manifest, and the out-of-band resource catalog, then classifies resources as app-owned (deletable) versus shared account prerequisites (report-only by default), and demands a typed confirmation before destroying anything. Destruction is ordered so encrypted data can still be exported and decrypted on the way out: export offer first, then dependents, then buckets, then secrets on their 7-day window, with KMS key deletion blocked until every encrypted dependent is gone. Some things survive on purpose, most notably the WORM audit-lock bucket, and a break-glass mode still works when the state bucket itself is lost.

```mermaid
flowchart TD
  START["npm run teardown"] --> STATE{"State bucket reachable?"}
  STATE -->|"no"| BREAKGLASS["BREAK-GLASS degraded mode: inventory from CloudFormation + tags + name prefix + catalog only, extra account confirmation, banner: manifest precision unavailable"]
  STATE -->|"yes"| INV["Full inventory: CFN stack resources + tags + manifest + out-of-band catalog (state bucket, lock table, ECR repo, cost guardrails, AgentCore gateways, runtime EB schedules, managed policies, Telegram webhook)"]
  BREAKGLASS --> CLASSIFY
  INV --> CLASSIFY["Classify each resource"]

  CLASSIFY --> APPOWNED["APP-OWNED: deletable"]
  CLASSIFY --> SHARED["SHARED PREREQS: OIDC provider, CodeBuild source credential, CDK bootstrap stack"]
  SHARED --> SHAREDGATE{"--delete-shared-prereqs passed?"}
  SHAREDGATE -->|"no (default)"| REPORT["Report-only: unrelated CI may ride on these"]
  SHAREDGATE -->|"yes"| BLAST["Scan dependent IAM roles/projects, print blast radius first"]

  APPOWNED --> CONFIRM{"Typed confirmation: destroy account-id"}
  CONFIRM -->|"mismatch"| XABORT["ABORT, nothing touched"]
  CONFIRM -->|"match"| EXPORT["Offer DDB export to S3 before anything is deleted"]
  EXPORT --> SCHEDDEL["Inventory + delete runtime EB schedules, then destroy their group"]
  SCHEDDEL --> DESTROY["cdk destroy --all (stack list from LIVE CFN + manifest, direct DeleteStack fallback for stacks absent from current synth)"]
  DESTROY --> RETAINED["Enumerate RETAINed leftovers with costed summary (S3, DDB, secrets, log groups, ECR images, KMS)"]
  RETAINED --> ORDERED["Ordered destruction: delete encrypted dependents, then empty + delete buckets, then schedule-delete secrets (7-day window)"]
  ORDERED --> KMSGATE{"All encrypted dependents gone AND operator opts into cryptographic erasure?"}
  KMSGATE -->|"no"| KMSKEEP["KMS keys kept, exact dependents printed"]
  KMSGATE -->|"yes"| KMSDEL["Disable keys + schedule deletion (7-30 day window)"]
  KMSKEEP --> WORM
  KMSDEL --> WORM["WORM residuals: audit-lock bucket is an INTENTIONAL residual (governance retention to 2555d), bypass-governance instructions + ongoing cost printed"]
  WORM --> SWEEP["Final sweep: print residuals + manual checklist (Slack app, Bedrock model access, Telegram bot)"]
```

## Legend

- Diamonds are operator decisions; the typed confirmation requires literally typing `destroy <account-id>` so a wrong-account teardown cannot happen on muscle memory.
- The three bootstrap primitives (state bucket, deploy-lock table, private ECR repo) are owned by teardown, not `cdk destroy`, because they were created outside CDK.
- KMS keys are treated as DEPENDENCIES, not leftovers: deleting a key before its encrypted data is exported is cryptographic erasure, so the gate defaults closed.
- Break-glass exists so a lost state store never strands paid resources; deploy and rollback hard-require state, only teardown degrades.
- Status: `scripts/teardown.ts` is landing in parallel (IaC readiness items 23-26); this diagram depicts the contract it implements.
- Sources: IAC-READINESS-PLAN.md items 23-26, `scripts/lib/lifecycle/bootstrap-state.ts`, `infra/lib/storage-stack.ts` (Object Lock + RETAIN policies).

# Deploy pipeline, phased

> `npm run deploy` runs a phased pipeline: read-only preflight first, then bootstrap of the three state primitives (state bucket, lock table, ECR repo) and acquisition of a mandatory lease lock with heartbeat, then the image build with an arm64 architecture gate, then CDK stacks in two waves with secret population and runtime-config seeding in between. Every mutating step appends an immutable journal entry to the state bucket, and on success the deploy manifest is atomically promoted under the held lock. Failures exit loudly at labeled gates before any further mutation, and the lock is released in a finally block no matter what.

```mermaid
flowchart TD
  START["npm run deploy"] --> PRECHECK["Pre-check: env file, AWS creds, Docker"]
  PRECHECK --> PREFLIGHT["Preflight: read-only doctor checks (grants, quotas, collisions, TLS)"]
  PREFLIGHT -->|"any FAIL"| XPRE["EXIT before any resource is created"]
  PREFLIGHT --> BOOT["bootstrap-state: state bucket + lock table + ECR repo, idempotent SDK creates"]
  BOOT --> LOCK["Acquire deploy lock: conditional write, lease + fencing token, 60s heartbeat"]
  LOCK -->|"lock held by someone else"| XLOCK["EXIT naming current holder"]
  LOCK --> BUILD["Write in-progress marker + deploy id, then docker buildx --platform linux/arm64, push to private ECR"]
  BUILD --> ARCH{"Image manifest arch == linux/arm64?"}
  ARCH -->|"no"| XARCH["EXIT: amd64 image would crash-loop on ARM64 Fargate"]
  ARCH -->|"yes"| JIMG["journal: image-pushed (tag + digest)"]
  JIMG --> IMGONLY{"--image-only?"}
  IMGONLY -->|"yes"| ROLLONLY["Roll Fargate service + webhook smoke test, done (no CDK)"]
  IMGONLY -->|"no"| CONFIRM["Confirmation gate"]
  CONFIRM --> PHASEA["Phase a: foundation stacks (Network, Storage, Guardrails, Secrets, Dynamo, Messaging)"]
  PHASEA --> SCHEDCHK["Verify EventBridge Scheduler group exists"]
  SCHEDCHK --> PHASEB["Phase b: populate secrets with per-deploy staging labels"]
  PHASEB -->|"write failure on a configured surface"| XSEC["EXIT with exact per-secret recovery command"]
  PHASEB --> PHASEC["Phase c: seed runtime-config defaults (idempotent, skips existing keys)"]
  PHASEC --> PHASED["Phase d: remaining stacks (cdk deploy --all), force-roll ECS, wait stable + ALB healthy"]
  PHASED --> SURF["Surface validation, mode-scoped: Slack signed probe, Telegram setWebhook + getWebhookInfo, dashboard token round-trip"]
  SURF --> MANIFEST["Assemble manifest: sha, digest, secret versions, seed revision, stack hashes"]
  MANIFEST --> PROMOTE["Promote manifest under lock: deploys/id/manifest.json then manifests/latest.json, fencing token stamped"]
  PROMOTE --> CLEAR["Clear in-progress marker + webhook smoke test"]
  CLEAR --> SURFOK{"All configured surfaces passed?"}
  SURFOK -->|"yes"| DONE["Deploy complete, run npm run status"]
  SURFOK -->|"no"| XSURF["EXIT 1: deploy recorded in manifest but NOT healthy"]
  RELEASE["finally: release lock (success, failure, abort alike)"]
  DONE --> RELEASE
  XSURF --> RELEASE
```

## Legend

- Diamond nodes are gates; `EXIT` nodes are labeled failure exits. Phases a-d each append a journal entry (`foundation-complete`, `secrets-populated`, `seed-complete`, `compute-complete`) as immutable per-deploy S3 objects (conditional `IfNoneMatch` writes, duplicate seq fails loudly).
- The lock is mandatory for EVERY mutating lifecycle path (deploy, rollback, seed, teardown, maintenance, handover, update); losing the heartbeat mid-deploy aborts immediately.
- A leftover in-progress marker from a crashed deploy is reported; phases are idempotent so the run continues fresh (journal-based `--resume` lands with the rollback work).
- Secrets inject at task START, which is why phase d force-rolls the service after phase b wrote new versions.
- Surface-validation failure is deliberately AFTER manifest promotion: the deploy is recorded truthfully, but the command exits nonzero.
- Sources: `scripts/deploy.ts`, `scripts/lib/lifecycle/bootstrap-state.ts`, `scripts/lib/lifecycle/lock.ts`, `scripts/lib/lifecycle/journal.ts`, `scripts/lib/lifecycle/manifest.ts`, `scripts/lib/lifecycle/ids.ts`.

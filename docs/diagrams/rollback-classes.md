# Rollback classes, decision flowchart

> Rollback is four distinct operations, not one: image (re-pin the previous container digest), infra (redeploy archived CDK output), config (restore recorded secret versions), and data (a disruptive table restore under maintenance mode). Each class has hard preconditions checked before anything is touched, the most important being the application schema gate, because rolling back code across a schema boundary strands the app on item shapes it cannot read. Every class ends the same way, with `npm run verify` as the gate that declares the rollback done.

```mermaid
flowchart TD
  START["Something is wrong after a deploy"] --> SCHEMA{"Target manifest crosses an APP SCHEMA VERSION boundary?"}
  SCHEMA -->|"yes, no reversible migration or restore plan"| XSCHEMA["REFUSE: code rollback alone strands data on unreadable shapes"]
  SCHEMA -->|"no, or paired with a migration/restore plan"| WHAT{"What broke?"}

  WHAT -->|"bad app behavior"| IMG["IMAGE rollback"]
  WHAT -->|"bad infra change"| INFRA["INFRA rollback"]
  WHAT -->|"bad secret or config value"| CFG["CONFIG rollback"]
  WHAT -->|"corrupted or lost table data"| DATA["DATA restore (disruptive)"]

  IMG --> IMGPRE{"Manifest-recorded digest still in ECR? (immutable deploy tags excluded from lifecycle pruning)"}
  IMGPRE -->|"no"| XIMG["FAIL early: target image was pruned"]
  IMGPRE -->|"yes"| IMGDO["Re-pin task definitions to recorded digest, roll service, wait stable"]

  INFRA --> INFRAPRE["Fetch target manifest from state bucket"]
  INFRAPRE --> ARTIFACT{"Archived cdk.out artifact available?"}
  ARTIFACT -->|"yes"| INFRADO["Redeploy archived templates + assets"]
  ARTIFACT -->|"no"| INFRAGIT["git checkout recorded sha, synth with recorded allowlisted inputs"]
  INFRADO --> DIFF["cdk diff / change-set preview BEFORE applying"]
  INFRAGIT --> DIFF
  DIFF --> INFRAAPPLY["Apply, handling retained-name conflicts and UPDATE_ROLLBACK_FAILED"]

  CFG --> CFGPRE{"Every recorded secret VersionId still exists? (durable via per-deploy labels)"}
  CFGPRE -->|"no"| XCFG["FAIL early: version pruned"]
  CFGPRE -->|"yes"| CFGDO["Move AWSCURRENT to recorded versions, record displaced versions, then FORCE new ECS deployment (secrets inject at task start)"]

  DATA --> DATALOCK["Acquire deploy lock + enter maintenance mode (workers zeroed, schedules paused, surfaces 503)"]
  DATALOCK --> DATADO["Restore to ORIGINAL table name from export/PITR, rebind streams (new stream ARN), CFN re-adopt"]
  DATADO --> DATAEXIT["Exit maintenance mode"]

  IMGDO --> VERIFY["npm run verify"]
  INFRAAPPLY --> VERIFY
  CFGDO --> VERIFY
  DATAEXIT --> VERIFY
```

## Legend

- The schema gate applies to every class, which is why it is the first decision: each manifest carries an application schema version (DDB item shapes, runtime-config keys, queue/scheduler payload formats) and downgrades across a boundary are refused unless paired with a reversible migration or a data-restore plan.
- Image rollback is the existing `rollback.ts` path, fixed by the manifest contract; it validates the manifest schema version and fails loud on mismatch.
- Config rollback works from any machine via the Secrets Manager API; restoring a version WITHOUT rolling the service changes nothing, because secrets inject at task start.
- Data restore is the only class that requires maintenance mode; restoring live tables under running tasks creates split-brain state and replays stale work. Stream rebinding is required even for original-name restores.
- Status: the manifest/lock/journal machinery these flows consume is live (`scripts/lib/lifecycle/`); the rollback-class implementations are landing in parallel (IaC readiness items 18-22), so this diagram depicts the contract those implementations satisfy.
- Sources: IAC-READINESS-PLAN.md items 18-22, `scripts/lib/lifecycle/manifest.ts`, `scripts/lib/lifecycle/lock.ts`, `scripts/rollback.ts`.

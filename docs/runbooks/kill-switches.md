# Trip or disarm a kill switch

The orchestrator checks 18 kill switches at runtime. Each is a row in `claudeclaw-kill-switches` DDB table. When `active=true`, the gated code path returns an error message without executing. Use kill switches to disable a misbehaving feature without redeploying.

## Available switches (canonical list)

`pii_redaction_enabled`, `web_search_disabled`, `image_gen_disabled`, `tts_disabled`, `transcribe_disabled`, `email_disabled`, `scheduler_disabled`, `hive_mind_disabled`, `audit_log_disabled`, `memory_disabled`, `dynamodb_query_disabled`, `vectors_disabled`, `ingest_disabled`, `mission_disabled`, `canary_disabled`, `forget_me_disabled`, `document_gen_disabled`, `schedule_backfill_done`

Plus any new switches added since this runbook was last touched — `grep -rE "isKillSwitchActive\\('" src/` catches the full live list.

## Trip a switch

```bash
SWITCH=web_search_disabled
REASON="vendor outage 2026-05-20"

aws dynamodb put-item --table-name claudeclaw-kill-switches \
  --item "{
    \"name\": {\"S\": \"$SWITCH\"},
    \"active\": {\"BOOL\": true},
    \"reason\": {\"S\": \"$REASON\"},
    \"trippedAt\": {\"S\": \"$(date -u +%FT%TZ)\"},
    \"trippedBy\": {\"S\": \"runbook:$(whoami)\"}
  }" --no-cli-pager
```

Effect: the gated tool returns `Web search disabled: vendor outage 2026-05-20` to the model on the next call. There's a ~10s cache TTL in the orchestrator before it picks up the change.

## Verify it tripped

```bash
TOKEN=$(aws secretsmanager get-secret-value --secret-id /claudeclaw/dashboard \
  --query 'SecretString' --output text --no-cli-pager \
  | python3 -c "import sys,json; print(json.loads(sys.stdin.read())['token'])")
curl -fsS -X POST -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"agentId":"main","chatId":"smoke-ks","text":"web search: weather in Toronto"}' \
  https://claudeclaw-enterprise.com/api/test-turn | jq -r .text
# expect: a message that includes "Web search disabled" or the model's
# acknowledgement that the tool is unavailable
```

## Disarm

```bash
SWITCH=web_search_disabled

aws dynamodb update-item --table-name claudeclaw-kill-switches \
  --key "{\"name\": {\"S\": \"$SWITCH\"}}" \
  --update-expression 'SET active = :off, disarmedAt = :ts, disarmedBy = :who' \
  --expression-attribute-values "{
    \":off\": {\"BOOL\": false},
    \":ts\": {\"S\": \"$(date -u +%FT%TZ)\"},
    \":who\": {\"S\": \"runbook:$(whoami)\"}
  }" --no-cli-pager
```

## See the current state of all switches

```bash
aws dynamodb scan --table-name claudeclaw-kill-switches \
  --no-cli-pager --query 'Items[?active.BOOL==`true`].[name.S,reason.S,trippedAt.S]' \
  --output table
```

## Emergency: trip everything

Drastic mitigation when the orchestrator is misbehaving and you can't immediately diagnose:

```bash
for sw in web_search image_gen tts transcribe email scheduler hive_mind memory dynamodb_query vectors ingest mission canary forget_me document_gen; do
  aws dynamodb put-item --table-name claudeclaw-kill-switches \
    --item "{\"name\":{\"S\":\"${sw}_disabled\"},\"active\":{\"BOOL\":true},\"reason\":{\"S\":\"emergency disable\"},\"trippedAt\":{\"S\":\"$(date -u +%FT%TZ)\"}}" \
    --no-cli-pager
done
```

This leaves only the core agent loop running — model can still reply but every tool is gated off.

## Why a DDB-backed switch (and not just a flag in code)

A code flag would require a redeploy to flip. The DDB-backed switch is a hot mitigation lever: ~10s from `put-item` to live. Use code flags for permanent configuration; kill switches for circuit breakers.

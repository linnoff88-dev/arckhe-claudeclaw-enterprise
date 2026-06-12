# Request lifecycle, one Telegram message end-to-end

> When a user sends a Telegram message, the webhook is verified against a shared secret, acknowledged immediately, and processed asynchronously: the handler posts a placeholder reply, loads the session from DynamoDB, and runs the agent loop. The loop builds a system prompt enriched with memories, hive notes, and inbox items, then streams a Bedrock Converse call (with the guardrail attached) into throttled edits of the placeholder; if the model asks for tools, it switches to a non-streaming dispatch loop of up to 8 rounds. The final text passes an outbound DLP scan, replaces the placeholder, and both turns plus usage and an audit record are persisted, unless the guardrail blocked the turn, in which case nothing is saved.

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant T as Telegram API
  participant H as Telegram handler
  participant D as DynamoDB
  participant L as Agent loop
  participant B as Bedrock
  participant X as Tool registry + MCP

  U->>T: send message
  T->>H: POST /tg/:agentId/webhook with secret-token header
  H->>H: verify x-telegram-bot-api-secret-token (fail closed, kill-switch break-glass)
  H->>H: resolve owner alias / canonical identity
  H-->>T: 200 ack immediately, then process async
  H->>T: send placeholder reply
  H->>D: getSession (history + model override)
  H->>L: runAgentTurn
  L->>D: kill switches: sessions_frozen, rate limit, bedrock_global, cost cap
  L->>D: build system prompt: memory recall + hive notes + agent inbox
  L->>B: ConverseStream with guardrail + tool list
  B-->>L: text chunks
  L-->>H: onChunk, throttled ~1.4s
  H->>T: editMessage placeholder with partial text
  alt model stops with tool_use
    loop up to 8 tool rounds
      L-->>H: onToolEvent (placeholder shows tool status)
      L->>X: invoke tool (built-in or mcp__server__tool)
      X-->>L: tool result
      L->>B: Converse, non-streaming, with tool results
    end
  end
  L->>L: outbound exfil/DLP scan (redact block-severity matches)
  L-->>H: final text + usage (blocked flag if guardrail intervened)
  H->>T: final editMessage (+ optional Polly voice reply)
  H->>D: appendTurns to session (skipped when blocked)
  L->>D: recordUsage + writeAudit (token-usage + audit-log tables)
```

## Legend

- The 200 ack at step 5 happens before any model work; Telegram retries on non-200 within about 60 seconds, so the handler never blocks the webhook on Bedrock latency.
- Guardrail-blocked turns return a friendly notice and are NOT persisted; legacy blocked turns are scrubbed from history before each call (`stripBlockedTurns`) so one tripped message cannot poison the session.
- Slash commands (`/newchat`, `/model`, ...) and active War Room sessions branch off between steps 7 and 8 and never reach the agent loop; voice notes are transcribed and fed in as text, and images/PDFs ride along as inline Bedrock content blocks.
- The same `runAgentTurn` serves Slack and the dashboard chat; only the adapter steps (placeholder edits vs SSE events) differ. Slack additionally has two send paths (main bot and per-agent apps).
- Sources: `src/adapters/telegram/handler.ts`, `src/agent/agent-loop.ts`, `src/lib/memory/context-builder.ts`, `src/lib/safety/exfil-guard.ts`, `src/lib/audit/audit-writer.ts`.

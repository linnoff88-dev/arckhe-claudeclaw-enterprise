# Slack adapter setup

ClaudeClaw exposes three Slack endpoints on the ALB:

| Route                  | Purpose                                          |
| ---------------------- | ------------------------------------------------ |
| `POST /slack/events`   | Events API (app_mention, message.im, channels…) |
| `POST /slack/commands` | Slash commands                                   |
| `POST /slack/interactive` | Block Kit modal + button callbacks (stub)      |

All three verify Slack's `X-Slack-Signature` HMAC against
`SLACK_SIGNING_SECRET` over a 5-minute timestamp window.

## One-time wiring

1. Open https://api.slack.com/apps → **Create New App** → **From an app manifest**.
2. Paste the JSON in `app-manifest.json`, replacing `REPLACE_WITH_YOUR_DOMAIN`
   with your ALB domain (e.g. `claudeclaw-enterprise.com`).
3. Install the app to your workspace and copy:
   - **Bot User OAuth Token** (`xoxb-…`)
   - **Signing Secret** (under *Basic Information → App Credentials*)
4. Update the SecretsManager secret created by the CDK Secrets stack:
   ```bash
   aws secretsmanager put-secret-value \
     --secret-id claudeclaw-enterprise/slack \
     --secret-string '{"bot_token":"xoxb-…","signing_secret":"…"}'
   ```
5. Force a new task rollout so the container picks up the secret:
   ```bash
   aws ecs update-service \
     --cluster claudeclaw-enterprise \
     --service claudeclaw-enterprise \
     --force-new-deployment
   ```

## Persona overrides

Each agent gets a distinct `username` + `icon_url` on every channel post
(scope: `chat:write.customize`). DMs strip overrides; the default
ClaudeClaw identity is used there.

## Agent routing

- `@ClaudeClaw` mention → routes to `main` unless the message starts
  with `/<agent>` (e.g. `/ops disk usage on prod`) or contains an
  `@<agent>` token.
- DMs default to `main` and stay sticky until a new agent is picked.
- Thread replies inherit the parent message's agent.

## Verifying the wiring

After deploy:
```bash
curl -X POST https://your-domain/slack/events \
  -H "Content-Type: application/json" \
  -d '{"type":"url_verification","challenge":"abc"}'
# → 401 (signature missing) — expected. Slack itself signs the handshake.
```

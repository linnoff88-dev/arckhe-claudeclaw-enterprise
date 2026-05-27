# Cloudflare Tunnel Setup

Expose the ClaudeClaw Enterprise dashboard via Cloudflare Tunnel for secure, zero-trust access without opening ports on the ALB.

## Prerequisites

- `cloudflared` installed (`brew install cloudflared` on macOS)
- Cloudflare account with a domain
- ALB DNS name from the CDK deploy output

## Setup

### 1. Authenticate

```bash
cloudflared tunnel login
```

### 2. Create tunnel

```bash
cloudflared tunnel create claudeclaw
```

Note the tunnel ID printed (e.g., `a1b2c3d4-...`).

### 3. Configure

Create `~/.cloudflared/config.yml`:

```yaml
tunnel: <TUNNEL_ID>
credentials-file: ~/.cloudflared/<TUNNEL_ID>.json

ingress:
  # Dashboard (Preact SPA + API)
  - hostname: dashboard.yourdomain.com
    service: http://<ALB_DNS_NAME>:80
    originRequest:
      noTLSVerify: true
  # Catch-all
  - service: http_status:404
```

Replace `<TUNNEL_ID>` and `<ALB_DNS_NAME>` with your values.

### 4. DNS routing

```bash
cloudflared tunnel route dns claudeclaw dashboard.yourdomain.com
```

This creates a CNAME record pointing to your tunnel.

### 5. Add Cloudflare Access policy (optional but recommended)

In the Cloudflare Zero Trust dashboard:
1. Go to Access > Applications > Add an application
2. Type: Self-hosted, domain: `dashboard.yourdomain.com`
3. Add a policy: allow by email (e.g., `you@gmail.com`)
4. This adds SSO-level auth on top of the bearer token

### 6. Run as service

```bash
# macOS
sudo cloudflared service install

# Linux
sudo cloudflared --config ~/.cloudflared/config.yml service install
sudo systemctl enable cloudflared
sudo systemctl start cloudflared
```

## What gets tunneled

| Path | Purpose |
|------|---------|
| `/dashboard` | Preact SPA (login, agent management) |
| `/dashboard/agents/*` | Agent detail pages (SPA routing) |
| `/api/*` | Dashboard JSON API (bearer-token gated) |
| `/dashboard/warroom` | War room page |

## What stays on the public ALB

Telegram and Slack webhooks must be reachable by their respective platform servers:

| Path | Purpose |
|------|---------|
| `/tg/:agentId/webhook` | Telegram bot webhooks |
| `/slack/events` | Slack Events API |
| `/slack/:agentId/events` | Per-agent Slack events |

These are authenticated by their own signature verification mechanisms (Telegram secret token header, Slack HMAC signing).

## Troubleshooting

```bash
# Test tunnel locally before installing as service
cloudflared tunnel run claudeclaw

# Check tunnel status
cloudflared tunnel info claudeclaw

# View tunnel logs
cloudflared tunnel log claudeclaw
```

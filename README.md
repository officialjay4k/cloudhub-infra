# CloudHub infra

Cloudflare Workers for the CloudHub v2 manager system.

- `cloudhub-discord-bridge/` — Discord reply bridge, guard, AI check-ins, commands, buttons, channels, health.
- `cloudhub-watchdog/` — independent watchdog that checks the main Worker `/health` every 5 minutes and alerts Discord if it is down or stale.

## Deploy

1. Create a private GitHub repo named `cloudhub-infra`.
2. Push this directory to it.
3. Add repository secrets:
   - `CLOUDFLARE_API_TOKEN` — token with Workers Scripts:Edit, KV, and account read.
   - `CLOUDFLARE_ACCOUNT_ID` — `4ab0504b25174d8116bfb9d014b580d8`.
4. Push to `main`. GitHub Actions deploys both Workers.

## Manual deploy

```bash
cd cloudhub-discord-bridge
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler deploy --keep-vars

cd ../cloudhub-watchdog
CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... npx wrangler deploy
```

Secrets are stored in Cloudflare and are not in this repo. `--keep-vars` preserves dashboard-managed vars and secrets.

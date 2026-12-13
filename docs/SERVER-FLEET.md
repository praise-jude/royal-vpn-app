# Server fleet

Admin-managed exit servers, health checks, access rules and daily allowances. Branch `feature/server-fleet`;
the code before it is tagged `backup/pre-server-fleet-2026-12-13`.

## What is new

- Server control centre (Settings, admin accounts only; works in the web app too): add, edit, enable, disable,
  delete, test, categorise (free / VIP / dedicated), maximum connections, scheduled maintenance, logs, totals.
- Health check every minute: offline, maintenance and full servers can't be picked, and recover by themselves.
- Connect tries up to three servers if the first is down or full. A connected app moves off a server that goes
  into maintenance, is removed, or reads offline twice.
- "Connect to the best server": ranks by server load and the latency this phone measured there before.
- Server filters, recent servers, live speeds, usage and connection history, maintenance and renewal notices.
- Daily data allowance per category (off by default).
- Fixed along the way: free users could be auto-pointed at a VIP server; a failed server switch showed
  "disconnected" while the old tunnel was still running; offline servers could be selected.

## Deploying

1. **Back up the database**: `pg_dump "$DATABASE_URL" -Fc -f royal-vpn-before-fleet.dump`.
2. Set `API_PUBLIC_IP` (env var or `app_settings` row), and optionally `SERVER_SECRETS_KEY`.
3. Deploy the API and web app as usual. New tables are created on start.
4. Update the agent on each exit server (keeps keys and devices). Needed for CPU, bandwidth and allowances;
   older agents keep working for connections.
   - Oracle/Ubuntu: copy `exit-server/`, then run `setup.sh` again with the same variables as before.
   - AlmaLinux: `sudo ID=... CITY=... COUNTRY=... bash setup-almalinux.sh`.
5. Release a new Android build (raise `versionCode` in `app.json`, `BUILD` in `UpdateBanner.tsx` and the version
   text in `SettingsScreen.tsx`). Installed builds keep working against the new API.

## Adding a server

1. Create an Ubuntu VPS. Open UDP 51820 to everyone and TCP 8081 to the API server's IP only, both in the
   provider's firewall.
2. Control centre → Add server. Copy the command it shows (contains a secret, shown once).
3. Copy `exit-server/` to the VPS and run the command there.
4. Control centre → open the server → Test. This reads the server's WireGuard key and makes it selectable.
5. **Connect a real phone to it** and check the public IP changed. Test only proves the agent answers.

### Check the host's limits first

Read from the providers' pages on 13 Dec 2026; re-check before relying on them.

- [Oracle Always Free](https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm):
  10 TB outbound a month; AMD micro shape limited to 50 Mbps to the internet; idle instances may be reclaimed
  (under 20% CPU, network and, on Arm, memory over 7 days).
- [Google Cloud free tier](https://docs.cloud.google.com/free/docs/free-cloud-features): one e2-micro in three US
  regions, **1 GB outbound a month**. Not usable for VPN customers without paying for traffic.
- Trials and credits are not free servers: don't list them as such.

## Database changes

Additive only; no existing table or column is changed. New tables: `vpn_servers`, `server_samples`,
`server_events`, `dedicated_access`, `peer_usage`, `usage_daily`, `vpn_rules`. Samples and events are kept
35 days.

## Environment variables

| Name | Needed | Purpose |
| --- | --- | --- |
| `API_PUBLIC_IP` | for "Add server" | Put into the setup command so only the API can reach the agent. |
| `SERVER_SECRETS_KEY` | optional, env only | Encrypts agent keys of servers added in the control centre. Defaults to a key derived from `JWT_SECRET`. |

Changing whichever of these two secrets is in use means using "Redeploy command" on every added server.
Without `SERVER_SECRETS_KEY`, `JWT_SECRET` usually sits in the same database, so the encryption does not protect
against someone who has the whole database.

Existing settings (`REAL_SERVERS`, plans, Korapay, `ADMIN_EMAILS`) are unchanged.

## API additions

- `GET /api/servers`: adds `tier`, `capacityPct`, `maintenance`, and statuses `MAINTENANCE` and `FULL`. With a
  sign-in token it also lists that account's dedicated servers.
- `GET /api/usage`: today's use against any allowance.
- Admin: `GET /api/admin/fleet`, `POST /api/admin/servers`, `PATCH|DELETE /api/admin/servers/:id`,
  `POST /api/admin/servers/:id/{test,deploy-command,users}`, `GET /api/admin/servers/:id/events`,
  `GET|PUT /api/admin/rules` (also `vipPlans` and `dedicatedPlans`, which have no screen yet).

## Tests

- `npm run test:api` (API, payments, fleet) and `npm run test:app` (server ranking); `npx tsc --noEmit`.
- Tests use an in-memory database (PGlite) and fake agents.
- **Not tested**: a real tunnel on a phone, the updated agent and setup script on a Linux server, a real
  Postgres server, the Android build.

Before release, on a real phone: sign in; connect to a free and a VIP server; switch servers; turn a server off
and watch the app; kill switch on with the tunnel dropped; a DNS and IPv6 leak test site; a payment.

## Known limitations

- No OpenVPN and no protocol choice: WireGuard only.
- Servers are not created through cloud provider APIs or SSH; you create the VPS and run one command.
- If a server dies completely while you are connected, the app can't reach the API through the dead tunnel and
  does not switch by itself. Disconnect and connect again.
- No latency probe before connecting: a server never used on this phone gets a neutral value.
- Phone history and the on-screen allowance only update while the app is running; the server still enforces
  the allowance, which then looks like a stalled connection until the app is opened.
- Allowances count per device key, per UTC day, to within about a minute. Run one API instance.
- While an allowance is set, daily byte totals are stored per account: update the privacy policy first.
- Agent traffic (including its key) is plain HTTP, protected by the firewall rule, as before.
- Not built: world map, light theme, in-app support chat, push notifications, suspicious-connection detection,
  per-server device limits, priority or speed shaping.

## Rolling back

- Code: redeploy `master` (or the backup tag). The new tables are ignored by the old code.
- One server: disable it in the control centre.
- Agents: the new one also works with the old API.
- Database: nothing to undo. Restore the dump only if data was damaged, since that also discards newer sign-ups
  and payments.

# Ban-Database

A Discord bot and optional web dashboard for a shared moderation database.

## Install

1. Install Node.js 22.12+ on the 22.x line or Node.js 24.x, and MySQL 8.4 LTS.
2. Run `npm ci`. Copy `.env.example` to `.env` for local use, or inject the same variables from your deployment's secret store.
3. Set `DISCORD_BOT_TOKEN`, `BOT_OWNERS`, and the `DB_*` connection settings. Use a comma-separated list of your own Discord user IDs for `BOT_OWNERS`. A bot owner can grant and revoke database staff access with `/staffadd` and `/staffremove`. Add your staff account explicitly to use database moderation commands.
4. Create the schema and service accounts as shown below. Run `npm run migrate` with the migration credentials, then run `npm start` with the runtime credentials.
5. Enable the **Server Members Intent** in the Discord application settings for enforcement on guild joins. Use the invite URL printed at startup or returned by `/invite`. Configure each guild with `/settings` or the dashboard.

Set `REPORT_LOG_CHANNEL` and `APPEAL_LOG_CHANNEL` to receive submission notices. Database staff can open a notice with `/review` and its record ID. `GUILD_LOG_CHANNEL` is optional and receives bot join and leave notices. The bot needs View Channel, Send Messages, and Embed Links to post in a log channel. Ban Members is required for local enforcement and View Audit Log is required for attributed reversals. Place the bot's role above members it should moderate. Guild administrators can omit moderation and audit permissions where the corresponding automation is disabled.

## MySQL accounts

As the database administrator, create the schema and use separate restricted identities. Adapt account host restrictions to your deployment and supply generated passwords through a secret manager.

```sql
CREATE DATABASE bandb CHARACTER SET utf8mb4;
CREATE USER 'bandb_migrator'@'localhost' IDENTIFIED BY '<migration password>';
CREATE USER 'bandb_app'@'localhost' IDENTIFIED BY '<runtime password>';
GRANT ALL PRIVILEGES ON bandb.* TO 'bandb_migrator'@'localhost';
```

Run `npm run migrate` with `DB_MIGRATION_USER` and `DB_MIGRATION_PASSWORD` set in that process. After the tables exist, grant only these permissions to the runtime account.

```sql
GRANT SELECT ON bandb.schema_migrations TO 'bandb_app'@'localhost';
GRANT INSERT ON bandb.moderation_audit TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON bandb.moderation_subjects TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON bandb.bannedusers TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON bandb.reports TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE ON bandb.appeals TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, DELETE ON bandb.staff TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON bandb.guilds TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON bandb.ban_enforcement TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON bandb.dashboard_sessions TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON bandb.oauth_states TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, UPDATE, DELETE ON bandb.rate_limits TO 'bandb_app'@'localhost';
GRANT SELECT, INSERT, DELETE ON bandb.discord_drafts TO 'bandb_app'@'localhost';
```

Set `DB_USER=bandb_app` and `DB_PASSWORD` for `npm start`. Remote database hosts require `DB_TLS=true`. Use `DB_TLS_CA_FILE` with a private CA and match `DB_HOST` to the hostname on the server certificate. For a remote deployment, require TLS on the matching MySQL accounts as well.

## Dashboard

Set `DASHBOARD_ENABLED=true`, `DASHBOARD_URL`, `DISCORD_OAUTH_ID`, `DISCORD_OAUTH_SECRET`, and `SESSION_SECRET`. Add `<DASHBOARD_URL>/auth/discord/callback` as a Discord OAuth redirect URI. Generate the signing secret with `node -p "require('node:crypto').randomBytes(32).toString('base64url')"`.

For deployment, set `NODE_ENV=production` and terminate TLS at a reverse proxy. Set `TRUSTED_PROXIES` to the exact proxy addresses or CIDRs that are allowed to set forwarding headers, and have the edge proxy overwrite forwarding headers from clients. Restrict access to the application port to your proxy. Configure proxy body and header timeouts to complement the application's 12 KiB form and JSON limit.

MySQL stores dashboard sessions and rate limit counters shared across instances. Authenticated sessions default to 30 minutes idle and eight hours absolute. Set `SESSION_IDLE_SECONDS` and `SESSION_ABSOLUTE_SECONDS` to change those limits. The per-minute settings are `RATE_SEARCH_PER_MINUTE` (30), `RATE_AUTH_PER_MINUTE` (15), `RATE_ACCOUNT_PER_MINUTE` (120), `RATE_REPORT_PER_MINUTE` (4), `RATE_APPEAL_PER_MINUTE` (4), and `RATE_DISCORD_PER_MINUTE` (15). Reports and appeals share their account limits between Discord confirmation and the web form.

## Upgrade an existing installation

1. Stop the old bot and dashboard, take a database backup, and keep the old configuration available privately while moving secrets to environment variables.
2. Run the migrations on a copy first. Migration 2 reports duplicate staff and guild IDs, active bans, pending appeals, and invalid required fields. Reconcile each conflict explicitly with the original records and preserve an audit copy. After resolving the data, rerun the migration. DDL commits per step, and a rerun resumes completed steps. Use a backup restore for a schema rollback.
3. Run the migrations on the target schema, apply runtime grants, and start the new release. Legacy bans, reports, appeals, and any unused legacy tables stay in place. The original ban timestamps remain available when the old date format cannot be converted.
4. Review existing bot roles and remove the Administrator grant where applicable. Review legacy logging channels. Invalid IDs are disabled during migration, and invalid channel destinations are skipped and disabled when the bot next attempts to use them.
5. Sign in again. Rotate any credentials previously stored in code. Old Discord moderation controls expire. Use `/review` with the record ID for a pending submission, or open a new `/settings` panel. Legacy appeals lack a linked ban ID, so staff must verify the corresponding ban and explicitly enter its ID during review.

Automatic unbans reverse only an attributed Ban-Database action that can still be verified against Discord's current ban and audit log. The upgrade leaves existing local bans in place, including historical bans applied by the old bot. Guild moderators can manage independent local bans directly in Discord. Failed or ambiguous reversals require local review.

### API and moderation changes

- `/api/checkuser/:userid` and `/firewallgg/checkuser/:userid` return `{"active":false}` or `{"active":true,"userid":"<Discord ID>"}`. Public web and Discord lookups expose only active status.
- `/api/fetchallbans` and `/api/banhistory/:userid` require a signed-in database staff account. Both return `{items,nextBefore}`. Pass `limit` (default 50, maximum 100) and use `before=<nextBefore>` to load the next page.
- The dashboard's legacy GET unban route returns HTTP 405. Global ban and unban writes require explicit confirmation. Dashboard writes and logout require a session CSRF token.
- Report and appeal decisions preserve the original submission text. One pending appeal is permitted per user, and all new appeals are tied to their current global ban.

## Tests

Run `npm test` for unit tests. To include database and dashboard integration tests, provide **a disposable MySQL 8.4 instance** using `BANDB_TEST_ADMIN_SOCKET`, or `BANDB_TEST_ADMIN_PORT` on loopback with `BANDB_TEST_ADMIN_PASSWORD` if required. The harness creates and removes randomly named schemas and test principals. Discord and OAuth requests are mocked. CI runs the full matrix on Node.js 22 and 24 and audits the installed lockfile.

See [SECURITY.md](SECURITY.md) for reporting and credential rotation, and [SECURITY-REMEDIATION.md](SECURITY-REMEDIATION.md) for the findings and test results.

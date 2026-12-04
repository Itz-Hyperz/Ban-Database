# Security policy

## Reporting a vulnerability

Use the repository's [private vulnerability reporting form](https://github.com/Itz-Hyperz/Ban-Database/security/advisories/new) when available. If the form is disabled, contact a maintainer privately and ask for a secure reporting channel. Include the affected revision, scope, impact, and any prerequisites. Share reproduction details privately and use an isolated instance with mocked Discord or dedicated test accounts.

## Credential and session rotation

- Reset the bot token or Discord OAuth client secret in the Discord Developer Portal, update the corresponding environment variable, and restart all instances. Remove any exposed token at the source and treat committed credentials as exposed even after editing the file.
- Rotate MySQL credentials with your database administrator. Update the secret store, verify connections with the replacement runtime account, then revoke the old credential. Keep migration credentials out of the running application environment.
- Generate a new `SESSION_SECRET` and deploy it to all instances. During a coordinated restart, clear `dashboard_sessions` and `oauth_states` with the migration account if immediate server-side invalidation is required. Users will sign in again. Keep the session-signing secret and OAuth client secret separate.
- Keep evidence and private submissions in staff-authorized views. Review Discord channel membership and database grants after staff or ownership changes.

## Operational logs

The process emits structured JSON with event names, approved identifiers, and error codes. Debug logging is disabled by default. Persist and rotate process logs through the deployment's log collector. Restrict access to operational staff and set retention to your moderation policy. Treat the `moderation_audit` table and its backups as restricted records. Route-level logs omit request bodies, cookies, OAuth tokens, SQL parameters, and driver error messages.

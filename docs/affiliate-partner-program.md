# PTD Affiliate and Partner Program

Affiliates participate in customer verification and may have a standard directory listing. Partners receive a featured PTD endorsement. Both tiers use the same authorization rules. Applications and approvals take place through PTD’s designated external service. A designated administrator registers each approved organization as an affiliate. PTD leadership uses the tier-change action to promote selected affiliates.

An organization starts in pending setup. Activation opens its configured verification methods and publishes the profile if a PTD administrator approved its listing. Suspension hides the profile, expires current evidence and requests, and revokes the store credential. Reactivation restores access to the saved Discord configuration and requires issuing a new store credential. Removal is permanent for the registered slug and name. It revokes access, hides the profile, clears the Discord role mappings, and releases the guild ID. The organization and administrative history remain available to PTD administrators. Changing tiers uses the same organization, profile, credentials, and history.

## Deployment

1. Back up the existing MySQL database. On a fresh deployment, apply [install.sql](../install.sql) first. Run `node migrations/migrate-affiliate-partner-program.js` against the database named in `config.js` with the program disabled. The runner checks table names before applying [migration 001](../migrations/001-affiliate-partner-program.sql) and [migration 002](../migrations/002-report-verification.sql). The runner can resume a partial installation of its own tables and preserves earlier draft rows for their existing retention window.
2. Install the package dependencies with `npm install`. Use a supported Node.js release. The tests and fixture use Node.js 22. The feature reuses Discord.js 13, Express, EJS, Passport, and the MySQL client in the repository.
3. Configure the actual PTD owner Discord IDs in `config.js` under `botOwners`, replacing the sample values. These IDs can manage the program and receive owner alerts. Members of the existing `staff` table can review report verification. Program administration requires a designated owner ID.
4. Set `website.domain` to the canonical HTTPS origin, such as `https://ptd.example`. Configure the existing Discord OAuth application credentials and add the callback `https://ptd.example/program/auth/discord/callback`. Keep the callback already used by the main dashboard.
5. Put an HTTPS reverse proxy in front of the application and redirect public HTTP to HTTPS. The program trusts forwarded headers from loopback by default. If the proxy connects to Node from another host or container, set `PTD_PROGRAM_TRUSTED_PROXY_IPS` to the proxy’s source IP as seen by Node. Have the trusted proxy overwrite `X-Forwarded-Proto`, `X-Forwarded-For`, and `X-Forwarded-Host` on requests to Node. Configure logging to omit authorization headers, cookies, request bodies, and OAuth callback query strings. [Express reverse proxy guidance](https://expressjs.com/en/guide/behind-proxies.html)
6. Export the program variables using your process manager or host environment, then start `node main.js`. Program startup runs independently of the bot’s Discord login and existing dashboard. The program uses its own MySQL-backed OAuth state and secure eight-hour session. Distributing requests across app processes requires a shared database and program session secret. Smoke-test the program OAuth sign-in, command registration, public directory, onboarding destinations, and store health endpoint with a temporary fixture organization.

If Nginx terminates HTTPS, set these headers in the `location` that proxies to Node. Check this configuration first if a browser on HTTPS sees “Open this page over HTTPS.” [Nginx proxy header reference](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_set_header)

```nginx
proxy_set_header X-Forwarded-Proto $scheme;
proxy_set_header X-Forwarded-For $remote_addr;
proxy_set_header X-Forwarded-Host $host;
```

On startup, look for `[PTD Program] Registered 4/4 global Discord commands.` The program registers `/affiliate`, `/partner`, `/organization`, and `/customer` through Discord’s API as soon as it starts. The bot still needs its Discord gateway connection to answer interactions. If registration succeeds and the commands are missing in a server, check the app installation and channel command permissions. [Discord application command reference](https://docs.discord.com/developers/interactions/application-commands)

For a fresh installation on PowerShell, apply the existing schema before running the program migration.

```powershell
Get-Content -Raw install.sql | mysql --user=DEPLOY_USER --password
node migrations/migrate-affiliate-partner-program.js
```

Use `PTD_MIGRATION_DB_USER` and `PTD_MIGRATION_DB_PASSWORD` to run the migration under a separate DDL account. The application account needs SELECT, INSERT, UPDATE, and DELETE on the program tables and SELECT on existing reports and staff. Program database connections require MySQL’s `NO_BACKSLASH_ESCAPES` mode to be disabled because the existing driver escapes parameter values client-side. [mysqljs driver documentation](https://github.com/mysqljs/mysql#escaping-query-values)

If a test system already ran the early draft with prefixed table names, stop the program and back up the database. Run `node migrations/migrate-affiliate-partner-program.js --rename-draft-tables` to rename the complete set in one InnoDB operation while preserving records and foreign keys. The runner rejects mixed schemas or occupied destination names before attempting the rename. [MySQL RENAME TABLE reference](https://dev.mysql.com/doc/refman/8.0/en/rename-table.html)

| Variable | Value |
| --- | --- |
| `PTD_PROGRAM_ENABLED` | Set to `1` to enable Discord commands, program pages, the store API, and the background jobs. The default is disabled. |
| `PTD_SESSION_SECRET` | Required while enabled. Use at least 32 random bytes. Generate a base64url value with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` and save it in the host secret store. Replacing the secret invalidates existing program sessions. |
| `PTD_PROGRAM_TRUSTED_PROXY_IPS` | Optional comma-separated individual IPv4 or IPv6 addresses for reverse proxies that connect directly to Node from outside loopback. Leave unset when the proxy connects through loopback. |
| `PTD_PROGRAM_RETENTION_DAYS` | Optional integer from 2 through 90. New case requests and their audit entries default to 30 days. Shortening the setting applies to new requests; an operator can shorten existing deadlines in SQL. |
| `PTD_PROGRAM_LOGO_ORIGINS` | Optional comma-separated HTTPS image origins such as `https://images.ptd.example`. The PTD website origin is included. Host raster images at an approved origin. |
| `PTD_PROGRAM_OWNER_CHANNEL` | Optional private Discord text channel ID for owner alerts. Restrict membership to authorized PTD operators. The worker rejects channels visible to the server’s everyone role. |
| `PTD_PROGRAM_DOCS_URL` | Optional HTTPS integration-guide URL. Defaults to `/program/guide` on the website. |
| `PTD_PROGRAM_SUPPORT_URL` | Optional HTTPS support destination included in onboarding and the guide. |
| `PTD_PROGRAM_INQUIRY_URL` | Optional HTTPS external inquiry link shown in the public directory. |

There is no automatic database rollback when the feature is disabled. To pause the whole program, set `PTD_PROGRAM_ENABLED=0` and restart the bot. Re-enabling resumes the queued owner and representative deliveries and the retention job. Keep retention processing running or execute the retention queries separately if the feature stays disabled. To revoke verification access for a particular organization, use the suspension flow before shutting down program operation.

## Administrator quick start

1. Collect the approved organization’s stable slug, display name, HTTPS website URL, short public description, and comma-separated representative Discord IDs. Add the approved guild ID only for a Discord integration. Choose whether to approve a public listing.
2. Run `/affiliate add` with those values. Use `slug:example-studio`, `name:Example Studio`, `website:https://studio.example`, `description:Game development tools`, and `representatives:200000000000000103` as an example. Include `guild:200000000000000107` for Discord or `listed:true` for an approved directory listing. The dashboard’s **Register an approved affiliate** form at `/program/admin` follows the same process.
3. Check `/affiliate view`, `/partner view`, or the organization’s page in `/program/admin` for onboarding delivery. If a DM is blocked, ask the representative to allow messages from PTD, then run `/organization resend-onboarding slug:example-studio` or choose **Resend onboarding**. A one-minute cooldown reduces duplicate sends. The guide URL and commands can also be shared through the organization’s approved private contact channel.
4. For Discord, have a representative map and test the roles in the approved server. When ready, run `/organization status slug:example-studio status:active`. A store-only organization can go straight to activation so a representative can issue a store credential.
5. For a hand-selected partner, a PTD owner runs `/organization type slug:example-studio tier:partner` or updates the existing affiliate’s tier in the dashboard. Verify the public placement at `/partners` and test the integration with a synthetic verification before making it available to customers.

| Command | Use |
| --- | --- |
| `/affiliate add` | Register an externally approved organization as an affiliate. |
| `/affiliate list`, `/partner list` | Filter by search, lifecycle, Discord/store configuration, and page. |
| `/affiliate view`, `/partner view` | Inspect the profile, mappings, credential status, representatives, audit history, and onboarding delivery. |
| `/affiliate edit`, `/partner edit` | Change profile, listing approval, representatives, or approved guild. Enter `none` to clear a guild or logo. Guild changes and representative removals require confirmation. Removing a representative also revokes the store credential and expires existing requests and evidence. |
| `/affiliate remove`, `/partner remove` | Logically remove the organization with explicit confirmation. |
| `/organization status` | Activate, suspend, or reactivate. Confirm suspension, which revokes verification access. |
| `/organization type` | Promote or demote the existing organization. |
| `/organization resend-onboarding` | Queue current representatives’ onboarding messages again. |
| `/organization integrations`, `/organization setup-status` | Inspect Discord mappings, credential age, representative verification, and setup instructions. Administrators and designated representatives can use these commands. |

The dashboard has equivalent lifecycle, tier, listing, representative, resend, and inspection controls. Discord role changes happen in the approved Discord server so PTD can check the caller’s live server permissions. Discord notifications contain organization and setup information only. A worker claims each delivery once. When Discord’s response is ambiguous or a worker exits mid-delivery, the delivery is marked failed with an unknown outcome. After confirming with the recipient, use the resend action. The owner alert channel provides a separate delivery destination for owner alerts.

## Representative onboarding

### Discord

1. Install PTD in the preapproved guild using the `bot` and `applications.commands` scopes. The onboarding message contains a guild-specific install link with bot permissions set to zero for role verification. Existing bot moderation features can require their separately configured permissions. Role verification adds no privileged intent and needs no bot permission to assign roles.
2. Sign in as a named representative with **Manage Server**. Run `/organization setup-discord slug:example-studio role:@Customer`. To map several roles for the same product, run `/organization customer-roles` with the `roles` option, using comma-separated role IDs from the guild. Any one mapped role can confirm that scope. Give each product its own lowercase slug. The default scope is `general`. PTD uses an exact product match.
3. Run `/organization test-verification slug:example-studio` and specify the same product if applicable. PTD checks that the mapped roles still exist and can fetch its own guild member. If this fails, check the installation, server ID, role IDs, and Discord availability. Role lookups use Discord’s single-member operation. [Discord Guild API reference](https://docs.discord.com/developers/resources/guild#get-guild-member)
4. To opt out of Discord checks, clear each mapped scope using `/organization customer-roles` with `clear:true confirm:true`. Role mapping changes expire older Discord evidence and requests so staff can request an updated check. The dashboard’s integration page separately enables or disables representative attestations and rotates or revokes store access.

A missing role on a member or an absent member produces `not_confirmed`. A deleted mapping, inaccessible guild, or Discord failure produces `unavailable`. A Discord role supports an ownership review according to the organization’s role assignment process. Staff should assess what that process establishes for the particular product.

### Store and manual verification

Sign in with Discord at `/program/integration/<slug>`. After activation, choose **Issue credential**, copy the one-time value to the store’s secret manager, then use the health endpoint from the backend. The credential expires after 90 days. Use **Rotate credential** before expiry and update the store backend immediately. Rotation invalidates the old credential as soon as the transaction commits. **Revoke credential** disconnects the store and invalidates outstanding store codes. After a lost credential or representative removal, obtain a new one through the same page.

To attest manually, ask the customer to share their manual-source code through the organization’s official support channel. Confirm entitlement through the approved organization process. Enter that code, the matching product slug, and the result on the organization integration page. PTD provides representatives with no case details, Discord customer IDs, or customer search. A representative may disable or re-enable manual verification there. Disabling it expires current attestations and invalidates outstanding manual requests.

## Store API v1

The API is hosted on the PTD website. Use HTTPS and `Authorization: Bearer <store credential>`. A credential carries the `verification:submit` capability for one organization. Existing Ban Database API keys are separate. Session-based administration and credential management live at `/program/integration/<slug>`; those pages require a PTD administrator or a designated representative.

| Method and path | Contract |
| --- | --- |
| `GET /api/v1/store/health` | Returns `organization` (slug), `scope`, `expiresAt`, and `lastUsedAt` (`null` until successful submission). |
| `POST /api/v1/store/results` | Accepts an uncompressed JSON object up to 2 KiB with exactly `code`, `product`, and `status` string fields. Returns `status`, `recordedAt`, and `freshUntil`. |

Timestamps are UTC Unix milliseconds. The product slug uses lowercase letters, digits, and hyphens, up to 48 characters. Valid store results are `verified`, `not_confirmed`, and `unavailable`.

The authenticated customer creates a code in the private report verification page after explicitly authorizing the selected organization, product, and source. They submit the code in a signed-in store flow where the store can confirm the customer’s current entitlement. The store returns only the result. Codes expire after 15 minutes or when consent or retention expires, whichever is earlier. Generating a new code replaces the previous one. New results require an open report with current consent. A successful submission consumes the code for new results. Retries with the same code, product, and result return the original timestamp while the code remains valid. A conflicting result receives HTTP 409. If an entitlement needs correction, ask authorized PTD staff to invalidate the result and open a new request.

A code is a transferable bearer secret. Instructions should tell customers to enter it themselves in the official store session or contact the authorized representative through official support. When an account linkage is disputed, PTD staff should check it through the approved manual review process.

```http
GET /api/v1/store/health HTTP/1.1
Host: ptd.example
Authorization: Bearer ptd_store_EXAMPLE
```

```http
POST /api/v1/store/results HTTP/1.1
Host: ptd.example
Authorization: Bearer ptd_store_EXAMPLE
Content-Type: application/json

{"code":"ptd_proof_EXAMPLE","product":"example-editor","status":"verified"}
```

Both placeholders above are intentionally invalid. Generate a dummy credential and customer code on a local fixture deployment for a working submission. See [the tested fixture adapter](../examples/store-fixture.js).

| HTTP status | Meaning |
| --- | --- |
| 200 | Health is available or the result was recorded or replayed. |
| 400 or 413 | Syntax, field validation, or body-size error. |
| 401 | Credential is absent, invalid, expired, revoked, or disabled. |
| 403 | HTTPS is required. |
| 404 | Unknown route or code unavailable for the authenticated organization, product, source, or current consent. |
| 409 | The same code previously recorded a different result. |
| 415 | Unsupported content type or encoding. |
| 429 | Limit exceeded. Honor `Retry-After`. |
| 503 | Service unavailable. Retry with the same authorized code while it is valid. |

Errors have the form `{"error":{"code":"invalid_input","message":"…"}}`. Health and submissions share a persistent organization budget of 120 calls per UTC hour. The application also limits anonymous traffic to 120 requests per IP and 3,000 requests globally per process per minute. Customer request creation, code generation, and Discord checks have independent hourly limits. Use additional edge limits at deployment scale.

Set a short network deadline, such as five seconds, and retry the same payload after a network failure with bounded backoff. Stop when the code expires or on a permanent error. A provider outage may be reported as `unavailable`, or the request may be left incomplete if the provider cannot connect. PTD makes no outbound store requests. Commercial providers can implement this contract with their own supported entitlements API.

### Contributing providers

Add a provider backend adapter that accepts a verification code from an authenticated store customer and checks the precise product scope inside the provider trust boundary. Keep any provider IDs and credentials in the provider environment. Map the provider’s current entitlement decision to the three API statuses and send the minimal result. Add a sanitized fixture for success, absent entitlement, upstream failure, and repeated submission. Do not make a specific storefront integration public until it has been tested against the provider’s supported API.

## Consent, access, and retention

### Staff review of reports

New Discord and website reports posted to the moderation channel include **Check customer status** and **Authorized customer affiliations**. Both open the staff-only program page. The buttons contain the report ID and expose no verification data. Report posting and acknowledgements run independently of verification. Reports have no structured organization or product fields, so reviewers use **Check customer status** to select the scope identified in the report. Staff can also open an eligible report at `/program/report-review`. [Discord message component reference](https://github.com/discord/discord-api-docs/blob/main/developers/components/reference.mdx)

- `/customer check case:42 organization:example-studio product:example-editor` checks the subject of report 42 against the selected active organization and product. Staff may specify `source:discord`, `source:store`, or `source:manual`. Current evidence is used when appropriate. A Discord role check runs only with current consent for that scope. Otherwise the command makes a scoped request and returns a link staff can share privately. Set `notify:true` to offer the request to the subject by private Discord message. Store and manual confirmations use the customer’s one-time code.
- `/customer affiliations case:42` shows relevant customer relationships already authorized for report 42. It reads only that case’s records and makes no provider calls. Results distinguish verified, authorized but awaiting evidence, expired, and revoked. An empty result means PTD has no relevant authorized relationships on that report.
- Both actions require membership in the existing PTD `staff` table and a matching open report. The service binds verification to the Discord subject when the report is posted. A changed subject or another report invalidates that access. Historical reports posted before the program was enabled have no verification link because the legacy report schema cannot distinguish a posted report from a Discord draft.

Results show the organization and tier, product, source, time, and evidence freshness. An unavailable provider or an unmatched role yields an inconclusive result. The review page and ephemeral slash responses keep results out of the public report message. To correct a result, invalidate it from the private review page and request a fresh check. Report review actions record the staff ID, report, scoped organization or product when applicable, timestamp, and minimal outcome.

### Retention

The case subject and authorized PTD staff see the result, source, product, timestamp, and freshness deadline. Evidence and consent are current for up to 24 hours. `expired` indicates stale evidence, stale consent, or a changed integration scope. Staff can invalidate a request to correct it. An invalidated previously verified result appears as `revoked`. Customers may withdraw consent and clear the result and any outstanding code, including after a case closes. Verification informs the ownership question within the existing human review. The feature never triggers an enforcement action.

PTD stores the report reference, organization, product, method, timestamps, and normalized result. Report verification also stores the original report subject ID to guard against reassignment. Short-lived codes and store credentials are stored as SHA-256 digests of random 256-bit values. Verification audit entries expire with their request. Report review audit entries use the same configurable retention window. Withdrawal clears the evidence and code immediately. The hourly retention job removes report records when the source report disappears or its subject changes, and clears expired codes and sessions. Administrators handling a validated deletion request can remove the report’s entry from `report_verification_cases`. Foreign keys remove the associated verification audit records. Apply the site’s backup retention and data-deletion procedures as well.

Organization and lifecycle audit rows retain designated business contacts, administrator IDs, reasons, and delivery state for accountability. Avoid putting customer details, credentials, or sensitive notes in reasons or public profiles. Review outdated business contacts and delivery records under PTD’s retention policy. For privacy-preserving operations, count `notifications` by state and failure, and `verification_audit` by action and UTC time window. Use those aggregate counts to monitor delivery failures, unavailable outcomes, and audit volume. PTD leadership should review privacy, partner approval, and retention policies before deployment.

## Local tests

Run `npm test` for validation, Discord command shape checks, and mocked Discord behavior. Set `PTD_TEST_DB_PORT` to a disposable local MySQL or MariaDB listener to run the database, OAuth-session, website, and store integration suite. It creates and drops a randomly named test database and applies the legacy schema and the program migration twice. A local DB user with CREATE and DROP privileges is required. Optionally set `PTD_TEST_DB_USER` and `PTD_TEST_DB_PASSWORD`. The suite uses synthetic customer and organization IDs, seeded website sessions, and mock Discord/store data.

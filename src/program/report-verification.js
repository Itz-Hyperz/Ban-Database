const { DAY, sources, choice, identifier, pageNumber, requireValue, digest } = require('./validation');

const sourceNames = { discord: 'Discord customer role', store: 'Store entitlement', manual: 'Representative attestation' };
const explanations = {
    verified: 'The source confirmed this organization and product scope.',
    not_confirmed: 'The source could not confirm this relationship.',
    unavailable: 'The provider or verification setup is unavailable. Try again or choose another approved source.',
    expired: 'This evidence is stale or its integration scope changed. Request a fresh check.',
    revoked: 'PTD staff invalidated previously confirmed evidence.',
    awaiting_consent: 'The reported user must authorize this organization, product, and source.',
    authorized: 'The reported user authorized the request. The selected source has yet to confirm ownership.',
    withdrawn: 'The customer withdrew authorization and cleared the result.',
    invalidated: 'PTD staff invalidated this verification request.'
};
const discordExplanations = {
    verified: 'The reported user has a mapped Discord role for this scope.',
    not_confirmed: 'No mapped Discord role was found for the reported user.',
    unavailable: 'Discord or the role mapping is currently unavailable.'
};

// Report commands and pages delegate case authorization, consent and provider checks to the shared service.
function reportVerification({ db, orgs, discord, settings, now, reportAccess, create, withRequest,
    view, state, limit, log, parseReportId, isDiscordId }) {
    function audit(query, id, actor, action, org, product, outcome) {
        const time = now();
        return query('INSERT INTO report_verification_audit (report_id, actor_id, action, organization_id, product, outcome, created_at, delete_after) ' +
            'VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [id, actor, action, org?.id ?? null, product, outcome, time, time + settings.retentionDays * DAY]);
    }

    async function linkReport(id) {
        id = parseReportId(id);
        const [report] = await db.query('SELECT userid FROM reports WHERE reportid = ? AND status = 0', [id]);
        if (!isDiscordId(report?.userid)) return;
        await db.query('INSERT INTO report_verification_cases (report_id, subject_id, created_at) ' +
            'SELECT reportid, userid, ? FROM reports WHERE reportid = ? AND BINARY userid = ? AND status = 0 ' +
            'ON DUPLICATE KEY UPDATE report_id = report_verification_cases.report_id', [now(), id, report.userid]);
    }

    async function reportOrganizationPage(id, actor, page = 1) {
        await reportAccess(db.query, id, actor, 'staff');
        const rows = await db.query('SELECT slug, name, tier FROM organizations WHERE status = ? ' +
            'ORDER BY name, slug LIMIT 11 OFFSET ?', ['active', (pageNumber(page) - 1) * 10]);
        return { rows: rows.slice(0, 10), page, more: rows.length > 10 };
    }

    async function reportRoleScopes(id, actor, slug) {
        await reportAccess(db.query, id, actor, 'staff');
        const org = await orgs.bySlug(db.query, slug);
        requireValue(org.status === 'active', 'Select an active affiliate or partner.', 409, 'organization_inactive');
        const scopes = await db.query('SELECT DISTINCT product FROM discord_roles WHERE organization_id = ? ORDER BY product LIMIT 20', [org.id]);
        return { org, scopes: scopes.map(row => row.product) };
    }

    async function sourceConfigured(org, source) {
        if (source === 'manual') return Boolean(org.manual_enabled);
        const [credential] = await db.query('SELECT 1 FROM store_credentials WHERE organization_id = ? AND expires_at > ?',
            [org.id, now()]);
        return Boolean(credential);
    }

    async function checkDiscordRole(report, actor, org, product) {
        const roles = org.guild_id ? await db.query('SELECT r.role_id FROM discord_roles r JOIN organizations o ON o.id = r.organization_id ' +
            'WHERE r.organization_id = ? AND r.product = ? AND o.status = ? AND o.access_version = ? AND o.discord_version = ? ORDER BY r.role_id',
        [org.id, product, 'active', org.access_version, org.discord_version]) : [];
        let status = 'unavailable';
        let checkedAt;
        let message = org.guild_id ? 'No Discord role is mapped for this organization and product scope.' :
            'This organization has no approved Discord server.';
        if (roles.length) {
            await limit('discord:' + digest(report.userid).toString('hex'), 10);
            status = await discord.verify(org.guild_id, roles.map(row => row.role_id), report.userid);
            checkedAt = now();
            message = discordExplanations[status];
        }
        return db.transaction(async query => {
            const currentOrg = await orgs.bySlug(query, org.slug, true);
            const currentReport = await reportAccess(query, report.id, actor, 'staff', true);
            requireValue(
                currentReport.userid === report.userid && currentOrg.id === org.id && currentOrg.status === 'active' &&
                currentOrg.access_version === org.access_version && currentOrg.discord_version === org.discord_version,
                'The report or Discord role mapping changed. Run the check again.', 409, 'request_inactive'
            );
            await audit(query, report.id, actor, 'customer_check', currentOrg, product, status);
            return { organization: currentOrg.slug, name: currentOrg.name, tier: currentOrg.tier,
                product, source: 'discord', status, message, checkedAt };
        });
    }

    async function requestLink(id, actor, requestId, notify) {
        const path = '/program/report-requests/' + id + '#request-' + requestId;
        if (!notify) return { path };
        const recipient = await db.transaction(async query => {
            const { org, record } = await withRequest(query, requestId, id);
            const report = await reportAccess(query, id, actor, 'staff', true);
            const current = state(record, org);
            if (current !== 'awaiting_consent' && !(current === 'authorized' && record.source !== 'discord')) return null;
            const [previous] = await query('SELECT action, created_at FROM verification_audit WHERE verification_id = ? ' +
                'AND action IN (?) ORDER BY id DESC LIMIT 1', [requestId, ['invite_started', 'invite_sent', 'invite_failed']]);
            if (previous && (previous.action !== 'invite_failed' || previous.created_at + 60000 > now())) return null;
            await log(query, requestId, 'staff', 'invite_started', actor);
            return report.userid;
        });
        if (!recipient) return { path, delivery: 'already_requested' };
        let delivery;
        try {
            await discord.notify('customer', recipient, 'PTD staff are asking if you want to share a customer verification result. ' +
                'Review the organization, product, and source before authorizing the request. ' + settings.origin + path);
            delivery = 'sent';
        } catch {
            delivery = 'failed';
        }
        await log(db.query, requestId, 'staff', 'invite_' + delivery, actor).catch(() => {
            console.error('[PTD Program] Could not record report verification invitation delivery.');
        });
        return { path, delivery };
    }

    async function reportCheck(id, actor, slug, product = 'general', selected = 'discord', notify = false) {
        id = parseReportId(id);
        const report = await reportAccess(db.query, id, actor, 'staff');
        identifier(slug);
        identifier(product, 'product slug');
        choice(selected, sources, 'verification source');
        await limit('report-staff:' + actor, 90);
        const org = await orgs.bySlug(db.query, slug);
        requireValue(org.status === 'active', 'Select an active affiliate or partner.', 409, 'organization_inactive');
        await limit('report-org:' + org.id, 120);
        if (selected === 'discord') return checkDiscordRole(report, actor, org, product);

        const existing = await db.query('SELECT * FROM verifications WHERE report_id = ? AND organization_id = ? AND product = ? ' +
            'AND delete_after > ? AND state IN (?) AND source = ? ORDER BY created_at DESC, id LIMIT 30',
        [id, org.id, product, now(), ['awaiting_consent', 'authorized', 'completed'], selected]);
        const current = record => state(record, org);
        let record = existing.find(row => current(row) === 'verified') ||
            existing.find(row => current(row) === 'not_confirmed') ||
            existing.find(row => ['authorized', 'awaiting_consent'].includes(current(row)));
        if (!record && await sourceConfigured(org, selected)) {
            record = { id: await create(id, actor, slug, product, selected) };
        }
        const outcome = await db.transaction(async query => {
            const live = record ? await withRequest(query, record.id, id) : null;
            const currentCase = await reportAccess(query, id, actor, 'staff', true);
            requireValue(currentCase.userid === report.userid, 'The report subject changed.', 409, 'request_inactive');
            const result = live ? view(live.record, live.org) : {
                organization: org.slug, name: org.name, tier: org.tier, product, source: selected, status: 'unavailable'
            };
            await audit(query, id, actor, 'customer_check', org, product, result.status);
            return result;
        });
        if (outcome.status === 'awaiting_consent' || outcome.status === 'authorized' && outcome.source !== 'discord') {
            return { ...outcome, ...await requestLink(id, actor, outcome.id, notify === true) };
        }
        return outcome;
    }

    async function reportAffiliations(id, actor, pageValue) {
        id = parseReportId(id);
        await reportAccess(db.query, id, actor, 'staff');
        await limit('report-staff:' + actor, 90);
        const page = pageNumber(pageValue);
        return db.transaction(async query => {
            await reportAccess(query, id, actor, 'staff', true);
            const time = now();
            const candidates = await query('SELECT v.*, o.slug, o.name, o.tier, o.status AS organization_status, ' +
                'o.access_version AS current_access, o.discord_version AS current_discord, o.manual_enabled, o.manual_version AS current_manual ' +
                'FROM verifications v JOIN organizations o ON o.id = v.organization_id ' +
                'WHERE v.report_id = ? AND v.delete_after > ? AND v.consent_at IS NOT NULL AND (' +
                '(v.outcome = ? AND v.state IN (?)) OR (v.state = ? AND v.consent_at > ? AND o.status = ? ' +
                'AND o.access_version = v.access_version AND (v.source <> ? OR o.discord_version = v.discord_version) ' +
                'AND (v.source <> ? OR (o.manual_enabled AND o.manual_version = v.manual_version)))) ' +
                'ORDER BY v.created_at DESC, v.id LIMIT 9 OFFSET ?',
            [id, time, 'verified', ['completed', 'invalidated'], 'authorized', time - DAY, 'active', 'discord', 'manual', (page - 1) * 8]);
            const rows = candidates.slice(0, 8).map(row => view(row, {
                slug: row.slug, name: row.name, tier: row.tier, status: row.organization_status,
                access_version: row.current_access, discord_version: row.current_discord,
                manual_enabled: row.manual_enabled, manual_version: row.current_manual
            }));
            await audit(query, id, actor, 'affiliations', null, null, rows.length ? 'available' : 'empty');
            for (const row of rows) {
                await log(query, row.id, 'staff', 'affiliation_viewed', actor);
            }
            return { rows, page, more: candidates.length > 8 };
        });
    }

    return { linkReport, reportOrganizationPage, reportRoleScopes, reportCheck, reportAffiliations,
        requireStaffReport: (id, actor) => reportAccess(db.query, id, actor, 'staff') };
}

module.exports = { reportVerification, sourceNames, explanations };

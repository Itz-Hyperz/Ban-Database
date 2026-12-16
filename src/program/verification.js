const { randomUUID } = require('node:crypto');
const { reportVerification } = require('./report-verification');
const {
    HOUR, DAY, sources, choice, identifier, requireValue, pageNumber, token, tokenDigest, digest, isDiscordId
} = require('./validation');

const CHALLENGE_LIFETIME = 15 * 60000;
const CHALLENGE_PREFIX = 'ptd_proof_';
const CREDENTIAL_PREFIX = 'ptd_store_';
const outcomes = ['verified', 'not_confirmed', 'unavailable'];
const idPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function caseId(value) {
    const id = Number(value);
    requireValue((Number.isInteger(value) || typeof value === 'string' && value === String(id)) &&
        Number.isInteger(id) && id > 0 && id <= 2147483647, 'Enter a valid case ID.');
    return id;
}

function caseScope(value) {
    if (value && typeof value === 'object') {
        requireValue(value.kind === 'report', 'Choose a valid case type.');
        return { id: caseId(value.id), column: 'report_id', kind: 'report' };
    }
    return { id: caseId(value), column: 'appeal_id', kind: 'appeal' };
}

function verification(db, orgs, discord, settings, now = Date.now) {
    async function limit(bucket, max) {
        const window = Math.floor(now() / HOUR) * HOUR;
        const allowed = await db.transaction(async query => {
            // Acquire the write lock in one statement. Inserting with IGNORE before an
            // UPDATE could deadlock when concurrent requests tried upgrading shared locks.
            await query('INSERT INTO program_limits (bucket, window_start, hits) VALUES (?, ?, 1) ' +
                'ON DUPLICATE KEY UPDATE hits = LEAST(hits + 1, ?)', [bucket, window, max + 1]);
            const [entry] = await query('SELECT hits FROM program_limits WHERE bucket = ? AND window_start = ?', [bucket, window]);
            return entry.hits <= max;
        });
        requireValue(allowed, 'Verification usage limit reached. Try again next hour.', 429, 'rate_limited');
    }

    async function log(query, id, actor, action, actorId = null) {
        await query('INSERT INTO verification_audit (verification_id, actor, actor_id, action, created_at) VALUES (?, ?, ?, ?, ?)',
            [id, actor, actor === 'customer' ? null : actorId, action, now()]);
    }

    async function findCase(query, scope, lock = false) {
        const [record] = await query((scope.kind === 'report'
            ? 'SELECT r.userid, r.status, c.subject_id FROM reports r JOIN report_verification_cases c ' +
                'ON c.report_id = r.reportid WHERE r.reportid = ?'
            : 'SELECT userid, status FROM appeals WHERE appealid = ?') + (lock ? ' LOCK IN SHARE MODE' : ''), [scope.id]);
        if (!record || scope.kind === 'report' && (!isDiscordId(record.userid) || record.userid !== record.subject_id)) return;
        return { ...scope, ...record };
    }

    async function caseAccess(query, caseRef, actor, audience, lock = false) {
        requireValue(isDiscordId(actor), 'Sign in with an authorized Discord account.', 401, 'login_required');
        const scope = caseScope(caseRef);
        if (audience === 'staff') {
            requireValue(await orgs.staff(actor, query, scope.kind === 'appeal'),
                'Only PTD moderation staff can access review requests.', 403, 'forbidden');
        }
        const record = await findCase(query, scope, lock);
        requireValue(record && (audience === 'staff' || record.userid === actor), 'Case is unavailable.', 404, 'not_found');
        requireValue(scope.kind !== 'report' || audience !== 'staff' || record.status === 0,
            'Staff verification requires an open report.', 409, 'report_closed');
        return record;
    }

    function validScope(record, org) {
        return org.status === 'active' && org.access_version === record.access_version &&
            (record.source !== 'discord' || org.discord_version === record.discord_version) &&
            (record.source !== 'manual' || Boolean(org.manual_enabled) && org.manual_version === record.manual_version);
    }

    function state(record, org) {
        if (record.state === 'withdrawn') return 'withdrawn';
        if (record.state === 'invalidated') return record.outcome === 'verified' ? 'revoked' : 'invalidated';
        if (!validScope(record, org) || (record.state === 'completed' && record.fresh_until <= now()) ||
            (record.state === 'authorized' && record.consent_at + DAY <= now()) ||
            (record.state === 'awaiting_consent' && record.created_at + DAY <= now())) return 'expired';
        return record.state === 'completed' ? record.outcome : record.state;
    }

    function view(record, org) {
        return {
            id: record.id, organization: org.slug, name: org.name, tier: org.tier, product: record.product, source: record.source,
            status: state(record, org), requestedAt: record.created_at, verifiedAt: record.verified_at, freshUntil: record.fresh_until
        };
    }

    async function requests(caseRef, actor, audience, pageValue) {
        choice(audience, ['staff', 'customer'], 'audience');
        const page = pageNumber(pageValue);
        await caseAccess(db.query, caseRef, actor, audience);
        await limit('view:' + digest(actor).toString('hex'), 180);
        return db.transaction(async query => {
            const review = await caseAccess(query, caseRef, actor, audience);
            const records = await query('SELECT v.*, o.slug, o.name, o.tier, o.status AS organization_status, ' +
                'o.access_version AS current_access, o.discord_version AS current_discord, ' +
                'o.manual_enabled, o.manual_version AS current_manual ' +
                'FROM verifications v JOIN organizations o ON o.id = v.organization_id ' +
                'WHERE v.' + review.column + ' = ? AND v.delete_after > ? ORDER BY v.created_at DESC, v.id LIMIT 21 OFFSET ?',
            [review.id, now(), (page - 1) * 20]);
            for (const record of records.slice(0, 20)) await log(query, record.id, audience, 'viewed', actor);
            return {
                appeal: { id: review.id, kind: review.kind, open: review.status === 0 },
                rows: records.slice(0, 20).map(record => view(record, {
                    slug: record.slug, name: record.name, tier: record.tier, status: record.organization_status,
                    access_version: record.current_access, discord_version: record.current_discord,
                    manual_enabled: record.manual_enabled, manual_version: record.current_manual
                })),
                page, more: records.length > 20
            };
        });
    }

    async function create(caseRef, actor, audience, slug, product, source) {
        choice(audience, ['staff', 'customer'], 'audience');
        product = identifier(product || 'general', 'product slug');
        choice(source, sources, 'verification source');
        const review = await caseAccess(db.query, caseRef, actor, audience);
        requireValue(review.kind !== 'report' || audience === 'staff', 'Report requests must be opened by PTD staff.', 403, 'forbidden');
        await limit('create:' + digest(review.userid).toString('hex'), 12);
        return db.transaction(async query => {
            const org = await orgs.bySlug(query, slug, true);
            const current = await caseAccess(query, caseRef, actor, audience, true);
            requireValue(current.userid === review.userid && current.status === 0, 'Verification requests require an open case.', 409, 'appeal_closed');
            requireValue(org.status === 'active', 'This organization is unavailable for verification.', 409, 'organization_inactive');
            requireValue(source !== 'manual' || org.manual_enabled, 'Representative verification is disabled for this organization.',
                409, 'integration_disabled');
            const time = now();
            const [existing] = await query('SELECT id FROM verifications WHERE ' + review.column + ' = ? AND organization_id = ? ' +
                'AND product = ? AND source = ? AND delete_after > ? AND access_version = ? ' +
                'AND (source <> ? OR discord_version = ?) AND (source <> ? OR manual_version = ?) ' +
                'AND ((state = ? AND created_at > ?) OR (state = ? AND consent_at > ?) OR ' +
                '(state = ? AND outcome <> ? AND fresh_until > ?)) ORDER BY created_at DESC, id LIMIT 1',
            [review.id, org.id, product, source, time, org.access_version, 'discord', org.discord_version,
                'manual', org.manual_version, 'awaiting_consent', time - DAY, 'authorized', time - DAY,
                'completed', 'unavailable', time]);
            if (existing) return existing.id;
            const id = randomUUID();
            await query('INSERT INTO verifications (id, ' + review.column + ', organization_id, product, source, state, ' +
                'access_version, discord_version, manual_version, created_at, delete_after) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [id, review.id, org.id, product, source, 'awaiting_consent',
                org.access_version, org.discord_version, org.manual_version, time, time + settings.retentionDays * DAY]);
            await log(query, id, audience, 'created', actor);
            return id;
        });
    }

    async function lookup(query, id, lock = false) {
        requireValue(typeof id === 'string' && idPattern.test(id), 'Enter a valid verification request ID.');
        const [row] = await query('SELECT * FROM verifications WHERE id = ? AND delete_after > ?' +
            (lock ? ' FOR UPDATE' : ''), [id, now()]);
        requireValue(row, 'Verification request not found.', 404, 'not_found');
        return row;
    }

    async function withRequest(query, id, caseRef) {
        // Lifecycle, credentials and results serialize on the organization before locking the request.
        const initial = await lookup(query, id);
        const scope = caseScope(caseRef);
        requireValue(initial[scope.column] === scope.id, 'Verification request not found.', 404, 'not_found');
        const [org] = await query('SELECT * FROM organizations WHERE id = ? FOR UPDATE', [initial.organization_id]);
        return { org, record: await lookup(query, id, true) };
    }

    async function customerAction(caseRef, actor, id, action) {
        choice(action, ['consent', 'withdraw', 'code'], 'customer action');
        await caseAccess(db.query, caseRef, actor, 'customer');
        if (action === 'code') await limit('code:' + digest(actor).toString('hex'), 12);
        return db.transaction(async query => {
            const { org, record } = await withRequest(query, id, caseRef);
            const review = await caseAccess(query, caseRef, actor, 'customer', true);
            if (action === 'withdraw') {
                if (record.state === 'withdrawn') return;
                await query('UPDATE verifications SET state = ?, outcome = NULL, consent_at = NULL, verified_at = NULL, ' +
                    'fresh_until = NULL, challenge = NULL, challenge_until = NULL WHERE id = ?', ['withdrawn', id]);
                await log(query, id, 'customer', 'withdrawn');
                return;
            }
            requireValue(review.status === 0, 'This case is closed.', 409, 'appeal_closed');
            const current = state(record, org);
            if (action === 'consent') {
                if (current === 'authorized') return;
                requireValue(current === 'awaiting_consent', 'This request is no longer awaiting consent.', 409, 'request_inactive');
                await query('UPDATE verifications SET state = ?, consent_at = ? WHERE id = ?', ['authorized', now(), id]);
                await log(query, id, 'customer', 'consented');
                return;
            }
            requireValue(current === 'authorized' && record.source !== 'discord',
                'This request cannot issue a verification code.', 409, 'request_inactive');
            if (record.source === 'store') {
                const [key] = await query('SELECT 1 FROM store_credentials WHERE organization_id = ? AND expires_at > ?',
                    [org.id, now()]);
                requireValue(key, 'The organization has no active store integration.', 409, 'integration_disabled');
            }
            const code = token(CHALLENGE_PREFIX);
            const expiresAt = Math.min(now() + CHALLENGE_LIFETIME, record.consent_at + DAY, record.delete_after);
            await query('UPDATE verifications SET challenge = ?, challenge_until = ? WHERE id = ?',
                [tokenDigest(code, CHALLENGE_PREFIX), expiresAt, id]);
            await log(query, id, 'customer', 'code_issued');
            return { code, expiresAt, organization: org.slug, name: org.name, product: record.product, source: record.source };
        });
    }

    async function complete(query, record, outcome, actor, actorId) {
        const verifiedAt = now();
        const freshUntil = Math.min(verifiedAt + DAY, record.delete_after);
        await query('UPDATE verifications SET state = ?, outcome = ?, verified_at = ?, fresh_until = ? WHERE id = ?',
            ['completed', outcome, verifiedAt, freshUntil, record.id]);
        await log(query, record.id, actor, outcome, actorId);
        return { ...record, state: 'completed', outcome, verified_at: verifiedAt, fresh_until: freshUntil };
    }

    function canCheckDiscord(record, org) {
        return record.source === 'discord' && validScope(record, org) && record.consent_at &&
            record.consent_at + DAY > now() && (record.state === 'authorized' ||
                record.report_id && record.state === 'completed' && record.outcome === 'unavailable');
    }

    async function discordCheck(caseRef, actor, id) {
        const caseData = await caseAccess(db.query, caseRef, actor, 'staff');
        await limit('discord:' + digest(caseData.userid).toString('hex'), 10);
        const { org, record, roles } = await db.transaction(async query => {
            const data = await withRequest(query, id, caseRef);
            const { org, record } = data;
            const review = await caseAccess(query, caseRef, actor, 'staff', true);
            requireValue(review.status === 0 && review.userid === caseData.userid && isDiscordId(review.userid) && canCheckDiscord(record, org),
                'This Discord request requires current customer consent on an open case.', 409, 'request_inactive');
            data.roles = await query('SELECT role_id FROM discord_roles WHERE organization_id = ? AND product = ?',
                [org.id, record.product]);
            await log(query, id, 'staff', 'discord_checked', actor);
            return data;
        });
        const outcome = await discord.verify(org.guild_id, roles.map(row => row.role_id), caseData.userid);
        return db.transaction(async query => {
            const current = await withRequest(query, id, caseRef);
            const review = await caseAccess(query, caseRef, actor, 'staff', true);
            requireValue(review.status === 0 && review.userid === caseData.userid && canCheckDiscord(current.record, current.org) &&
                current.record.verified_at === record.verified_at,
                'The request changed while Discord was responding.', 409, 'request_inactive');
            const saved = await complete(query, record, outcome, 'staff', actor);
            return view(saved, current.org);
        });
    }

    async function invalidate(caseRef, actor, id, confirm) {
        requireValue(confirm === true, 'Confirm invalidation before correcting this result.');
        await caseAccess(db.query, caseRef, actor, 'staff');
        return db.transaction(async query => {
            const { record } = await withRequest(query, id, caseRef);
            await caseAccess(query, caseRef, actor, 'staff');
            if (['withdrawn', 'invalidated'].includes(record.state)) return;
            await query('UPDATE verifications SET state = ?, challenge = NULL, challenge_until = NULL WHERE id = ?',
                ['invalidated', id]);
            await log(query, id, 'staff', 'invalidated', actor);
        });
    }

    async function authenticate(query, hash, orgId) {
        const [key] = await query('SELECT k.organization_id, k.expires_at, k.last_used_at, o.slug, o.status ' +
            'FROM store_credentials k JOIN organizations o ON o.id = k.organization_id WHERE k.digest = ?', [hash]);
        requireValue(key && key.expires_at > now() && key.status === 'active' && (!orgId || key.organization_id === orgId),
            'Invalid or expired store credential.', 401, 'invalid_credential');
        return key;
    }

    async function storeHealth(presented) {
        const hash = tokenDigest(presented, CREDENTIAL_PREFIX, 401);
        const key = await authenticate(db.query, hash);
        await limit('store:' + key.organization_id, 120);
        const current = await authenticate(db.query, hash, key.organization_id);
        return { organization: current.slug, scope: 'verification:submit', expiresAt: current.expires_at,
            lastUsedAt: current.last_used_at };
    }

    async function submitCode(code, product, outcome, source, authorization) {
        const hash = tokenDigest(code, CHALLENGE_PREFIX);
        const actor = source === 'store' ? null : authorization.actor;
        return db.transaction(async query => {
            const org = source === 'manual' ? await orgs.bySlug(query, authorization.slug, true) :
                (await query('SELECT * FROM organizations WHERE id = ? FOR UPDATE', [authorization.organizationId]))[0];
            if (source === 'manual') {
                requireValue(await orgs.representative(query, org, actor) && org.status === 'active' && org.manual_enabled,
                    'Only an authorized representative of an active organization can attest.', 403, 'forbidden');
            } else {
                await authenticate(query, authorization.credentialHash, org.id);
            }
            const [record] = await query('SELECT * FROM verifications WHERE challenge = ? AND organization_id = ? AND source = ? ' +
                'AND product = ? AND challenge_until > ? AND delete_after > ? FOR UPDATE',
            [hash, org.id, source, product, now(), now()]);
            requireValue(record && validScope(record, org) && ['authorized', 'completed'].includes(record.state),
                'Verification code is unavailable for this organization, product, and source.', 404, 'code_unavailable');
            const review = await findCase(query, caseScope(record.report_id === null ? record.appeal_id :
                { kind: 'report', id: record.report_id }), true);
            requireValue(review, 'Verification case is unavailable.', 404, 'code_unavailable');
            if (record.state === 'completed') {
                requireValue(record.outcome === outcome, 'This code already recorded a different result.', 409, 'result_conflict');
                return { status: outcome, recordedAt: record.verified_at, freshUntil: record.fresh_until };
            }
            requireValue(review.status === 0 && state(record, org) === 'authorized',
                'Verification code is no longer available.', 404, 'code_unavailable');
            const saved = await complete(query, record, outcome, source === 'store' ? 'store' : 'representative', actor);
            if (source === 'store') await query('UPDATE store_credentials SET last_used_at = ? WHERE organization_id = ?', [now(), org.id]);
            return { status: outcome, recordedAt: saved.verified_at, freshUntil: saved.fresh_until };
        });
    }

    async function submitStore(presented, { code, product, status }) {
        const credentialHash = tokenDigest(presented, CREDENTIAL_PREFIX, 401);
        const key = await authenticate(db.query, credentialHash);
        await limit('store:' + key.organization_id, 120);
        return submitCode(code, identifier(product, 'product slug'), choice(status, outcomes, 'result'), 'store',
            { credentialHash, organizationId: key.organization_id });
    }

    async function attest(actor, slug, code, product, status) {
        const org = await orgs.bySlug(db.query, slug);
        requireValue(await orgs.representative(db.query, org, actor), 'Organization representative access is required.', 403, 'forbidden');
        await limit('manual:' + org.id, 30);
        return submitCode(code, identifier(product, 'product slug'), choice(status, ['verified', 'not_confirmed'], 'result'),
            'manual', { actor, slug });
    }

    async function prune() {
        const time = now();
        await db.query('DELETE FROM verifications WHERE delete_after <= ? OR (appeal_id IS NOT NULL AND NOT EXISTS ' +
            '(SELECT 1 FROM appeals WHERE appeals.appealid = verifications.appeal_id)) LIMIT 1000', [time]);
        await db.query('DELETE FROM report_verification_audit WHERE delete_after <= ? LIMIT 1000', [time]);
        await db.query('DELETE FROM report_verification_cases WHERE NOT EXISTS ' +
            '(SELECT 1 FROM reports r WHERE r.reportid = report_verification_cases.report_id ' +
            'AND BINARY r.userid = report_verification_cases.subject_id) OR (' +
            'NOT EXISTS (SELECT 1 FROM reports r WHERE r.reportid = report_verification_cases.report_id AND r.status = 0) ' +
            'AND NOT EXISTS (SELECT 1 FROM verifications v WHERE v.report_id = report_verification_cases.report_id) ' +
            'AND NOT EXISTS (SELECT 1 FROM report_verification_audit a WHERE a.report_id = report_verification_cases.report_id)) LIMIT 1000');
        await db.query('UPDATE verifications SET challenge = NULL, challenge_until = NULL WHERE challenge_until <= ? LIMIT 1000', [time]);
        await db.query('DELETE FROM program_limits WHERE window_start < ? LIMIT 1000', [time - 2 * HOUR]);
        await db.query('DELETE FROM web_sessions WHERE expires_at <= ? LIMIT 1000', [time]);
    }

    return { requests, create, customerAction, discordCheck, invalidate, storeHealth, submitStore, attest, prune,
        ...reportVerification({ db, orgs, discord, settings, now, caseAccess, create, discordCheck, withRequest,
            view, state, limit, log, canCheckDiscord, caseId, isDiscordId }) };
}

module.exports = verification;

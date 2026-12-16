const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { randomBytes } = require('node:crypto');
const { promisify } = require('node:util');
const mysql = require('mysql');
const express = require('express');
const passport = require('passport');
const dashboard = require('../src/dashboard/routing');
const createDb = require('../src/program/database');
const organizations = require('../src/program/organizations');
const verification = require('../src/program/verification');
const { notifications } = require('../src/program/notifications');
const { readSettings } = require('../src/program');
const { DAY, HOUR } = require('../src/program/validation');
const { programHttp } = require('../src/program/http');
const { website } = require('../src/program/web');
const { tables } = require('../src/program/schema');
const migrate = require('../migrations/migrate-affiliate-partner-program');
const { submitFixture } = require('../examples/store-fixture');

const ids = {
    owner: '200000000000000101', staff: '200000000000000102', rep: '200000000000000103',
    otherRep: '200000000000000104', customer: '200000000000000105', stranger: '200000000000000106',
    guild: '200000000000000107', role: '200000000000000108', bot: '200000000000000109',
    role2: '200000000000000110', alerts: '200000000000000111', reported: '200000000000000112'
};
const config = {
    ...require('../config'), botOwners: [ids.owner],
    website: { ...require('../config').website, domain: 'https://ptd.example', oauthId: ids.bot, oauthToken: 'dummy' }
};
const settings = readSettings(config, {
    PTD_PROGRAM_ENABLED: '1',
    PTD_PROGRAM_SUPPORT_URL: 'https://ptd.example/support', PTD_PROGRAM_OWNER_CHANNEL: ids.alerts,
    PTD_PROGRAM_RETENTION_DAYS: '2'
});

const profile = {
    slug: 'example-studio', tier: 'affiliate', name: 'Example Studio 🎮', guild: ids.guild, representatives: ids.rep,
    website: 'https://studio.example', logo: 'https://images.example/studio.svg',
    description: 'Game tools & <testing>', listed: true
};
const other = {
    ...profile, slug: 'other-studio', name: 'Other Studio', guild: '', representatives: ids.otherRep,
    website: 'https://other.example', logo: ''
};
const approvedContext = { guildId: ids.guild, manageGuild: true };
const owner = ids.owner;
const definition = file => readFileSync(resolve(__dirname, '..', file), 'utf8');

test('program end-to-end with MySQL-compatible database, Discord stubs, and synthetic store and customer data', {
    skip: process.env.PTD_TEST_DB_PORT ? false : 'Configure PTD_TEST_DB_PORT to run the database and web integration suite.'
}, async t => {
    const database = 'ptd_test_' + randomBytes(8).toString('hex');
    const draftDatabase = database + '_draft';
    const sql = {
        host: '127.0.0.1', port: Number(process.env.PTD_TEST_DB_PORT), user: process.env.PTD_TEST_DB_USER || 'root',
        password: process.env.PTD_TEST_DB_PASSWORD || '', charset: 'UTF8MB4_UNICODE_CI'
    };
    const root = mysql.createPool({ ...sql, multipleStatements: true });
    const pool = mysql.createPool({ ...sql, database, connectionLimit: 8 });
    const migrationConnection = mysql.createConnection({ ...sql, database });
    const draftConnection = mysql.createConnection({ ...sql, database: draftDatabase });
    const migrateQuery = promisify(migrationConnection.query).bind(migrationConnection);
    const draftQuery = promisify(draftConnection.query).bind(draftConnection);
    const rootDb = createDb(root);
    const db = createDb(pool);
    let server;
    t.after(async () => {
        if (server) {
            server.closeAllConnections?.();
            await new Promise(resolve => server.close(resolve));
        }
        await new Promise(resolve => pool.end(resolve));
        await promisify(migrationConnection.end).call(migrationConnection);
        await promisify(draftConnection.end).call(draftConnection);
        await rootDb.query('DROP DATABASE IF EXISTS ??', [draftDatabase]);
        await rootDb.query('DROP DATABASE IF EXISTS ??', [database]);
        await new Promise(resolve => root.end(resolve));
    });
    await rootDb.query(definition('install.sql').replace(/\bbandb\b/g, database));
    await db.query('INSERT INTO staff (userid) VALUES (?)', [ids.staff]);
    await db.query('INSERT INTO appeals (userid, reason, status) VALUES (?, ?, 0)', [ids.customer, 'Fixture appeal']);
    await db.query('INSERT INTO bannedusers (userid, active) VALUES (?, TRUE)', [ids.customer]);
    await t.test('migration refuses table collisions, resumes a partial install and preserves draft rows on rename', async () => {
        await db.query('CREATE TABLE notifications (id INT PRIMARY KEY)');
        await db.query('INSERT INTO notifications VALUES (17)');
        await assert.rejects(migrate(migrateQuery), /conflicting tables: notifications/);
        assert.deepEqual(await db.query('SHOW TABLES LIKE ?', ['organizations']), []);
        assert.equal((await db.query('SELECT id FROM notifications'))[0].id, 17);
        await db.query('DROP TABLE notifications');
        const ddl = definition('migrations/001-affiliate-partner-program.sql');
        await migrateQuery(ddl.split(';')[0]);
        await migrate(migrateQuery);
        await migrate(migrateQuery);
        assert.equal((await db.query('SELECT COUNT(*) AS count FROM bannedusers'))[0].count, 1);
        assert.equal((await db.query('SELECT reason FROM appeals WHERE appealid = 1'))[0].reason, 'Fixture appeal');

        await rootDb.query(definition('install.sql').replace(/\bbandb\b/g, draftDatabase));
        const tablePattern = new RegExp('\\b(' + tables.join('|') + ')\\b', 'g');
        const earlyDraft = ddl.replace(tablePattern, 'ptd_$1').replaceAll(" COMMENT='affiliate-partner-program/001'", '');
        await rootDb.query('USE ??; ' + earlyDraft, [draftDatabase]);
        const parent = await draftQuery('INSERT INTO ptd_organizations ' +
            '(slug, name, tier, website, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        ['early-draft', 'Early draft organization', 'partner', 'https://example.test', 'Fixture', 1, 1]);
        await draftQuery('INSERT INTO ptd_representatives VALUES (?, ?)', [parent.insertId, ids.rep]);
        const oldVerification = 'e56c8e96-5bd4-4d32-a4ce-09e4f278399b';
        await draftQuery('INSERT INTO ptd_verifications (id, appeal_id, organization_id, product, source, state, access_version, ' +
            'discord_version, manual_version, created_at, delete_after) VALUES (?, 1, ?, ?, ?, ?, 1, 1, 1, 1, 2)',
        [oldVerification, parent.insertId, 'general', 'manual', 'awaiting_consent']);
        await assert.rejects(migrate(draftQuery), /Draft tables detected/);
        await draftQuery('ALTER TABLE ptd_discord_roles ADD COLUMN fixture_only INT');
        await assert.rejects(migrate(draftQuery, { renameDraft: true }), /Draft table does not match/);
        await draftQuery('ALTER TABLE ptd_discord_roles DROP COLUMN fixture_only');
        await migrate(draftQuery, { renameDraft: true });
        await migrate(draftQuery, { renameDraft: true });
        const remaining = await draftQuery('SELECT o.slug, r.user_id FROM organizations o JOIN representatives r ON r.organization_id = o.id');
        assert.deepEqual(remaining.map(row => ({ ...row })), [{ slug: 'early-draft', user_id: ids.rep }]);
        const [preserved] = await draftQuery('SELECT appeal_id, report_id, state FROM verifications WHERE id = ?', [oldVerification]);
        assert.deepEqual({ ...preserved }, { appeal_id: 1, report_id: null, state: 'awaiting_consent' });
        assert.equal((await draftQuery('SHOW TABLES LIKE ?', ['ptd\\_%'])).length, 0);
        await assert.rejects(draftQuery('INSERT INTO representatives VALUES (?, ?)', [parent.insertId + 1, ids.rep]),
            { code: 'ER_NO_REFERENCED_ROW_2' });
    });

    await t.test('program rejects an unsupported MySQL escaping mode', async () => {
        const unsafe = mysql.createPool({ ...sql, database, connectionLimit: 1 });
        try {
            await promisify(unsafe.query).call(unsafe, "SET SESSION sql_mode = 'NO_BACKSLASH_ESCAPES'");
            await assert.rejects(createDb(unsafe).query('SELECT ?', ['test']), /requires NO_BACKSLASH_ESCAPES to be disabled/);
        } finally {
            await promisify(unsafe.end).call(unsafe);
        }
    });

    const deliveries = [];
    const discordLookups = [];
    let dmBlocked = true;
    let time = Date.now();
    let verifyResult = 'verified';
    let beforeDiscordResult = async () => {};
    const now = () => time;
    const guildRoles = new Map([[ids.role, { id: ids.role, name: 'Customer' }], [ids.role2, { id: ids.role2, name: 'Editor customer' }]]);
    const discord = {
        guildDetails: guild => ({ installed: guild === ids.guild, name: guild === ids.guild ? 'Example Studio Discord' : undefined }),
        roleOptions: async guild => guild === ids.guild ? [...guildRoles.values()] : null,
        health: async (guild, roles) => {
            const ok = guild === ids.guild && roles.length > 0 && roles.every(role => [ids.role, ids.role2].includes(role));
            return { ok, message: ok ? 'Discord ready' : 'Discord role unavailable' };
        },
        verify: async (guild, roles, user) => {
            assert.equal(guild, ids.guild);
            assert.ok([ids.customer, ids.reported].includes(user));
            assert.ok(roles.length && roles.every(role => guildRoles.has(role)));
            discordLookups.push({ guild, roles, user });
            await beforeDiscordResult();
            return verifyResult;
        },
        notify: async (audience, recipient, message) => {
            if (recipient === ids.rep && dmBlocked) throw Object.assign(new Error('DM fixture blocked'), { code: 50007 });
            deliveries.push({ audience, recipient, message });
        }
    };
    const orgs = organizations(db, discord, settings, config.botOwners, now);
    const checks = verification(db, orgs, discord, settings, now);
    const { insertId: seedReport } = await db.query(
        'INSERT INTO reports (status, userid, reportedby, reason) VALUES (0, ?, ?, ?)',
        [ids.customer, ids.reported, 'Synthetic ownership report']);
    await checks.linkReport(seedReport);
    const outbox = notifications(db, orgs, discord, settings, config.botOwners, () => ids.bot, now);
    const app = express();
    const program = { settings, orgs, checks, discord, outbox };
    program.pages = website(config, program);
    app.use(programHttp(program));
    const previousProgramFlag = process.env.PTD_PROGRAM_ENABLED;
    process.env.PTD_PROGRAM_ENABLED = '1';
    try {
        await dashboard({ config, program, user: { avatarURL: () => '' } }, pool, app);
    } finally {
        if (previousProgramFlag === undefined) delete process.env.PTD_PROGRAM_ENABLED;
        else process.env.PTD_PROGRAM_ENABLED = previousProgramFlag;
    }
    const strategy = passport._strategy('discord');
    t.mock.method(strategy._oauth2, 'getOAuthAccessToken', (code, params, done) => {
        assert.ok(Object.values(ids).includes(code));
        done(null, code, 'fixture-refresh-token', {});
    });
    t.mock.method(strategy, 'userProfile', (id, done) => done(null, { id }));
    server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const request = (path, options = {}) => fetch(origin + path, {
        ...options, headers: { ...(path.startsWith('/api/v1/') ? { 'X-Forwarded-Proto': 'https' } : {}), ...options.headers },
        redirect: 'manual'
    });
    const get = (path, token) => request(path, { headers: { Authorization: 'Bearer ' + token } });
    const storeResult = (token, body) => request('/api/v1/store/results', {
        method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
    });
    async function signedSession(actor, formPath) {
        const response = await request('/auth/discord/callback?code=' + actor);
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('location'), '/');
        const cookie = response.headers.get('set-cookie').split(';')[0];
        assert.match(cookie, /^connect\.sid=/);
        const result = { cookie };
        if (formPath) {
            const form = await request(formPath, { headers: { Cookie: cookie } });
            assert.equal(form.status, 200);
            result.csrf = (await form.text()).match(/name="_csrf" value="([a-f0-9]{64})"/)[1];
        }
        return result;
    }
    async function proof(source, product = 'general') {
        const id = await checks.create(seedReport, ids.staff, profile.slug, product, source);
        await checks.customerAction(seedReport, ids.customer, id, 'consent');
        return { id, ...(await checks.customerAction(seedReport, ids.customer, id, 'code')) };
    }

    await t.test('registration, access controls, notification recovery, public fields, and tier changes', async () => {
        const [directory, theme, layout, directoryStyles] = await Promise.all([
            request('/partners'), request('/program/assets/main.css'), request('/program/assets/program.css'),
            request('/program/assets/program-directory.css')
        ]);
        assert.equal(directory.status, 200);
        const emptyDirectory = await directory.text();
        assert.match(emptyDirectory, /navbar program-nav/);
        assert.match(emptyDirectory, /container1 program-page program-directory/);
        assert.match(emptyDirectory, /class="directory-message">No partners are listed yet/);
        assert.match(emptyDirectory, /class="directory-message">No affiliates are listed yet/);
        assert.match(emptyDirectory, /href="#featured-partners"/);
        assert.match(emptyDirectory, /href="#affiliates"/);
        assert.doesNotMatch(emptyDirectory, /program-directory\.js|data-directory-carousel/);
        for (const stylesheet of [theme, layout, directoryStyles]) {
            assert.equal(stylesheet.status, 200);
            assert.match(stylesheet.headers.get('content-type'), /^text\/css\b/);
            assert.ok(emptyDirectory.includes(new URL(stylesheet.url).pathname));
        }
        await assert.rejects(orgs.register(ids.staff, profile), { code: 'forbidden' });
        await assert.rejects(orgs.list(ids.rep), { code: 'forbidden' });
        assert.equal(await orgs.register(owner, profile), profile.slug);
        await assert.rejects(orgs.register(owner, { ...other, tier: 'partner' }), { code: 'invalid_input' });
        assert.equal(await orgs.register(owner, other), other.slug);
        assert.equal((await orgs.inspect(owner, other.slug, true)).tier, 'affiliate');
        await assert.rejects(orgs.tier(ids.staff, other.slug, 'partner'), { code: 'forbidden' });
        await assert.rejects(orgs.register(owner, profile), { code: 'duplicate_organization' });
        await assert.rejects(orgs.register(owner, { ...profile, slug: 'duplicate-guild', name: 'Another Studio' }), { code: 'duplicate_organization' });
        const newLogo = 'https://assets.example/brands/studio?v=2&format=svg';
        assert.equal(await orgs.edit(owner, profile.slug, { logo: newLogo }), true);
        await assert.rejects(orgs.edit(owner, profile.slug, { logo: 'javascript:alert(1)' }), { code: 'invalid_input' });
        await assert.rejects(orgs.status(ids.rep, profile.slug, 'active'), { code: 'forbidden' });
        await assert.rejects(orgs.inspect(ids.otherRep, profile.slug), { code: 'forbidden' });
        const list = await orgs.list(owner, { tier: 'affiliate', status: 'pending', integration: 'unconfigured', search: 'example' });
        assert.equal(list.rows[0].slug, profile.slug);
        assert.equal((await orgs.publicList()).affiliates.length, 0);
        await Promise.all([outbox.deliver(), outbox.deliver()]);
        assert.equal(deliveries.filter(row => row.audience === 'owner').length, 2);
        assert.equal(deliveries.filter(row => row.audience === 'owner_channel').length, 2);
        const failed = (await orgs.inspect(owner, profile.slug, true)).deliveries.find(row => row.destination === ids.rep);
        assert.equal(failed.failure, 'dm_disabled');
        assert.equal(await orgs.resend(owner, profile.slug), false);
        time += 61000;
        dmBlocked = false;
        assert.equal(await orgs.resend(owner, profile.slug), true);
        assert.equal(await orgs.resend(owner, profile.slug), false);
        await outbox.deliver();
        const onboarding = deliveries.find(row => row.recipient === ids.rep);
        assert.match(onboarding.message.embeds[0].title, /Affiliate.*Program/);
        assert.match(onboarding.message.embeds[0].description, /\/organization setup.*Example Studio Discord/);
        assert.deepEqual(onboarding.message.components[0].components.map(button => button.label), ['Store integration', 'Setup guide']);
        assert.doesNotMatch(onboarding.message.embeds[0].description, /example-studio|200000000000000107|https:\/\//);
        assert.equal(await orgs.status(owner, profile.slug, 'active'), true);
        assert.equal(await orgs.status(owner, profile.slug, 'active'), false);
        await orgs.status(owner, other.slug, 'active');
        await orgs.tier(owner, other.slug, 'partner');
        assert.equal(await orgs.edit(owner, profile.slug, { description: profile.description }), false);
        const [{ name, ...publicFields }] = (await orgs.publicList()).affiliates;
        assert.equal(name, profile.name);
        assert.equal(publicFields.logo, newLogo);
        assert.deepEqual(Object.keys(publicFields), ['tier', 'website', 'logo', 'description']);
        const publicDirectory = await request('/partners');
        assert.match(publicDirectory.headers.get('content-security-policy'), /img-src 'self' https:;/);
        const html = await publicDirectory.text();
        assert.ok(html.includes('src="' + newLogo.replace('&', '&amp;') + '"'));
        assert.match(html, /id="featured-partners-title">Featured partners/);
        assert.match(html, /id="affiliates-title">Affiliates/);
        assert.match(html, /class="directory-card" href="https:\/\/studio\.example\/"[^>]*aria-labelledby="affiliates-name-0 affiliates-name-0-action"/);
        assert.doesNotMatch(html, /class="directory-message"/);
        assert.match(html, /Game tools &amp; &lt;testing&gt;/);
        assert.ok(!html.includes(ids.rep) && !html.includes(ids.guild));
        const original = await orgs.inspect(owner, profile.slug, true);
        assert.equal(await orgs.tier(owner, profile.slug, 'partner', 'Fixture promotion'), true);
        assert.equal((await orgs.publicList()).partners.length, 2);
        const carouselPage = await request('/partners');
        const carouselNonce = carouselPage.headers.get('content-security-policy').match(/script-src 'nonce-([^']+)'/)[1];
        const carouselHtml = await carouselPage.text();
        assert.ok(carouselHtml.includes('nonce="' + carouselNonce + '" src="/program/assets/program-directory.js"'));
        assert.match(carouselHtml, /aria-label="Next featured partners"/);
        assert.doesNotMatch(carouselHtml, /aria-label="Next affiliates"/);
        assert.equal(await orgs.tier(owner, profile.slug, 'affiliate'), true);
        const updated = await orgs.inspect(owner, profile.slug, true);
        assert.equal(updated.id, original.id);
        assert.equal(updated.changes.filter(row => row.action === 'tier_changed').length, 2);
        await outbox.deliver();
        assert.equal(deliveries.filter(row => row.recipient === ids.rep && row.message.embeds?.[0].description.includes('changed tier')).length, 2);
    });

    await t.test('Discord setup, report ownership, consent, freshness and correction', async () => {
        await assert.rejects(orgs.roles(ids.rep, profile.slug, { ...approvedContext, manageGuild: false }, 'general', ids.role), { code: 'wrong_guild' });
        await assert.rejects(orgs.roles(ids.rep, profile.slug, { ...approvedContext, guildId: ids.role }, 'general', ids.role), { code: 'wrong_guild' });
        await assert.rejects(orgs.roles(ids.otherRep, profile.slug, approvedContext, 'general', ids.role), { code: 'forbidden' });
        await assert.rejects(orgs.roles(ids.rep, profile.slug, approvedContext, 'general', ids.guild), { code: 'discord_unavailable' });
        assert.equal(await orgs.roles(ids.rep, profile.slug, approvedContext, 'example-editor', ids.role), true);
        assert.equal(await orgs.roles(ids.rep, profile.slug, approvedContext, 'example-editor', ids.role), false);
        const productOnly = await orgs.testDiscord(ids.rep, profile.slug, approvedContext);
        assert.equal(productOnly.ok, true);
        assert.match(productOnly.message, /Tested scopes: `example-editor`/);
        const unmappedGeneral = await orgs.testDiscord(ids.rep, profile.slug, approvedContext, 'general');
        assert.equal(unmappedGeneral.ok, false);
        assert.match(unmappedGeneral.message, /No Discord roles are mapped for `general`\. Saved scopes: `example-editor`/);
        assert.equal(await orgs.roles(ids.rep, profile.slug, approvedContext, 'general', [ids.role, ids.role2].join(',')), true);
        await assert.rejects(orgs.roles(ids.rep, profile.slug, approvedContext, 'general', ''), { code: 'invalid_input' });
        assert.equal((await orgs.testDiscord(ids.rep, profile.slug, approvedContext)).ok, true);
        assert.equal((await orgs.list(owner, { integration: 'discord' })).rows.length, 1);
        await assert.rejects(checks.requests(seedReport, ids.stranger, 'customer'), { code: 'not_found' });
        await assert.rejects(checks.requests(seedReport, ids.rep, 'staff'), { code: 'forbidden' });
        const id = await checks.create(seedReport, ids.staff, profile.slug, 'general', 'discord');
        assert.equal(await checks.create(seedReport, ids.staff, profile.slug, 'general', 'discord'), id);
        await assert.rejects(checks.discordCheck(seedReport, ids.staff, id), { code: 'request_inactive' });
        await assert.rejects(checks.customerAction(seedReport, ids.stranger, id, 'consent'), { code: 'not_found' });
        await checks.customerAction(seedReport, ids.customer, id, 'consent');
        assert.equal((await checks.discordCheck(seedReport, ids.staff, id)).status, 'verified');
        await assert.rejects(checks.invalidate(seedReport, ids.staff, id, false), { code: 'invalid_input' });
        await checks.invalidate(seedReport, ids.staff, id, true);
        assert.equal((await checks.requests(seedReport, ids.customer, 'customer')).rows[0].status, 'revoked');
        time += 1;
        const race = await checks.create(seedReport, ids.staff, profile.slug, 'example-editor', 'discord');
        await checks.customerAction(seedReport, ids.customer, race, 'consent');
        beforeDiscordResult = async () => checks.customerAction(seedReport, ids.customer, race, 'withdraw');
        await assert.rejects(checks.discordCheck(seedReport, ids.staff, race), { code: 'request_inactive' });
        beforeDiscordResult = async () => {};
        time += 1;
        const missing = await checks.create(seedReport, ids.staff, profile.slug, 'general', 'discord');
        await checks.customerAction(seedReport, ids.customer, missing, 'consent');
        verifyResult = 'not_confirmed';
        assert.equal((await checks.discordCheck(seedReport, ids.staff, missing)).status, 'not_confirmed');
        time += 1;
        const unavailable = await checks.create(seedReport, ids.staff, profile.slug, 'example-editor', 'discord');
        await checks.customerAction(seedReport, ids.customer, unavailable, 'consent');
        verifyResult = 'unavailable';
        assert.equal((await checks.discordCheck(seedReport, ids.staff, unavailable)).status, 'unavailable');
        time += DAY + 1;
        assert.equal((await checks.requests(seedReport, ids.customer, 'customer')).rows.find(row => row.id === missing).status, 'expired');
        const [legacyAppeal] = await db.query('SELECT status FROM appeals WHERE appealid = 1');
        const [legacyBan] = await db.query('SELECT active FROM bannedusers WHERE userid = ?', [ids.customer]);
        assert.equal(legacyAppeal.status, 0);
        assert.equal(legacyBan.active, 1);
    });

    await t.test('dashboard sign-in restores the program destination and keeps program authorization and CSRF checks', async () => {
        const reportReview = '/program/report-review/' + seedReport + '?affiliations=1';
        const anonymous = await request(reportReview);
        assert.equal(anonymous.status, 302);
        assert.equal(anonymous.headers.get('location'), '/auth/discord');
        const anonymousCookie = anonymous.headers.get('set-cookie').split(';')[0];
        assert.match(anonymousCookie, /^connect\.sid=/);
        const start = await request('/auth/discord', { headers: { Cookie: anonymousCookie } });
        const parameters = new URL(start.headers.get('location')).searchParams;
        assert.equal(parameters.get('redirect_uri'), settings.origin + '/auth/discord/callback');
        const callback = await request('/auth/discord/callback?code=' + ids.staff, { headers: { Cookie: anonymousCookie } });
        assert.equal(callback.status, 302);
        assert.equal(callback.headers.get('location'), reportReview);
        const staffCookie = callback.headers.get('set-cookie').split(';')[0];
        assert.match(staffCookie, /^connect\.sid=/);
        assert.notEqual(staffCookie, anonymousCookie);
        const review = await request(reportReview, { headers: { Cookie: staffCookie } });
        assert.equal(review.status, 200);
        assert.equal(review.headers.get('referrer-policy'), 'same-origin');
        assert.equal((await request(reportReview, { headers: { Cookie: anonymousCookie } })).status, 302);

        const admin = await signedSession(owner);
        const nonAdmin = await signedSession(ids.staff);
        const rep = await signedSession(ids.rep, '/program/integration/' + profile.slug);
        const customer = await signedSession(ids.customer);
        assert.equal((await request('/program/admin', {
            headers: { Cookie: admin.cookie.replace('connect.sid', '__Host-ptd-program') }
        })).status, 302);
        const adminDirectory = await request('/program/admin', { headers: { Cookie: admin.cookie } });
        assert.equal(adminDirectory.status, 200);
        const adminNonce = adminDirectory.headers.get('content-security-policy').match(/script-src 'nonce-([^']+)'/)[1];
        const adminHtml = await adminDirectory.text();
        assert.ok(adminHtml.includes('nonce="' + adminNonce + '" src="/program/assets/program-admin.js"'));
        assert.ok(adminHtml.includes('href="/program/assets/program-admin.css"'));
        assert.match(adminHtml, /Add affiliate/);
        const adminScript = await request('/program/assets/program-admin.js');
        assert.equal(adminScript.status, 200);
        assert.match(adminScript.headers.get('content-type'), /javascript/);
        const adminStyles = await request('/program/assets/program-admin.css');
        assert.equal(adminStyles.status, 200);
        assert.match(adminStyles.headers.get('content-type'), /^text\/css\b/);
        assert.equal((await request('/program/admin', { headers: { Cookie: nonAdmin.cookie } })).status, 403);
        assert.match(await (await request('/program/admin/' + profile.slug, { headers: { Cookie: admin.cookie } })).text(), /Recent notification deliveries/);
        assert.equal((await request('/program/integration/' + other.slug, { headers: { Cookie: rep.cookie } })).status, 403);
        assert.equal((await request('/program/integration/' + profile.slug, { headers: { Cookie: rep.cookie } })).status, 200);
        assert.doesNotMatch(review.headers.get('content-security-policy'), /script-src/);
        assert.equal((await request('/program/report-review/' + seedReport, { headers: { Cookie: nonAdmin.cookie } })).status, 200);
        assert.equal((await request('/program/report-requests/' + seedReport, { headers: { Cookie: customer.cookie } })).status, 200);
        assert.equal((await request('/program/review/1', { headers: { Cookie: nonAdmin.cookie } })).status, 404);
        assert.equal((await request('/program/appeals/1', { headers: { Cookie: customer.cookie } })).status, 404);
        const unsafe = await request('/program/integration/' + profile.slug, {
            method: 'POST', headers: { Cookie: rep.cookie, Origin: 'https://other.example' },
            body: new URLSearchParams({ _csrf: rep.csrf, action: 'issue' })
        });
        assert.equal(unsafe.status, 403);
        assert.equal((await request('/program/integration/' + profile.slug, {
            method: 'POST', headers: { Cookie: rep.cookie, Origin: 'null' },
            body: new URLSearchParams({ _csrf: rep.csrf, action: 'issue' })
        })).status, 403);
        assert.equal((await request('/program/integration/' + profile.slug, {
            method: 'POST', headers: { Cookie: rep.cookie, Origin: settings.origin },
            body: new URLSearchParams({ _csrf: '0'.repeat(64), action: 'issue' })
        })).status, 403);
        assert.equal((await request('/program/integration/' + profile.slug, {
            method: 'POST', headers: { Cookie: rep.cookie, Origin: settings.origin },
            body: new URLSearchParams({ _csrf: rep.csrf, action: 'issue', extra: 'x'.repeat(8192) })
        })).status, 413);
        const response = await request('/program/integration/' + profile.slug, {
            method: 'POST', headers: { Cookie: rep.cookie, Origin: settings.origin },
            body: new URLSearchParams({ _csrf: rep.csrf, action: 'issue' })
        });
        assert.equal(response.status, 200);
        assert.equal(response.headers.get('cache-control'), 'no-store');
        assert.match((await response.text()), /ptd_store_[A-Za-z0-9_-]{43}/);
        assert.doesNotMatch(await (await request('/program/integration/' + profile.slug, { headers: { Cookie: rep.cookie } })).text(),
            /ptd_store_[A-Za-z0-9_-]{43}/);
    });

    await t.test('report verification binds authorization to the reported user, report, organization, and product', async () => {
        const addReport = () => db.query('INSERT INTO reports (status, userid, reportedby, reason) VALUES (0, ?, ?, ?)',
            [ids.reported, ids.customer, 'Synthetic report']);
        const id = (await addReport()).insertId;
        const unrelated = (await addReport()).insertId;
        const unsubmitted = (await addReport()).insertId;
        const scope = id;
        await checks.linkReport(id);
        await checks.linkReport(unrelated);
        assert.ok((await checks.reportOrganizationPage(id, ids.staff)).rows.some(row => row.slug === profile.slug));
        await assert.rejects(checks.reportOrganizationPage(id, ids.owner), { code: 'forbidden' });
        await assert.rejects(checks.reportAffiliations(unsubmitted, ids.staff), { code: 'not_found' });
        await assert.rejects(checks.reportAffiliations(id, ids.rep), { code: 'forbidden' });
        assert.deepEqual((await checks.reportAffiliations(id, ids.staff)).rows, []);

        const beforeConsent = discordLookups.length;
        const unmapped = await checks.reportCheck(id, ids.staff, profile.slug, 'unmapped-product', 'discord');
        assert.equal(unmapped.status, 'unavailable');
        assert.match(unmapped.message, /No Discord role is mapped/);
        assert.equal(unmapped.path, undefined);
        const legacyRequest = await checks.create(id, ids.staff, profile.slug, 'general', 'discord');
        assert.equal(discordLookups.length, beforeConsent);
        await assert.rejects(checks.create(scope, ids.reported, profile.slug, 'general', 'discord'), { code: 'forbidden' });
        await assert.rejects(checks.customerAction(scope, ids.stranger, legacyRequest, 'consent'), { code: 'not_found' });
        await assert.rejects(checks.customerAction(unrelated, ids.reported, legacyRequest, 'consent'), { code: 'not_found' });
        await checks.customerAction(scope, ids.reported, legacyRequest, 'consent');
        verifyResult = 'unavailable';
        assert.equal((await checks.discordCheck(id, ids.staff, legacyRequest)).status, 'unavailable');
        verifyResult = 'verified';
        assert.equal((await checks.discordCheck(id, ids.staff, legacyRequest)).status, 'verified');
        assert.deepEqual(discordLookups.slice(beforeConsent).map(lookup => lookup.user), [ids.reported, ids.reported]);

        const manual = await checks.reportCheck(id, ids.staff, other.slug, 'general', 'manual', true);
        assert.equal(manual.status, 'awaiting_consent');
        assert.equal(manual.delivery, 'sent');
        assert.equal((await checks.reportCheck(id, ids.staff, other.slug, 'general', 'manual', true)).delivery, 'already_requested');
        assert.equal(deliveries.filter(row => row.audience === 'customer' && row.recipient === ids.reported).length, 1);
        await checks.customerAction(scope, ids.reported, manual.id, 'consent');
        const manualCode = await checks.customerAction(scope, ids.reported, manual.id, 'code');
        assert.equal((await checks.attest(ids.otherRep, other.slug, manualCode.code, 'general', 'verified')).status, 'verified');
        const storeKey = (await orgs.credential(ids.rep, profile.slug, 'rotate', true)).token;
        const store = await checks.reportCheck(id, ids.staff, profile.slug, 'example-editor', 'store');
        assert.equal(store.status, 'awaiting_consent');
        await checks.customerAction(scope, ids.reported, store.id, 'consent');
        const storeCode = await checks.customerAction(scope, ids.reported, store.id, 'code');
        assert.equal((await storeResult(storeKey, { code: storeCode.code, product: 'example-editor', status: 'verified' })).status, 200);

        const beforeListing = discordLookups.length;
        const listed = (await checks.reportAffiliations(id, ids.staff)).rows;
        assert.equal(listed.length, 3);
        assert.deepEqual(new Set(listed.map(row => row.source)), new Set(['discord', 'manual', 'store']));
        assert.deepEqual(new Set(listed.map(row => row.tier)), new Set(['affiliate', 'partner']));
        assert.ok(listed.every(row => row.status === 'verified' && row.verifiedAt && row.freshUntil));
        assert.equal(discordLookups.length, beforeListing);
        assert.deepEqual((await checks.reportAffiliations(unrelated, ids.staff)).rows, []);

        const reviewPath = '/program/report-review/' + id;
        const staff = await signedSession(ids.staff, reviewPath);
        const subject = await signedSession(ids.reported);
        const stranger = await signedSession(ids.stranger);
        const reviewResponse = await request(reviewPath + '?affiliations=1', { headers: { Cookie: staff.cookie } });
        assert.equal(reviewResponse.status, 200);
        assert.match(await reviewResponse.text(), /Store entitlement.*verified/);
        const missingRole = await request(reviewPath, {
            method: 'POST', headers: { Cookie: staff.cookie, Origin: settings.origin },
            body: new URLSearchParams({ _csrf: staff.csrf, action: 'check-scope', slug: profile.slug, product: 'unmapped-product' })
        });
        assert.equal(missingRole.status, 200);
        assert.match(await missingRole.text(), /No Discord role is mapped for this organization and product scope/);
        assert.equal((await request('/program/report-requests/' + id, { headers: { Cookie: subject.cookie } })).status, 200);
        assert.equal((await request('/program/report-requests/' + id, { headers: { Cookie: stranger.cookie } })).status, 404);
        assert.equal((await request('/program/report-review/' + id, { headers: { Cookie: subject.cookie } })).status, 403);
        await checks.customerAction(scope, ids.reported, manual.id, 'withdraw');
        assert.ok((await checks.reportAffiliations(id, ids.staff)).rows.every(row => row.organization !== other.slug));
        time += DAY + 1;
        assert.ok((await checks.reportAffiliations(id, ids.staff)).rows.every(row => row.status === 'expired'));
        await checks.invalidate(scope, ids.staff, legacyRequest, true);
        assert.ok((await checks.reportAffiliations(id, ids.staff)).rows.some(row => row.status === 'revoked'));

        const [legacy] = await db.query('SELECT status, reason FROM reports WHERE reportid = ?', [id]);
        assert.deepEqual({ ...legacy }, { status: 0, reason: 'Synthetic report' });
        await db.query('UPDATE reports SET userid = ? WHERE reportid = ?', [ids.stranger, id]);
        await assert.rejects(checks.reportAffiliations(id, ids.staff), { code: 'not_found' });
        await db.query('UPDATE reports SET userid = ?, status = 2 WHERE reportid = ?', [ids.reported, id]);
        await assert.rejects(checks.reportCheck(id, ids.staff, profile.slug), { code: 'report_closed' });
        await checks.customerAction(scope, ids.reported, store.id, 'withdraw');
    });

    await t.test('staff check a live Discord role on the report subject without creating a consent request', async () => {
        const { insertId: id } = await db.query('INSERT INTO reports (status, userid, reportedby, reason) VALUES (0, ?, ?, ?)',
            [ids.reported, ids.customer, 'Live role check fixture']);
        await checks.linkReport(id);
        const start = discordLookups.length;
        const sent = deliveries.length;
        await assert.rejects(checks.reportCheck(id, ids.rep, profile.slug), { code: 'forbidden' });
        assert.equal(discordLookups.length, start);

        const mapped = await checks.reportCheck(id, ids.staff, profile.slug, 'example-editor', 'discord', true);
        assert.equal(mapped.status, 'verified');
        assert.equal(mapped.checkedAt, time);
        assert.equal(mapped.path, undefined);
        assert.deepEqual(discordLookups.at(-1), { guild: ids.guild, roles: [ids.role], user: ids.reported });

        const path = '/program/report-review/' + id;
        const staff = await signedSession(ids.staff, path);
        verifyResult = 'not_confirmed';
        const general = await request(path, {
            method: 'POST', headers: { Cookie: staff.cookie, Origin: settings.origin },
            body: new URLSearchParams({ _csrf: staff.csrf, action: 'check-scope', slug: profile.slug, notify: 'yes' })
        });
        assert.equal(general.status, 200);
        assert.match(await general.text(), /No mapped Discord role was found for the reported user/);
        assert.deepEqual(discordLookups.at(-1), { guild: ids.guild, roles: [ids.role, ids.role2], user: ids.reported });
        assert.equal(discordLookups.length, start + 2);
        assert.equal(deliveries.length, sent);
        assert.deepEqual(await db.query('SELECT id FROM verifications WHERE report_id = ?', [id]), []);
        const audit = await db.query('SELECT actor_id, action, product, outcome FROM report_verification_audit WHERE report_id = ? ORDER BY id', [id]);
        assert.deepEqual(audit.map(row => ({ ...row })), [
            { actor_id: ids.staff, action: 'customer_check', product: 'example-editor', outcome: 'verified' },
            { actor_id: ids.staff, action: 'customer_check', product: 'general', outcome: 'not_confirmed' }
        ]);

        beforeDiscordResult = () => db.query('UPDATE reports SET status = 2 WHERE reportid = ?', [id]);
        try {
            await assert.rejects(checks.reportCheck(id, ids.staff, profile.slug, 'example-editor'), { code: 'report_closed' });
        } finally {
            beforeDiscordResult = async () => {};
            verifyResult = 'verified';
        }
    });

    await t.test('store isolation, idempotency, credential revocation, manual fallback, lifecycle and retention', async () => {
        const rotate = await orgs.credential(ids.rep, profile.slug, 'rotate', true);
        const key = rotate.token;
        const foreign = (await orgs.credential(ids.otherRep, other.slug, 'issue')).token;
        assert.equal((await get('/api/v1/store/health', 'ptd_store_invalid')).status, 401);
        assert.equal((await get('/api/v1/store/health', key)).status, 200);
        assert.equal((await fetch(origin + '/api/v1/store/health')).status, 403);
        assert.equal((await storeResult(key, { code: 'dummy', product: 'general', status: 'verified', email: 'fixture@example.test' })).status, 400);
        const { code, id } = await proof('store');
        const body = { code, product: 'general', status: 'verified' };
        assert.equal((await storeResult(foreign, body)).status, 404);
        assert.equal((await storeResult(key, { ...body, product: 'wrong-scope' })).status, 404);
        const first = await submitFixture({ origin: settings.origin, token: key, code, product: body.product,
            authenticatedAccount: 'fixture-customer', fetchImpl: (url, options) => request(url.pathname, options) });
        assert.equal(first.status, 200);
        const stored = await first.json();
        assert.equal(stored.status, 'verified');
        const retries = await Promise.all(Array.from({ length: 8 }, () => storeResult(key, body)));
        for (const response of retries) assert.deepEqual(await response.json(), stored);
        assert.equal((await storeResult(key, { ...body, status: 'not_confirmed' })).status, 409);
        const [logs] = await db.query('SELECT COUNT(*) AS count FROM verification_audit WHERE verification_id = ? AND actor = ?', [id, 'store']);
        assert.equal(logs.count, 1);
        const expiring = await proof('store', 'expiring-code');
        time += 15 * 60000 + 1;
        assert.equal((await storeResult(key, { code: expiring.code, product: 'expiring-code', status: 'verified' })).status, 404);
        const failed = await proof('store', 'non-stocked');
        assert.equal((await storeResult(key, { code: failed.code, product: 'non-stocked', status: 'unavailable' })).status, 200);
        assert.equal((await checks.requests(seedReport, ids.customer, 'customer')).rows.find(row => row.id === failed.id).status, 'unavailable');
        const retry = await checks.create(seedReport, ids.staff, profile.slug, 'non-stocked', 'store');
        assert.notEqual(retry, failed.id);
        assert.equal(await checks.create(seedReport, ids.staff, profile.slug, 'non-stocked', 'store'), retry);
        const manual = await proof('manual');
        await assert.rejects(checks.attest(ids.otherRep, profile.slug, manual.code, 'general', 'verified'), { code: 'forbidden' });
        assert.equal((await checks.attest(ids.rep, profile.slug, manual.code, 'general', 'verified')).status, 'verified');
        await checks.customerAction(seedReport, ids.customer, manual.id, 'withdraw');
        const [withdrawn] = await db.query('SELECT outcome, challenge FROM verifications WHERE id = ?', [manual.id]);
        assert.deepEqual({ ...withdrawn }, { outcome: null, challenge: null });
        const outstanding = await proof('manual', 'example-editor');
        await assert.rejects(orgs.manualPolicy(ids.rep, profile.slug, false, false), { code: 'invalid_input' });
        await orgs.manualPolicy(ids.rep, profile.slug, false, true);
        await assert.rejects(checks.create(seedReport, ids.staff, profile.slug, 'general', 'manual'), { code: 'integration_disabled' });
        await orgs.manualPolicy(ids.rep, profile.slug, true, true);
        await assert.rejects(checks.attest(ids.rep, profile.slug, outstanding.code, 'example-editor', 'verified'), { code: 'code_unavailable' });
        await assert.rejects(orgs.credential(ids.rep, profile.slug, 'revoke', false), { code: 'invalid_input' });
        const next = (await orgs.credential(ids.rep, profile.slug, 'rotate', true)).token;
        assert.equal((await get('/api/v1/store/health', key)).status, 401);
        assert.equal((await get('/api/v1/store/health', next)).status, 200);
        await assert.rejects(orgs.status(owner, profile.slug, 'suspended', false), { code: 'invalid_input' });
        await orgs.status(owner, profile.slug, 'suspended', true);
        assert.equal((await get('/api/v1/store/health', next)).status, 401);
        assert.equal((await checks.requests(seedReport, ids.customer, 'customer')).rows.find(row => row.id === id).status, 'expired');
        assert.equal((await orgs.publicList()).affiliates.length, 0);
        await orgs.status(owner, profile.slug, 'active');
        assert.equal((await orgs.publicList()).affiliates.length, 1);
        assert.equal((await get('/api/v1/store/health', next)).status, 401);
        assert.equal((await orgs.inspect(ids.rep, profile.slug)).roles.length, 3);
        const revoke = (await orgs.credential(ids.rep, profile.slug, 'issue')).token;
        const outstandingStore = await proof('store', 'revocation-check');
        await orgs.credential(ids.rep, profile.slug, 'revoke', true);
        assert.equal((await get('/api/v1/store/health', revoke)).status, 401);
        await assert.rejects(checks.customerAction(seedReport, ids.customer, outstandingStore.id, 'code'), { code: 'integration_disabled' });
        const replacement = (await orgs.credential(ids.rep, profile.slug, 'issue')).token;
        assert.equal((await storeResult(replacement, { code: outstandingStore.code, product: 'revocation-check', status: 'verified' })).status, 404);
        const orgId = (await orgs.inspect(owner, profile.slug, true)).id;
        const window = Math.floor(time / HOUR) * HOUR;
        await db.query('INSERT INTO program_limits (bucket, window_start, hits) VALUES (?, ?, 118) ' +
            'ON DUPLICATE KEY UPDATE hits = 118',
        ['store:' + orgId, window]);
        const capped = await Promise.all(Array.from({ length: 5 }, () => get('/api/v1/store/health', replacement)));
        assert.deepEqual(capped.map(response => response.status).sort(), [200, 200, 429, 429, 429]);
        await orgs.status(owner, profile.slug, 'removed', true, 'fixture');
        assert.equal((await orgs.publicList()).affiliates.length, 0);
        await assert.rejects(orgs.status(owner, profile.slug, 'active'), { code: 'organization_removed' });
        for (let pass = 0; pass < 3; pass++) await outbox.deliver();
        assert.ok(deliveries.some(row => row.recipient === ids.rep && row.message.embeds?.[0].description.includes('was removed')));
        time += 2 * DAY + 1;
        await checks.prune();
        assert.equal((await db.query('SELECT COUNT(*) AS count FROM verifications'))[0].count, 0);
        assert.equal((await db.query('SELECT COUNT(*) AS count FROM verification_audit'))[0].count, 0);
        assert.equal((await db.query('SELECT COUNT(*) AS count FROM report_verification_audit'))[0].count, 0);
        assert.equal((await db.query('SELECT COUNT(*) AS count FROM appeals WHERE status = 0'))[0].count, 1);
        time += 90 * DAY;
        assert.equal((await get('/api/v1/store/health', foreign)).status, 401);
    });

    await t.test('private Discord panels cover onboarding, role setup, administration, and report verification', async panelTest => {
        const dispatch = require('../src/events/interactionCreate');
        const client = { config, program, user: { id: ids.bot }, guilds: { cache: new Map([
            [ids.guild, { name: 'Example Studio Discord', roles: { cache: guildRoles } }]
        ]) } };
        function harness(actor, guildId = ids.guild, manageGuild = true) {
            let view;
            let form;
            let privateReply;
            async function dispatchMock(overrides = {}) {
                await dispatch(client, null, {
                    user: { id: actor }, guildId, channelId: ids.alerts, memberPermissions: { has: () => manageGuild },
                    isAutocomplete: () => false, isCommand: () => Boolean(overrides.commandName), isModalSubmit: () => Boolean(overrides.fields),
                    isFromMessage: () => true, deferReply: async options => assert.equal(options.ephemeral, true),
                    deferUpdate: async () => {}, editReply: async payload => { view = JSON.parse(JSON.stringify(payload)); },
                    showModal: async payload => { form = payload.toJSON(); },
                    reply: async payload => { assert.equal(payload.ephemeral, true); privateReply = JSON.parse(JSON.stringify(payload)); },
                    ...overrides
                });
            }
            function control(label) {
                const component = view.components.flatMap(row => row.components).find(item => item.label === label || item.placeholder === label);
                assert.ok(component, label + ' missing from ' + JSON.stringify(view));
                return component;
            }
            return {
                get view() { return view; }, get form() { return form; }, get privateReply() { return privateReply; }, control,
                slash: (commandName, sub, reportId) => dispatchMock({ commandName, options: {
                    getSubcommand: () => sub, getInteger: () => reportId, getString: () => null
                } }),
                component: (customId, values) => dispatchMock({ customId, values }),
                click: (label, values) => dispatchMock({ customId: control(label).custom_id, values }),
                submit: values => dispatchMock({ customId: form.custom_id, fields: { getTextInputValue: key => values[key] || '' } })
            };
        }

        const admin = harness(owner);
        const denied = harness(ids.stranger);
        await denied.slash('organization', 'admin');
        assert.match(denied.view.embeds[0].description, /Only designated/);
        await admin.slash('organization', 'admin');
        await admin.click('Add affiliate');
        assert.equal(admin.form.components.length, 5);
        const form = { name: 'A' + ' Long Organization'.repeat(5), website: 'https://panel.example', description: 'Fixture company',
            representatives: ids.rep, guild: ids.guild };
        await admin.submit(form);
        assert.equal(admin.view.embeds[0].title, form.name);
        assert.ok(admin.view.embeds[0].fields.some(field => field.name === 'Onboarding' && field.value === '1 sent'));
        const slug = (await orgs.list(owner, { search: form.name })).rows[0].slug;
        assert.equal((await orgs.inspect(owner, slug, true)).status, 'pending');
        await admin.click('Edit details');
        assert.equal(admin.form.components[0].components[0].value, form.name);
        await admin.submit({ ...form, description: 'Edited fixture company' });
        assert.equal((await orgs.inspect(owner, slug, true)).description, 'Edited fixture company');
        await admin.click('Change status or tier', ['activate']);
        assert.match(admin.view.embeds[0].description, /Enable the saved verification/);
        assert.equal((await orgs.inspect(owner, slug, true)).status, 'pending');
        await admin.click('Activate');
        assert.equal((await orgs.inspect(owner, slug, true)).status, 'active');

        const rep = harness(ids.rep);
        await rep.slash('organization', 'setup');
        const firstRoleMenu = rep.control('Select a customer role');
        assert.deepEqual(firstRoleMenu.options.map(option => option.label), ['Customer', 'Editor customer']);
        await denied.component(firstRoleMenu.custom_id, [ids.role]);
        assert.match(denied.privateReply.content, /expired or changed/);
        await rep.component(firstRoleMenu.custom_id, [ids.guild]);
        assert.match(rep.privateReply.embeds[0].description, /expired or changed/);
        await rep.click('Select a customer role', [ids.role]);
        assert.equal(rep.view.embeds[0].title, 'Discord verification connected');
        assert.deepEqual((await orgs.inspect(ids.rep, slug)).roles.map(mapping => mapping.role_id), [ids.role]);

        await rep.slash('organization', 'setup');
        await rep.click('Change role');
        await rep.click('Select a customer role', [ids.role2]);
        assert.equal(rep.view.embeds[0].title, 'Confirm role mapping');
        assert.deepEqual((await orgs.inspect(ids.rep, slug)).roles.map(mapping => mapping.role_id), [ids.role]);
        const confirmation = rep.control('Confirm').custom_id;
        await Promise.all([rep.component(confirmation), rep.component(confirmation)]);
        assert.deepEqual((await orgs.inspect(ids.rep, slug)).roles.map(mapping => mapping.role_id), [ids.role2]);
        await rep.click('Check connection');
        assert.match(rep.view.embeds[0].description, /Connected/);
        await rep.click('Advanced roles');
        await rep.click('Add product');
        await rep.submit({ product: 'editor' });
        await rep.click('Select customer roles', [ids.role, ids.role2]);
        await rep.click('Review changes');
        await rep.click('Confirm');
        assert.deepEqual((await orgs.inspect(ids.rep, slug)).roles.map(mapping => mapping.product), ['editor', 'editor', 'general']);

        const limited = harness(ids.rep, ids.guild, false);
        await limited.slash('organization', 'setup');
        assert.match(limited.view.embeds[0].description, /Manage Server/);
        const elsewhere = harness(ids.rep, ids.role);
        await elsewhere.slash('organization', 'setup');
        assert.match(elsewhere.view.embeds[0].description, /open.*organization setup/i);
        const apiOnly = harness(ids.otherRep);
        await apiOnly.slash('organization', 'setup');
        assert.match(apiOnly.view.embeds[0].description, /Use the store integration/);
        assert.match(apiOnly.control('Store integration').url, /\/program\/integration\//);
        const expiredClick = rep.control('Check connection').custom_id;
        // The database fixture clock is independent of the panel clock.
        const expiration = panelTest.mock.method(Date, 'now', () => new Date().getTime() + 13 * 60 * 1000);
        try {
            await rep.component(expiredClick);
            assert.match(rep.privateReply.content, /expired/);
        } finally {
            expiration.mock.restore();
        }

        const { insertId: report } = await db.query('INSERT INTO reports (status, userid, reportedby, reason) VALUES (0, ?, ?, ?)',
            [ids.reported, ids.customer, 'Panel fixture']);
        await checks.linkReport(report);
        const staff = harness(ids.staff);
        await denied.component('ptd:report:' + report);
        assert.match(denied.view.embeds[0].description, /Only PTD moderation staff/);
        await staff.component('ptd:report:' + report);
        await staff.click('View verified affiliations');
        assert.match(staff.view.embeds[0].description, /no relevant authorized relationships/);
        const attestation = await checks.reportCheck(report, ids.staff, other.slug, 'general', 'manual');
        await checks.customerAction(report, ids.reported, attestation.id, 'consent');
        const authorizedCode = await checks.customerAction(report, ids.reported, attestation.id, 'code');
        await checks.attest(ids.otherRep, other.slug, authorizedCode.code, 'general', 'verified');
        const beforeAffiliations = discordLookups.length;
        await staff.click('Back');
        await staff.click('View verified affiliations');
        assert.match(staff.view.embeds[0].description, /Verified.*Representative attestation/);
        assert.equal(discordLookups.length, beforeAffiliations);
        await staff.click('Back');
        await staff.click('Check organization');
        await staff.click('Choose an organization', [slug]);
        await staff.click('Choose a product scope', ['editor']);
        await staff.click('Check Discord role');
        assert.match(staff.view.embeds[0].description, /Verified.*Discord customer role/);
        assert.deepEqual(discordLookups.at(-1), { guild: ids.guild, roles: [ids.role, ids.role2], user: ids.reported });
        verifyResult = 'unavailable';
        await staff.click('Refresh check');
        assert.match(staff.view.embeds[0].description, /Unavailable/);
        verifyResult = 'verified';

        for (let i = 0; i < 10; i++) {
            await orgs.register(owner, { ...other, slug: 'page-fixture-' + i, name: 'Page fixture ' + i, representatives: ids.rep, listed: false });
        }
        await elsewhere.slash('organization', 'setup');
        assert.equal(elsewhere.control('Choose an organization').options.length, 10);
        await elsewhere.click('Next');
        assert.equal(elsewhere.control('Choose an organization').options.length, 1);
        await admin.click('Back to list');
        assert.equal(admin.control('Choose an organization').options.length, 10);
        await admin.click('Next');
        assert.ok(admin.control('Choose an organization').options.length > 0);
        await admin.click('Previous');
        await admin.click('Choose an organization', [slug]);
        for (const [action, confirm, prop, value] of [
            ['promote', 'Promote to partner', 'tier', 'partner'], ['demote', 'Demote to affiliate', 'tier', 'affiliate'],
            ['suspend', 'Suspend', 'status', 'suspended'], ['activate', 'Activate', 'status', 'active']
        ]) {
            await admin.click('Change status or tier', [action]);
            await admin.click(confirm);
            assert.equal((await orgs.inspect(owner, slug, true))[prop], value);
        }
        time += 61000;
        await admin.click('Resend onboarding');
        assert.equal(admin.view.embeds[0].fields.find(field => field.name === 'Onboarding').value, '1 sent');
        await admin.click('Change status or tier', ['remove']);
        await admin.click('Remove');
        assert.equal((await orgs.inspect(owner, slug, true)).status, 'removed');
    });

    await t.test('organization forms save multiline descriptions and the public directory escapes them', async () => {
        const adminPath = '/program/admin';
        const admin = await signedSession(owner, adminPath);
        const slug = 'multiline-profile';
        const editPath = adminPath + '/' + slug;
        const form = {
            _csrf: admin.csrf, slug, name: 'Multiline Profile', website: 'https://multiline.example',
            representatives: ids.rep, listed: 'yes'
        };
        const submit = (path, fields) => request(path, {
            method: 'POST', headers: { Cookie: admin.cookie, Origin: settings.origin },
            body: new URLSearchParams({ ...form, ...fields })
        });

        const created = await submit(adminPath, { description: 'First line\r\n\r\nSecond line' });
        assert.equal(created.status, 303);
        assert.equal(created.headers.get('location'), editPath);
        assert.equal((await orgs.inspect(owner, slug, true)).description, 'First line\n\nSecond line');

        for (const description of ['First\u0000line\nSecond line', 'a'.repeat(399) + '\nzz']) {
            assert.equal((await submit(editPath, { action: 'edit', description })).status, 400);
        }
        assert.equal((await orgs.inspect(owner, slug, true)).description, 'First line\n\nSecond line');

        const edited = await submit(editPath, { action: 'edit', description: 'Updated & ready\n<second line>' });
        assert.equal(edited.status, 303);
        const savedProfile = await request(editPath, { headers: { Cookie: admin.cookie } });
        assert.match(await savedProfile.text(), /Updated &amp; ready\n&lt;second line&gt;<\/textarea>/);

        await orgs.status(owner, slug, 'active', true);
        const directory = await request('/partners');
        assert.match(await directory.text(), /<p>Updated &amp; ready\n&lt;second line&gt;<\/p>/);
    });
});

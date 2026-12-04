const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const { Collection, ChannelType } = require('discord.js');
const { database, enabled } = require('./database');
const { createApp } = require('../src/dashboard/routing');
const { changeStaff, changeBan } = require('../src/moderation');
const { guildSettings } = require('../src/discord-access');
const { randomToken } = require('../src/security');

const staff = '100000000000000001';
const owner = '100000000000000002';
const user = '100000000000000003';
const guildId = '100000000000000004';
const channelId = '100000000000000005';
const outsiderChannelId = '100000000000000006';
const domain = 'https://bandb.example.test';

function cookie(response) {
    return response.headers.get('Set-Cookie')?.split(';')[0];
}

function csrfToken(body) {
    const token = body.match(/name="_csrf" value="([\w-]+)"/)?.[1];
    assert.ok(token, 'form includes a CSRF token');
    return token;
}

async function fixture(t, options = {}) {
    const { db, prepare, seed } = await database(t);
    await prepare();
    let current = Date.now();
    let oauthUser = staff;
    const state = { guildOwner: staff, unavailable: false, fetches: 0, oauthExchanges: 0 };
    const channel = { id: channelId, guildId, type: ChannelType.GuildText, name: 'Logs', permissionsFor: () => ({ has: () => true }), send: async () => {} };
    const guild = {
        id: guildId,
        get ownerId() { return state.guildOwner; },
        channels: { fetch: async requested => requested
            ? (requested === channelId ? channel : { ...channel, id: requested, guildId: user })
            : new Collection([[channelId, channel]]) },
        members: { fetchMe: async () => ({ permissions: { has: () => true } }),
            fetch: async () => { throw Object.assign(new Error('simulated absent member'), { code: 10007 }); } },
    };
    const client = {
        config: {
            botOwners: [owner], themeColor: '#010203',
            limits: { search: 50, auth: 50, account: 120, report: 4, appeal: 4, ...options.limits },
            website: { production: options.production ?? true, domain, siteName: 'Ban DB', siteDescription: 'Test dashboard',
                absoluteMs: 10000, idleMs: 4000, trustedProxies: ['127.0.0.1'], oauthId: staff,
                oauthToken: 'fixture-oauth-credential', sessionSecret: randomToken() },
        },
        user: { id: owner },
        guilds: { cache: new Map([[guildId, guild]]), async fetch({ guild: requested, force }) {
            assert.equal(force, true);
            assert.equal(requested, guildId);
            state.fetches++;
            if (state.unavailable) throw Object.assign(new Error('simulated response'), { code: 50001 });
            return guild;
        } },
        users: { cache: new Map(), async fetch() {
            if (options.dmFails) throw Object.assign(new Error('simulated Discord response'), { code: 50007 });
            return { send: async () => {} };
        } },
    };

    const oauthFetch = async (url, request) => {
        if (url.endsWith('/oauth2/token')) {
            state.oauthExchanges++;
            const params = request.body;
            assert.equal(params.get('redirect_uri'), domain + '/auth/discord/callback');
            assert.equal(params.get('client_secret'), client.config.website.oauthToken);
            assert.equal(params.get('code'), 'fixture-code');
            const verifier = params.get('code_verifier');
            assert.equal(createHash('sha256').update(verifier).digest('base64url'), state.lastChallenge);
            return Response.json({ access_token: 'fixture-access-token', refresh_token: 'fixture-refresh-token' });
        }
        assert.equal(request.headers.Authorization, 'Bearer fixture-access-token');
        if (url.endsWith('/users/@me')) return Response.json({ id: oauthUser, email: 'unneeded@example.test' });
        if (url.includes('/users/@me/guilds')) return Response.json([{ owner: true, id: guildId, name: 'Testing' }]);
        assert.fail('Unexpected Discord request');
    };
    const app = createApp(client, options.wrapDb ? options.wrapDb(db) : db, { now: () => current, fetch: oauthFetch });
    const server = app.listen(0, '127.0.0.1');
    t.after(() => new Promise(resolve => server.close(resolve)));
    await once(server, 'listening');
    const request = (path, { session, form, headers, ...init } = {}) => fetch('http://127.0.0.1:' + server.address().port + path, {
        redirect: 'manual', ...init, ...(form && { method: 'POST', body: new URLSearchParams(form) }),
        headers: { 'X-Forwarded-Proto': 'https', ...(session && { Cookie: session }), ...headers },
    });
    const startAuth = async () => {
        const response = await request('/auth/discord');
        assert.equal(response.status, 302);
        const target = new URL(response.headers.get('Location'));
        assert.equal(target.origin, 'https://discord.com');
        assert.equal(target.searchParams.get('scope'), 'identify guilds');
        assert.equal(target.searchParams.get('code_challenge_method'), 'S256');
        state.lastChallenge = target.searchParams.get('code_challenge');
        return { response, session: cookie(response), state: target.searchParams.get('state') };
    };
    const callback = (challenge, override) => request('/auth/discord/callback?' +
        new URLSearchParams({ code: 'fixture-code', state: override ?? challenge.state }), { session: challenge.session });
    const login = async (as = staff) => {
        oauthUser = as;
        const challenge = await startAuth();
        const response = await callback(challenge);
        assert.equal(response.status, 302);
        assert.equal(response.headers.get('Location'), '/account');
        assert.notEqual(cookie(response), challenge.session);
        return cookie(response);
    };
    return { db, seed, request, startAuth, callback, login, state, client, tick: amount => { current += amount; } };
}

test('OAuth state is session-bound, expires, cannot replay, and provides a rotated secure session', { skip: !enabled }, async t => {
    const { request, startAuth, callback, state, seed, tick } = await fixture(t);
    const first = await startAuth();
    assert.match(first.response.headers.get('Set-Cookie'), /^__Host-bandb\.sid=.*HttpOnly; Secure; SameSite=Lax/);
    assert.equal((await request('/auth/discord/callback?code=fixture-code', { session: first.session })).status, 400);
    assert.equal((await callback(first, randomToken())).status, 400);
    assert.equal((await callback({ ...first, session: undefined })).status, 400);
    assert.equal(state.oauthExchanges, 0);

    const responses = await Promise.all([callback(first), callback(first)]);
    assert.deepEqual(responses.map(reply => reply.status).sort(), [302, 400]);
    assert.equal(state.oauthExchanges, 1);
    const session = cookie(responses.find(reply => reply.status === 302));
    assert.notEqual(session, first.session);
    assert.equal((await request('/account', { session: first.session })).status, 302);
    const [rows] = await seed('SELECT data FROM TEST_SCHEMA.dashboard_sessions');
    assert.ok(rows.some(row => row.data?.user?.id === staff));
    const store = JSON.stringify(rows);
    assert.doesNotMatch(store, /fixture-access-token|fixture-refresh-token|unneeded@example.test/);
    const renewed = await startAuth();
    // Refresh the pre-auth session within its idle limit so the expired state is checked independently.
    await seed('UPDATE TEST_SCHEMA.dashboard_sessions SET idle_expires = idle_expires + 300000, absolute_expires = absolute_expires + 300000');
    tick(300001);
    assert.equal((await callback(renewed)).status, 400);
    assert.equal(state.oauthExchanges, 1);
});

test('session idle and absolute expiration, signature, CSRF, and logout are enforced', { skip: !enabled }, async t => {
    const { request, login, tick } = await fixture(t);
    let session = await login();
    const url = '/account';
    const account = await request(url, { session });
    const csrf = csrfToken(await account.text());
    assert.equal((await request(url, { session: session.slice(0, -2) + 'zz' })).status, 302);
    assert.equal((await request('/auth/logout', { session, form: {} })).status, 403);
    assert.equal((await request('/auth/logout', { session, form: { _csrf: csrf }, headers: { Origin: 'https://other.example.test' } })).status, 403);
    const logout = await request('/auth/logout', { session, form: { _csrf: csrf }, headers: { Origin: domain } });
    assert.equal(logout.status, 303);
    assert.match(logout.headers.get('Set-Cookie'), /^__Host-bandb\.sid=;/);
    assert.equal((await request(url, { session })).status, 302);

    session = await login();
    tick(4100);
    assert.equal((await request(url, { session })).status, 302);
    session = await login();
    for (let index = 0; index < 3; index++) {
        tick(3000);
        assert.equal((await request(url, { session })).status, 200);
    }
    tick(1100);
    assert.equal((await request(url, { session })).status, 302);
});

test('dashboard validates lookup inputs and restricts output, uploads, exports, and request rates', { skip: !enabled }, async t => {
    const { db, request, login, client } = await fixture(t, { limits: { search: 4 } });
    await changeStaff(db, client.config, owner, staff, true);
    await changeBan(db, staff, user, true, { reason: 'private reason', proof: 'https://example.test/private.png' });

    assert.equal((await request('/backend/search', { form: { userid: 'one' } })).status, 400);
    assert.equal((await db.run('SELECT hits FROM rate_limits')).length, 0);
    assert.equal((await request('/assets/bootstrap.min.css')).status, 200);
    assert.equal((await request('/assets/bootstrap.bundle.min.js')).status, 200);
    const invalid = await request('/backend/search', { method: 'POST',
        body: JSON.stringify({ userid: [user] }), headers: { 'Content-Type': 'application/json' } });
    assert.equal(invalid.status, 400);
    const oversized = await request('/backend/search', { form: { userid: 'a'.repeat(15000) } });
    assert.equal(oversized.status, 413);
    const upload = new FormData();
    upload.append('file', new Blob(['demo']), 'sample.txt');
    assert.equal((await request('/backend/search', { method: 'POST', body: upload })).status, 415);
    const publicCheck = await request('/api/checkuser/' + user);
    assert.equal(publicCheck.status, 200);
    assert.deepEqual(await publicCheck.json(), { active: true, userid: user });
    assert.equal(publicCheck.headers.get('X-Powered-By'), null);
    assert.equal(publicCheck.headers.get('X-Content-Type-Options'), 'nosniff');
    assert.ok(publicCheck.headers.get('Strict-Transport-Security'));
    assert.match(publicCheck.headers.get('Content-Security-Policy'), /frame-ancestors 'none'/);
    assert.doesNotMatch(publicCheck.headers.get('Content-Security-Policy'), /unsafe-inline|unsafe-eval/);
    const search = await request('/backend/search', { form: { userid: user } });
    assert.match(await search.text(), /has an active global ban/);
    assert.equal((await request('/api/fetchallbans')).status, 401);
    const regular = await login(user);
    assert.equal((await request('/api/banhistory/' + user, { session: regular })).status, 403);
    const staffSession = await login();
    const exportResponse = await request('/api/fetchallbans?limit=1', { session: staffSession });
    assert.equal(exportResponse.status, 200);
    const exported = await exportResponse.json();
    assert.equal(exported.items[0].reason, 'private reason');
    assert.equal(exported.nextBefore, null);
    const invalidLimit = await request('/api/fetchallbans?limit=101', { session: staffSession });
    assert.equal(invalidLimit.status, 400);
    const rejected = await request('/firewallgg/checkuser/' + user, { headers: { 'X-Forwarded-For': '1.2.3.4, 9.8.7.6' } });
    assert.equal(rejected.status, 200);
    const limited = await request('/firewallgg/checkuser/' + user);
    assert.equal(limited.status, 429);
    assert.ok(Number(limited.headers.get('Retry-After')) > 0);
});

test('guild ownership and channel scope are revalidated, and staff ban mutations require POST confirmation', { skip: !enabled }, async t => {
    const { db, request, login, state, client } = await fixture(t, { dmFails: true });
    await changeStaff(db, client.config, owner, staff, true);
    const session = await login();
    const guildPage = await request('/guild/' + guildId, { session });
    assert.equal(guildPage.status, 200);
    const csrf = csrfToken(await guildPage.text());
    const guildForm = { _csrf: csrf, autobans: '1', autounbans: '0', logging: channelId };
    const settingsPath = '/backend/guild/update/' + guildId;
    assert.equal((await request(settingsPath, { session, form: { ...guildForm, logging: outsiderChannelId } })).status, 400);
    assert.equal((await request(settingsPath, { session, form: guildForm })).status, 303);
    assert.equal((await guildSettings(db, guildId)).logging, channelId);
    state.guildOwner = user;
    assert.equal((await request('/guild/' + guildId, { session })).status, 403);
    assert.equal((await request(settingsPath, { session, form: guildForm })).status, 403);
    const newOwner = await login(user);
    assert.equal((await request('/guild/' + guildId, { session: newOwner })).status, 200);
    state.unavailable = true;
    assert.equal((await request('/guild/' + guildId, { session: newOwner })).status, 403);
    assert.ok(state.fetches >= 6);
    state.unavailable = false;
    const add = '/backend/bans/add';
    const ban = { userid: user, reason: 'Test reason', proof: 'https://example.test/evidence' };
    assert.equal((await request(add, { session: newOwner, form: { ...ban, _csrf: csrf } })).status, 403);
    assert.equal((await request(add, { session, form: ban })).status, 403);
    assert.equal((await request(add, { session, form: { ...ban, _csrf: csrf } })).status, 400);
    assert.equal((await request(add, { session, form: { ...ban, _csrf: csrf, confirm: 'yes' } })).status, 303);
    const active = await db.one('SELECT banid FROM bannedusers WHERE active_user = ?', [user]);
    const remove = '/backend/bans/remove/' + user;
    assert.equal((await request(remove, { session })).status, 405);
    assert.equal((await request(remove, { session, form: { _csrf: csrf, confirm: 'yes', banid: active.banid + 1 } })).status, 409);
    assert.equal((await request(remove, { session, form: { _csrf: csrf, confirm: 'yes', banid: active.banid } })).status, 303);
    assert.equal(await db.one('SELECT banid FROM bannedusers WHERE active_user = ?', [user]), undefined);
});

test('owned reports render untrusted text safely while failures stay generic', { skip: !enabled }, async t => {
    const { request, login, seed } = await fixture(t, {
        wrapDb: db => ({ ...db, one(sql, params) {
            if (sql === 'SELECT 1 FROM bannedusers WHERE active_user = ?') {
                throw Object.assign(new Error('private database driver message'), { code: 'ER_SIMULATED' });
            }
            return db.one(sql, params);
        } }),
    });
    const session = await login();
    const report = await request('/report', { session });
    const csrf = csrfToken(await report.text());
    const reason = '<b>Keep these tags as text</b> & preserve "quotes".';
    const submitted = await request('/backend/create/report', { session,
        form: { _csrf: csrf, userid: user, reason, proof: 'https://example.test/evidence' } });
    assert.equal(submitted.status, 303);
    const location = submitted.headers.get('Location');
    await seed('UPDATE TEST_SCHEMA.reports SET proof = ?', ['ftp://example.test/file']);
    const record = await request(location, { session });
    assert.equal(record.status, 200);
    const html = await record.text();
    assert.match(html, /&lt;b&gt;Keep these tags as text&lt;\/b&gt; &amp; preserve/);
    assert.doesNotMatch(html, /href="ftp:/);
    assert.doesNotMatch(html, /fixture-oauth-credential|fixture-access-token|fixture-refresh-token/);
    assert.equal((await request('/reports', { session })).status, 200);
    const stranger = await login(user);
    assert.equal((await request(location, { session: stranger })).status, 403);
    const failed = await request('/api/checkuser/' + user);
    assert.equal(failed.status, 500);
    assert.deepEqual(await failed.json(), { error: 'The request could not be completed.' });
});

test('dashboard rejects ineligible and duplicate appeals and applies the shared account limit', { skip: !enabled }, async t => {
    const { db, request, login, client } = await fixture(t, { limits: { appeal: 3 } });
    const session = await login(user);
    const csrf = csrfToken(await (await request('/account', { session })).text());
    const form = { _csrf: csrf, reason: 'Please review the ban.' };
    const path = '/backend/create/appeal';
    assert.equal((await request(path, { session, form })).status, 403);
    await changeStaff(db, client.config, owner, staff, true);
    await changeBan(db, staff, user, true, { reason: 'Moderation reason.', proof: 'https://example.test/file' });
    assert.equal((await request('/appeal', { session })).status, 200);
    const accepted = await request(path, { session, form });
    assert.equal(accepted.status, 303);
    assert.equal((await request(accepted.headers.get('Location'), { session })).status, 200);
    assert.equal((await request(path, { session, form })).status, 409);
    assert.equal((await request(path, { session, form })).status, 429);
    assert.equal((await db.run('SELECT appealid FROM appeals')).length, 1);
});

test('dashboard account limits apply across routes and leave logout available', { skip: !enabled }, async t => {
    const { request, login } = await fixture(t, { limits: { account: 1 } });
    const session = await login();
    const csrf = csrfToken(await (await request('/account', { session })).text());
    const throttled = await request('/reports', { session });
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get('Retry-After')) > 0);
    assert.equal((await request('/auth/logout', { session, form: { _csrf: csrf } })).status, 303);
});

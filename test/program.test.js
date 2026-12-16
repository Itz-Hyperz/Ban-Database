const test = require('node:test');
const assert = require('node:assert/strict');
const discord = require('discord.js');
const { Collection, ApplicationCommand } = discord;
const express = require('express');
const { readSettings } = require('../src/program');
const programHttp = require('../src/program/http');
const mountProgram = require('../src/program/mount');
const discordAdapter = require('../src/program/discord');
const { registerCommands } = require('../src/program/register-commands');
const { httpsUrl, logoUrl, token, tokenDigest, idList, identifier, isDiscordId } = require('../src/program/validation');

const guildId = '200000000000000001';
const roleId = '200000000000000002';
const botId = '200000000000000003';
const customerId = '200000000000000004';

test('program settings and identity validation', () => {
    assert.equal(readSettings({}, {}), null);
    const env = { PTD_PROGRAM_ENABLED: '1', PTD_SESSION_SECRET: 'test-only-placeholder-session-secret' };
    const config = { website: { domain: 'https://ptd.example' }, botOwners: [botId] };
    const settings = readSettings(config, env);
    assert.equal(settings.documentation, 'https://ptd.example/program/guide');
    assert.equal(settings.retentionDays, 30);
    assert.deepEqual(settings.trustedProxies, ['loopback']);
    assert.deepEqual(readSettings(config, { ...env, PTD_PROGRAM_TRUSTED_PROXY_IPS: '172.18.0.2, ::1, 172.18.0.2' }).trustedProxies,
        ['loopback', '172.18.0.2', '::1']);
    for (const invalidProxy of ['172.18.0.0/16', 'nginx', 'fe80::1%eth0']) {
        assert.throws(() => readSettings(config, { ...env, PTD_PROGRAM_TRUSTED_PROXY_IPS: invalidProxy }), /individual IPv4 or IPv6/);
    }
    assert.throws(() => readSettings(config, { ...env, PTD_PROGRAM_RETENTION_DAYS: '999' }));
    assert.throws(() => readSettings(config, { PTD_PROGRAM_ENABLED: '1' }));
    assert.throws(() => readSettings({ ...config, website: { domain: 'http://ptd.example' } }, env));
    assert.throws(() => readSettings({ ...config, botOwners: ['YOUR_USER_ID_HERE'] }, env));
    assert.throws(() => httpsUrl('https://user:password@ptd.example'));
    assert.throws(() => httpsUrl('javascript:alert(1)'));
    assert.throws(() => logoUrl('https://ptd.example/logo.svg'));
    assert.equal(logoUrl('https://ptd.example/logo.png'), 'https://ptd.example/logo.png');
    assert.deepEqual(idList(roleId + ',' + roleId, 2), [roleId]);
    assert.throws(() => idList('99999999999999999999', 2));
    assert.throws(() => identifier('example\n'));
    assert.equal(isDiscordId(botId + '\n'), false);
    const proof = token('ptd_proof_');
    assert.equal(tokenDigest(proof, 'ptd_proof_').length, 32);
    assert.throws(() => tokenDigest(proof + '\n', 'ptd_proof_'));
    assert.throws(() => tokenDigest(proof, 'ptd_store_', 401), { code: 'invalid_credential' });
});

test('program startup cannot block or take over an existing route', async t => {
    const app = express();
    let rejectSetup;
    const setup = new Promise((resolve, reject) => { rejectSetup = reject; });
    const startup = mountProgram({}, app, () => setup);
    app.get('/existing', (req, res) => res.send('Existing service'));
    const server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    t.after(async () => {
        server.closeAllConnections?.();
        await new Promise(resolve => server.close(resolve));
    });
    const origin = 'http://127.0.0.1:' + server.address().port;
    assert.equal(await (await fetch(origin + '/existing')).text(), 'Existing service');
    rejectSetup(new Error('Fixture startup failure'));
    await startup;
    assert.equal(await (await fetch(origin + '/existing')).text(), 'Existing service');
    assert.equal(app.locals.programEnabled, undefined);
});

test('program slash schemas serialize through Discord.js 13', () => {
    for (const name of ['affiliate', 'partner', 'organization', 'customer']) {
        const command = require('../src/commands/slash/' + name);
        const transformed = command.info.options.map(option => ApplicationCommand.transformOption(option));
        for (const option of transformed) {
            assert.equal(option.type, 1);
            let optional = false;
            for (const input of option.options) {
                if (!input.required) optional = true;
                else assert.equal(optional, false, 'required options precede optional options');
            }
        }
        assert.equal(command.info.dmPermission, false);
        if (name === 'partner') assert.ok(!transformed.some(option => option.name === 'add'));
        if (name === 'customer') assert.deepEqual(transformed.map(option => option.name), ['check', 'affiliations']);
    }
});

test('program login accepts HTTPS from the configured proxy and still requires a secure cookie', async t => {
    const config = { website: { domain: 'https://ptd.example', oauthId: botId, oauthToken: 'test-oauth-token' }, botOwners: [botId] };
    const settings = readSettings(config, {
        PTD_PROGRAM_ENABLED: '1', PTD_SESSION_SECRET: 'test-only-placeholder-session-secret', PTD_PROGRAM_TRUSTED_PROXY_IPS: '172.18.0.2'
    });
    const app = express();
    let peerIp = '172.18.0.3';
    app.use((req, res, next) => {
        // Stand in for a connection from a separate proxy container.
        Object.defineProperty(req.socket, 'remoteAddress', { value: peerIp, configurable: true });
        next();
    });
    app.use(programHttp({ config, program: { db: { query: async () => [] }, settings } }));
    const server = await new Promise(resolve => {
        const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    });
    t.after(() => new Promise(resolve => server.close(resolve)));
    const url = 'http://127.0.0.1:' + server.address().port + '/program/auth/discord';
    const get = protocol => fetch(url, {
        redirect: 'manual', headers: { Connection: 'close', 'X-Forwarded-Proto': protocol }
    });

    const untrusted = await get('https');
    assert.equal(untrusted.status, 403);
    assert.equal(await untrusted.text(), 'Open this page over HTTPS.');
    assert.equal(untrusted.headers.has('set-cookie'), false);
    peerIp = '172.18.0.2';
    assert.equal((await get('http')).status, 403);
    const secure = await get('https');
    assert.equal(secure.status, 302);
    assert.match(secure.headers.get('set-cookie'), /^__Host-ptd-program=.*; Secure(?:;|$)/);
});

test('the program registers its four global commands before gateway ready and reports individual failures', async () => {
    const posted = [];
    const errors = [];
    const summaries = [];
    const client = { api: {
        applications(id) {
            if (id === '@me') return { get: async () => ({ id: botId }) };
            assert.equal(id, botId);
            return { commands: { post: async ({ data }) => {
                posted.push(data);
                if (data.name === 'partner') throw Object.assign(new Error('Private error details'), { httpStatus: 403, code: 50001 });
            } } };
        }
    } };
    const registered = await registerCommands(client, { error: value => errors.push(value), info: value => summaries.push(value) });
    assert.deepEqual(posted.map(command => command.name), ['affiliate', 'partner', 'organization', 'customer']);
    assert.ok(posted.every(command => command.dm_permission === false));
    assert.deepEqual(registered, ['/affiliate', '/organization', '/customer']);
    assert.deepEqual(errors, ['[PTD Program] Could not register /partner. HTTP 403, code 50001']);
    assert.deepEqual(summaries, ['[PTD Program] Registered 3/4 global Discord commands.']);
});

test('report posting adds a staff review link without waiting for verification setup', async () => {
    const calls = [];
    const messages = [];
    let finish;
    const verificationPending = new Promise(resolve => { finish = resolve; });
    const client = {
        discord, config: { reportLogs: guildId }, program: { settings: { origin: 'https://ptd.example' }, checks: {
            linkReport: async id => { calls.push(id); await verificationPending; }
        } }
    };
    const embed = new discord.MessageEmbed().setFooter({ text: 'Report ID: 21' });
    const buttons = new discord.MessageActionRow().addComponents(new discord.MessageButton()
        .setCustomId('acceptReport').setLabel('Accept').setStyle('SUCCESS'));
    const deliver = require('../src/program/report-delivery');
    const channel = { send: async value => { messages.push(value); return value; } };
    client.channels = { cache: new Map([[guildId, channel]]) };
    const legacy = await deliver({ discord }, channel, embed, buttons);
    assert.equal(legacy.components[0].components.length, 1);
    const interaction = { message: { embeds: [embed] }, update: async value => value };
    assert.equal((await require('../src/components/reportConfirm')(client, null, interaction)).ephemeral, true);
    const websiteEmbed = new discord.MessageEmbed().setFooter({ text: 'Report ID: 22' });
    await require('../src/dashboard/backend').post(client, websiteEmbed, buttons, 'report');
    for (const [index, id] of [21, 22].entries()) {
        const uploaded = messages[index + 1];
        assert.equal(uploaded.components[0].components[0].customId, 'acceptReport');
        assert.ok(uploaded.components[1].components[0].url.endsWith('/program/report-review/' + id + '#check-customer'));
        assert.ok(uploaded.components[1].components[1].url.endsWith('/program/report-review/' + id + '?affiliations=1#affiliations'));
    }
    assert.deepEqual(calls, [21, 22]);
    finish();
});

test('customer command responses are ephemeral', async () => {
    const command = require('../src/commands/slash/customer');
    const deferred = [];
    const replies = [];
    const interaction = {
        user: { id: botId },
        options: { getString: () => null, getInteger: name => name === 'case' ? 21 : null, getSubcommand: () => 'affiliations' },
        deferReply: async value => { deferred.push(value); },
        editReply: async value => { replies.push(value); }
    };
    await command.run({ config: { themeColor: '#ffffff' }, program: { settings: { origin: 'https://ptd.example' },
        checks: { reportAffiliations: async () => ({ rows: [], page: 1, more: false }) } } }, null, interaction);
    assert.deepEqual(deferred, [{ ephemeral: true }]);
    assert.match(replies[0].embeds[0].description, /purchase history is unknown/);
    assert.deepEqual(replies[0].allowedMentions.parse, []);
    interaction.options.getSubcommand = () => 'check';
    interaction.options.getString = name => ({ organization: 'example-studio', product: 'example-editor', source: 'store' })[name] ?? null;
    interaction.options.getBoolean = () => true;
    await command.run({ config: { themeColor: '#ffffff' }, program: { settings: { origin: 'https://ptd.example' }, checks: {
        reportCheck: async (...args) => {
            assert.deepEqual(args, [21, botId, 'example-studio', 'example-editor', 'store', true]);
            return { name: 'Example Studio', tier: 'affiliate', product: 'example-editor', source: 'store',
                status: 'awaiting_consent', path: '/program/report-requests/21' };
        }
    } } }, null, interaction);
    assert.deepEqual(deferred[1], { ephemeral: true });
    assert.match(replies[1].embeds[0].fields[0].value, /\/program\/report-requests\/21/);
});

test('Discord adapter only fetches the bot and one authorized member and treats missing evidence as inconclusive', async () => {
    const fetched = [];
    let available = true;
    let roles = new Collection([[roleId, { id: roleId }]]);
    let outcome = 'match';
    const guild = {
        get available() { return available; },
        roles: { fetch: async () => roles },
        members: { async fetch(options) {
            fetched.push(options);
            if (options.user === botId) return {};
            if (outcome === 'missing') throw Object.assign(new Error(), { code: 10007 });
            if (outcome === 'error') throw Object.assign(new Error(), { code: 50001 });
            return { roles: { cache: outcome === 'match' ? roles : new Collection() } };
        } }
    };
    const adapter = discordAdapter({ guilds: { cache: new Map([[guildId, guild]]) }, user: { id: botId } });
    assert.equal((await adapter.health(guildId, [roleId])).ok, true);
    assert.deepEqual(fetched, [{ user: botId, force: true, cache: false }]);
    assert.equal(await adapter.verify(guildId, [roleId], customerId), 'verified');
    assert.deepEqual(fetched.at(-1), { user: customerId, force: true, cache: false });
    outcome = 'different role';
    assert.equal(await adapter.verify(guildId, [roleId], customerId), 'not_confirmed');
    outcome = 'missing';
    assert.equal(await adapter.verify(guildId, [roleId], customerId), 'not_confirmed');
    outcome = 'error';
    assert.equal(await adapter.verify(guildId, [roleId], customerId), 'unavailable');
    const count = fetched.length;
    roles = new Collection();
    assert.equal(await adapter.verify(guildId, [roleId], customerId), 'unavailable');
    assert.equal(fetched.length, count);
    available = false;
    assert.equal((await adapter.health(guildId, [roleId])).ok, false);
});

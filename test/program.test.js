const test = require('node:test');
const assert = require('node:assert/strict');
const discord = require('discord.js');
const { Collection, ApplicationCommand } = discord;
const { readSettings } = require('../src/program');
const discordAdapter = require('../src/program/discord');
const { httpsUrl, logoUrl, token, tokenDigest, idList } = require('../src/program/validation');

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
    const proof = token('ptd_proof_');
    assert.equal(tokenDigest(proof, 'ptd_proof_').length, 32);
    assert.throws(() => tokenDigest(proof, 'ptd_store_', 401), { code: 'invalid_credential' });
});

test('program slash schemas serialize through Discord.js 13', () => {
    for (const name of ['affiliate', 'partner', 'organization']) {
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
    }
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

test('Discord appeal confirmation sends scoped links without disclosing case verification outcomes', async () => {
    const embed = new discord.MessageEmbed().setTitle('Confirm Appeal').setFooter({ text: 'Appeal ID: 38' });
    let posted;
    let reply;
    const client = {
        discord, config: { appealLogs: guildId }, program: { settings: { origin: 'https://ptd.example' } },
        channels: { cache: new Map([[guildId, { send: async value => { posted = value; } }]]) }
    };
    const interaction = { message: { embeds: [embed] }, update: async value => { reply = value; } };
    await require('../src/components/appealConfirm')(client, null, interaction);
    assert.match(posted.embeds[0].fields[0].value, /\/program\/review\/38/);
    assert.equal(posted.components[0].components.length, 3);
    assert.match(reply.content, /\/program\/appeals\/38/);
    assert.equal(reply.ephemeral, true);
    assert.equal(embed.fields.length, 0);
});

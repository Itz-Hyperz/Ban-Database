const assert = require('node:assert/strict');
const test = require('node:test');
const { AuditLogEvent, ChannelType, Collection, MessageFlagsBitField, PermissionFlagsBits } = require('discord.js');
const { database, enabled } = require('./database');
const { enforce, sendGuildLog, guildSettings, inviteURL } = require('../src/discord-access');
const { isBanned, changeBan, changeStaff, submit, decide } = require('../src/moderation');
const handleInteraction = require('../src/events/interactionCreate');
const { reviewMessage } = require('../src/notifications');

const bot = '100000000000000001';
const owner = '100000000000000002';
const staff = '100000000000000003';
const user = '100000000000000004';
const other = '100000000000000005';
const guildId = '100000000000000006';
const channelId = '100000000000000007';
const reason = 'Moderation reason with "quotes".';
const proof = 'https://example.test/evidence';

function discord() {
    const state = { owner, local: null, adds: new Collection(), removes: new Collection(),
        sent: 0, applied: 0, removed: 0, auditFailure: false, auditId: 100000000000000100n, permitted: true };
    const channel = { id: channelId, guildId, type: ChannelType.GuildText, name: 'Log',
        permissionsFor: () => ({ has: () => true }), send: async () => { state.sent++; } };
    const guild = {
        id: guildId, get ownerId() { return state.owner; },
        channels: { fetch: async id => id === channelId ? channel : { ...channel, guildId: other } },
        members: {
            fetchMe: async () => ({ permissions: { has: () => state.permitted } }),
            fetch: async () => ({ bannable: true }),
            async ban(id, { reason: auditReason }) {
                state.applied++;
                state.local = { reason: auditReason };
                const idValue = String(++state.auditId);
                state.adds.set(idValue, { targetId: id, executorId: bot, reason: auditReason, id: idValue });
            },
            async unban(id) {
                state.removed++;
                state.local = null;
                const idValue = String(++state.auditId);
                state.removes.set(idValue, { targetId: id, executorId: bot, id: idValue });
            },
        },
        bans: { fetch: async () => {
            if (state.local) return state.local;
            throw Object.assign(new Error('Unknown ban'), { code: 10026 });
        } },
        async fetchAuditLogs({ type }) {
            if (state.auditFailure) throw Object.assign(new Error('simulated API error'), { code: 50013 });
            return { entries: type === AuditLogEvent.MemberBanAdd ? state.adds : state.removes };
        },
    };
    const client = {
        user: { id: bot },
        config: { botOwners: [owner], themeColor: '#010203', reportLogs: channelId, appealLogs: channelId,
            limits: { discord: 25, report: 2, appeal: 2 } },
        users: { fetch: async () => ({ send: async () => {} }) },
        guilds: { cache: new Map([[guild.id, guild]]), fetch: async () => guild },
        channels: { fetch: async () => ({ ...channel, guild }) },
    };
    return { client, guild, state };
}

function interaction({ type = 'button', actor = user, customId, commandName, channel = channelId, data = {}, author = bot } = {}) {
    const values = { replies: [] };
    return Object.assign(values, {
        customId, commandName, channelId: channel, guildId, user: { id: actor },
        message: { author: { id: author }, flags: new MessageFlagsBitField() },
        fields: { getTextInputValue: name => data[name] },
        options: { getString: name => data[name], getBoolean: name => data[name] },
        inGuild: () => true, isRepliable: () => true, isChatInputCommand: () => type === 'command',
        isButton: () => type === 'button', isModalSubmit: () => type === 'modal', isStringSelectMenu: () => type === 'select',
        async reply(reply) { values.replies.push(reply); values.replied = true; },
        async showModal(modal) { values.modal = modal.toJSON(); values.replied = true; },
        async deferReply() { values.deferred = true; },
        async deferUpdate() { values.deferred = true; },
        async followUp(reply) { values.replies.push(reply); },
        async editReply(reply) { values.replies.push(reply); },
    });
}

test('settings and delivery enforce channel scope and current guild ownership', { skip: !enabled }, async t => {
    const { db, prepare } = await database(t);
    await prepare();
    const { client, guild, state } = discord();
    await guildSettings(db, guildId);
    const submit = actor => interaction({ actor, type: 'modal', customId: 'settings:logging', data: { channel: other } });
    await handleInteraction(client, db, submit(owner));
    assert.equal((await guildSettings(db, guildId)).logging, 'none');
    await db.run('UPDATE guilds SET logging = ? WHERE guildid = ?', [other, guildId]);
    await sendGuildLog(db, guild, await guildSettings(db, guildId), { content: 'Private event' });
    assert.equal(state.sent, 0);
    assert.equal((await guildSettings(db, guildId)).logging, 'none');
    const valid = interaction({ actor: owner, type: 'modal', customId: 'settings:logging', data: { channel: channelId } });
    await handleInteraction(client, db, valid);
    assert.equal((await guildSettings(db, guildId)).logging, channelId);
    await sendGuildLog(db, guild, await guildSettings(db, guildId), { content: 'Configured event' });
    assert.equal(state.sent, 1);

    state.owner = other;
    const denied = interaction({ actor: staff, customId: 'settings:bans' });
    await handleInteraction(client, db, denied);
    assert.match(denied.replies[0].content, /requires current guild ownership/);
    assert.equal((await guildSettings(db, guildId)).autobans, 0);
    await handleInteraction(client, db, interaction({ actor: other, customId: 'settings:bans' }));
    assert.equal((await guildSettings(db, guildId)).autobans, 1);
});

test('Discord submissions bind drafts to their authors, verify appeal eligibility, and enforce review authority', { skip: !enabled }, async t => {
    const { db, prepare } = await database(t);
    await prepare();
    const { client } = discord();
    const openAppeal = interaction({ type: 'modal', customId: 'submit:appeal', data: { reason } });
    await handleInteraction(client, db, openAppeal);
    assert.match(openAppeal.replies[0].content, /active ban/);

    const modal = interaction({ actor: user, type: 'modal', customId: 'submit:report', data: { userid: other, reason, proof } });
    await handleInteraction(client, db, modal);
    const confirmId = modal.replies[0].components[0].components[0].data.custom_id;
    const thief = interaction({ actor: other, customId: confirmId });
    await handleInteraction(client, db, thief);
    assert.match(thief.replies[0].content, /expired or has already been used/);
    assert.equal((await db.run('SELECT reportid FROM reports')).length, 0);

    const confirmation = interaction({ customId: confirmId });
    await handleInteraction(client, db, confirmation);
    const report = await db.one('SELECT reportid, reason FROM reports');
    assert.equal(report.reason, reason);
    await handleInteraction(client, db, interaction({ customId: confirmId }));
    assert.equal((await db.run('SELECT reportid FROM reports')).length, 1);
    const reviewId = `review:accept:report:${report.reportid}`;
    const reviewer = interaction({ actor: other, type: 'modal', customId: reviewId, data: { reason, proof } });
    await handleInteraction(client, db, reviewer);
    assert.match(reviewer.replies[0].content, /requires database staff access/);
    assert.equal(await isBanned(db, other), false);

    await changeStaff(db, client.config, owner, staff, true);
    const wrongChannel = interaction({ actor: staff, type: 'modal', channel: other, customId: reviewId, data: { reason, proof } });
    await handleInteraction(client, db, wrongChannel);
    assert.equal(await isBanned(db, other), false);
    const wrongAuthor = interaction({ actor: staff, type: 'modal', author: other, customId: reviewId, data: { reason, proof } });
    await handleInteraction(client, db, wrongAuthor);
    assert.equal(await isBanned(db, other), false);
    await handleInteraction(client, db, interaction({ actor: staff, type: 'modal', customId: reviewId, data: { reason, proof } }));
    assert.equal(await isBanned(db, other), true);
    const replay = interaction({ actor: staff, type: 'modal', customId: reviewId, data: { reason, proof } });
    await handleInteraction(client, db, replay);
    assert.match(replay.replies[0].content, /no longer pending/);
    const privateReview = reviewMessage(client, 'report', { recordId: 1, reason, userid: other, reportedby: user, proof });
    const publicLog = reviewMessage(client, 'report', { recordId: 1, reason, userid: other, reportedby: user, proof }, false);
    assert.match(JSON.stringify(privateReview), /Moderation reason/);
    assert.doesNotMatch(JSON.stringify(publicLog), /Moderation reason|example\.test/);
});

test('Discord rechecks an appeal at confirmation and only permits an authorized decision', { skip: !enabled }, async t => {
    const { db, prepare } = await database(t);
    await prepare();
    const { client } = discord();
    await changeStaff(db, client.config, owner, staff, true);
    await changeBan(db, staff, user, true, { reason, proof });
    const modal = interaction({ type: 'modal', customId: 'submit:appeal', data: { reason } });
    await handleInteraction(client, db, modal);
    const confirmId = modal.replies[0].components[0].components[0].data.custom_id;
    await changeBan(db, staff, user, false);
    const denied = interaction({ customId: confirmId });
    await handleInteraction(client, db, denied);
    assert.match(denied.replies[0].content, /active ban/);
    const laterBan = await changeBan(db, staff, user, true, { reason, proof });
    const changed = interaction({ customId: confirmId });
    await handleInteraction(client, db, changed);
    assert.match(changed.replies[0].content, /ban has changed/);
    const entry = await submit(db, 'appeal', user, { reason });
    const reviewId = `review:accept:appeal:${entry.recordId}`;
    const invalid = interaction({ type: 'modal', actor: staff, customId: reviewId, data: { banid: String(laterBan.banid + 1) } });
    await handleInteraction(client, db, invalid);
    assert.match(invalid.replies[0].content, /differs from the ban being appealed/);
    const accepted = interaction({ type: 'modal', actor: staff, customId: reviewId, data: { banid: String(laterBan.banid) } });
    await handleInteraction(client, db, accepted);
    assert.equal(await isBanned(db, user), false);
    await assert.rejects(decide(db, 'appeal', entry.recordId, staff, true), { status: 409 });
});

test('Discord ban reversal requires an attributed bot action and preserves independent local bans', { skip: !enabled }, async t => {
    const { db, prepare } = await database(t);
    await prepare();
    const { client, guild, state } = discord();
    await changeStaff(db, client.config, owner, staff, true);
    let ban = await changeBan(db, staff, user, true, { reason, proof });
    state.local = { reason: 'Existing independent moderation' };
    assert.equal(await enforce(client, db, guild, ban, 'ban'), false);
    await changeBan(db, staff, user, false);
    assert.equal(await enforce(client, db, guild, ban, 'unban'), false);
    assert.equal(state.applied, 0);
    assert.equal(state.removed, 0);

    state.local = null;
    ban = await changeBan(db, staff, user, true, { reason, proof });
    const both = await Promise.all([enforce(client, db, guild, ban, 'ban'), enforce(client, db, guild, ban, 'ban')]);
    assert.deepEqual(both.sort(), [false, true]);
    await changeBan(db, staff, user, false);
    state.auditFailure = true;
    await assert.rejects(enforce(client, db, guild, ban, 'unban'), { code: 50013 });
    assert.equal(state.removed, 0);
    state.auditFailure = false;
    assert.equal(await enforce(client, db, guild, ban, 'unban'), true);
    assert.equal(state.removed, 1);
    assert.equal(await enforce(client, db, guild, ban, 'unban'), false);

    ban = await changeBan(db, staff, user, true, { reason, proof });
    assert.equal(await enforce(client, db, guild, ban, 'ban'), true);
    const id = String(++state.auditId);
    state.adds.set(id, { id, targetId: user, executorId: other, reason: state.local.reason });
    await changeBan(db, staff, user, false);
    assert.equal(await enforce(client, db, guild, ban, 'unban'), false);
    assert.equal(state.removed, 1);
    assert.equal((await db.run('SELECT guildid FROM ban_enforcement')).length, 1);
});

test('invitation grants the required Discord permissions without Administrator', () => {
    const permissions = BigInt(new URL(inviteURL(bot)).searchParams.get('permissions'));
    assert.equal(permissions & PermissionFlagsBits.Administrator, 0n);
    for (const permission of ['ViewChannel', 'SendMessages', 'EmbedLinks', 'BanMembers', 'ViewAuditLog']) {
        assert.ok(permissions & PermissionFlagsBits[permission]);
    }
});

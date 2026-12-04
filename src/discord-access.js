const { ChannelType, PermissionFlagsBits, AuditLogEvent } = require('discord.js');
const { RequestError, id, isId, isOwner, randomToken, log } = require('./security');
const { lockSubject, activeBan, afterCommit, audit } = require('./moderation');

const logPermissions = [PermissionFlagsBits.ViewChannel, PermissionFlagsBits.SendMessages, PermissionFlagsBits.EmbedLinks];
const invitePermissions = [...logPermissions, PermissionFlagsBits.BanMembers, PermissionFlagsBits.ViewAuditLog]
    .reduce((total, value) => total | value, 0n);
const inviteURL = clientId => `https://discord.com/oauth2/authorize?client_id=${id(clientId)}&permissions=${invitePermissions}&scope=bot%20applications.commands`;

async function currentGuild(client, guildId) {
    return client.guilds.fetch({ guild: id(guildId), force: true });
}

async function requireGuildOwner(client, guildId, actor, allowBotOwners = false) {
    let guild;
    try {
        guild = await currentGuild(client, guildId);
    } catch (error) {
        log('guild_authorization_unavailable', error, { guildId });
        throw new RequestError(403, 'Current guild ownership could not be verified.');
    }
    if (guild.id !== guildId || (guild.ownerId !== actor && !(allowBotOwners && isOwner(client.config, actor)))) {
        throw new RequestError(403, 'This operation requires current guild ownership.');
    }
    return guild;
}

async function loggingChannel(guild, channelId) {
    if (!isId(channelId)) return null;
    try {
        const channel = await guild.channels.fetch(channelId, { force: true });
        if (channel?.guildId !== guild.id || ![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(channel.type)) return null;
        const bot = await guild.members.fetchMe({ force: true });
        return channel.permissionsFor(bot)?.has(logPermissions) ? channel : null;
    } catch (error) {
        if ([10003, 50001, 50013, 'GuildChannelUnowned'].includes(error.code)) return null;
        throw error;
    }
}

async function validateLogging(guild, value) {
    if (value === 'none') return value;
    if (!await loggingChannel(guild, id(value))) throw new RequestError(400, 'Select a text channel this bot can use in this guild.');
    return value;
}

async function guildSettings(db, guildId) {
    id(guildId);
    await db.run(`INSERT INTO guilds (guildid) VALUES (?) ON DUPLICATE KEY UPDATE guildid = guildid`, [guildId]);
    return db.one('SELECT guildid, autobans, autounbans, logging FROM guilds WHERE guildid = ?', [guildId]);
}

async function sendGuildLog(db, guild, settings, message) {
    if (settings.logging === 'none') return;
    const channel = await loggingChannel(guild, settings.logging);
    if (!channel) {
        await db.run("UPDATE guilds SET logging = 'none' WHERE guildid = ? AND logging = ?", [guild.id, settings.logging]);
        log('guild_logging_disabled', null, { guildId: guild.id });
        return;
    }
    await channel.send({ ...message, allowedMentions: { parse: [] } });
}

async function existingBan(guild, userId) {
    try {
        return await guild.bans.fetch({ user: userId, force: true, cache: false });
    } catch (error) {
        if (error.code === 10026) return null; // Unknown Ban
        throw error;
    }
}

function auditReason(enforcement) {
    return `Ban-Database enforcement ${enforcement.ban_id}:${enforcement.marker}`;
}

async function attributable(client, guild, ban, enforcement) {
    const reason = auditReason(enforcement);
    if (ban?.reason !== reason) return false;

    // If the matching entry is missing, outside Discord's window, or superseded, leave the local ban alone.
    const [adds, removes] = await Promise.all([
        guild.fetchAuditLogs({ type: AuditLogEvent.MemberBanAdd, limit: 100 }),
        guild.fetchAuditLogs({ type: AuditLogEvent.MemberBanRemove, limit: 100 }),
    ]);
    const newest = entries => entries.filter(entry => entry.targetId === enforcement.userid)
        .sort((a, b) => BigInt(a.id) > BigInt(b.id) ? -1 : 1).first();
    const add = newest(adds.entries);
    const remove = newest(removes.entries);
    return add?.executorId === client.user.id && add.reason === reason &&
        (!remove || BigInt(remove.id) < BigInt(add.id));
}

async function enforce(client, db, guild, ban, action, actor = client.user.id) {
    return db.transaction(async tx => {
        await lockSubject(tx, ban.userid);
        const current = await activeBan(tx, ban.userid);
        const banAction = action === 'ban' || action === 'keep';
        const moderator = actor === client.user.id ? null : await requireGuildModerator(guild, actor);
        if (moderator?.id === ban.userid) return false;
        if (banAction ? (action === 'ban' ? current?.banid !== ban.banid : Boolean(current)) :
            (action === 'unban' && Boolean(current))) return false;

        const bot = await guild.members.fetchMe({ force: true });
        if (!bot.permissions.has(PermissionFlagsBits.BanMembers)) return false;
        const local = await existingBan(guild, ban.userid);

        if (banAction) {
            if (local) return false;
            if (ban.userid === guild.ownerId || ban.userid === client.user.id) return false;
            try {
                const member = await guild.members.fetch({ user: ban.userid, force: true });
                if (!member.bannable || (moderator && moderator.id !== guild.ownerId &&
                    moderator.roles.highest.comparePositionTo(member.roles.highest) <= 0)) return false;
            } catch (error) {
                if (error.code !== 10007) throw error; // A ban is valid for a departed member.
            }
            const record = { ban_id: ban.banid, marker: randomToken() };
            const reason = action === 'ban' ? auditReason(record) : 'Independent local ban requested by a guild moderator';
            await guild.members.ban(ban.userid, { reason });
            if (action === 'ban') {
                await tx.run(`INSERT INTO ban_enforcement (guildid, userid, ban_id, marker, enforced_at)
                    VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3)) ON DUPLICATE KEY UPDATE ban_id = ?, marker = ?,
                    enforced_at = UTC_TIMESTAMP(3)`, [guild.id, ban.userid, ban.banid, record.marker, ban.banid, record.marker]);
            }
        } else {
            const tracked = await tx.one('SELECT ban_id, marker, userid FROM ban_enforcement WHERE guildid = ? AND userid = ?',
                [guild.id, ban.userid]);
            if (!tracked || tracked.ban_id !== ban.banid || !bot.permissions.has(PermissionFlagsBits.ViewAuditLog) ||
                !await attributable(client, guild, local, tracked)) return false;
            // A final forced read narrows the race with independent moderation on Discord.
            if ((await existingBan(guild, ban.userid))?.reason !== auditReason(tracked)) return false;
            await guild.members.unban(ban.userid, 'Reverse attributed Ban-Database enforcement');
            await tx.run('DELETE FROM ban_enforcement WHERE guildid = ? AND userid = ?', [guild.id, ban.userid]);
        }
        await audit(tx, `guild_${action}`, actor, ban.userid, ban.banid);
        return true;
    });
}

async function requireGuildModerator(guild, actor) {
    const member = await guild.members.fetch({ user: id(actor), force: true });
    if (!member.permissions.has(PermissionFlagsBits.BanMembers)) {
        throw new RequestError(403, 'This operation requires Ban Members permission in this guild.');
    }
    return member;
}

async function serviceLog(client, channelId, message) {
    if (!channelId) return;
    const channel = await client.channels.fetch(channelId, { force: true });
    if (!channel?.guild || !await loggingChannel(channel.guild, channelId)) {
        throw new RequestError(503, 'The configured Discord log channel is unavailable.');
    }
    await channel.send({ ...message, allowedMentions: { parse: [] } });
}

async function notifyGuilds(client, db, work) {
    const rows = await db.run('SELECT guildid, autobans, autounbans, logging FROM guilds');
    for (const settings of rows) {
        const guild = client.guilds.cache.get(settings.guildid);
        if (guild) await afterCommit('guild_notification_failed', () => work(guild, settings), { guildId: guild.id });
    }
}

module.exports = { inviteURL, currentGuild, requireGuildOwner, requireGuildModerator, loggingChannel,
    validateLogging, guildSettings, sendGuildLog, enforce, serviceLog, notifyGuilds, attributable };

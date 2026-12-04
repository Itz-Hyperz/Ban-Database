const { ActionRowBuilder, ButtonBuilder, ButtonStyle, EmbedBuilder } = require('discord.js');
const { evidenceURL, isId } = require('./security');
const { afterCommit } = require('./moderation');
const { enforce, notifyGuilds, sendGuildLog, serviceLog } = require('./discord-access');

function baseEmbed(client, title) {
    return new EmbedBuilder().setColor(client.config.themeColor).setTitle(title);
}

function button(customId, label, style) {
    return new ButtonBuilder().setCustomId(customId).setLabel(label).setStyle(style);
}

function reviewMessage(client, kind, row, showDetails = true) {
    const embed = baseEmbed(client, kind === 'report' ? 'Report submitted' : 'Appeal submitted')
        .setFooter({ text: `Record #${row.recordId}` });
    if (showDetails) {
        embed.setDescription(row.reason.slice(0, 1000)).addFields({ name: 'Discord user ID', value: row.userid || row.userId });
        if (kind === 'report') {
            embed.addFields({ name: 'Reporter ID', value: row.reportedby || row.actor });
            if (row.proof) embed.addFields({ name: 'Evidence', value: row.proof.slice(0, 1000) });
        }
        if (kind === 'appeal' && row.ban_id !== null) {
            embed.addFields({ name: 'Ban ID', value: String(row.ban_id) });
        }
    } else {
        embed.setDescription(`Database staff can open the full submission with /review kind:${kind} id:${row.recordId}.`);
    }
    return {
        embeds: [embed],
        components: [new ActionRowBuilder().addComponents(
            button(`review:accept:${kind}:${row.recordId}`, 'Accept', ButtonStyle.Success),
            button(`review:deny:${kind}:${row.recordId}`, 'Deny', ButtonStyle.Danger))],
    };
}

function postReview(client, kind, row) {
    const channelId = kind === 'report' ? client.config.reportLogs : client.config.appealLogs;
    return afterCommit('review_notification_failed',
        () => serviceLog(client, channelId, reviewMessage(client, kind, row, false)), { recordId: row.recordId });
}

function banMessage(client, ban, active) {
    const embed = baseEmbed(client, active ? 'Global ban' : 'Global ban removed')
        .addFields({ name: 'Discord user ID', value: ban.userid })
        .setFooter({ text: `Ban #${ban.banid}` });
    return { embeds: [embed] };
}

function guildBanMessage(client, ban, active, changed) {
    const message = banMessage(client, ban, active);
    const action = active ? (changed ? 'release' : 'ban') : (changed ? 'keep' : 'unban');
    const labels = { ban: 'Apply local ban', release: 'Reverse bot-issued ban', keep: 'Keep local ban', unban: 'Reverse bot-issued ban' };
    message.components = [new ActionRowBuilder().addComponents(button(`local:${action}:${ban.banid}`,
        labels[action], ButtonStyle.Secondary))];
    return message;
}

async function dm(client, userId, message) {
    if (!isId(userId)) return;
    await afterCommit('discord_dm_failed', async () => {
        const user = await client.users.fetch(userId);
        await user.send({ ...message, allowedMentions: { parse: [] } });
    }, { userId });
}

async function postBan(client, db, ban, active) {
    const privateMessage = banMessage(client, ban, active);
    privateMessage.embeds[0].setDescription(ban.reason.slice(0, 1000));
    const proof = evidenceURL(ban.proof);
    if (proof) privateMessage.embeds[0].setURL(proof);
    await dm(client, ban.userid, privateMessage);
    await afterCommit('global_notification_failed', () => notifyGuilds(client, db, async (guild, settings) => {
        let changed = false;
        if (active && settings.autobans) {
            changed = Boolean(await afterCommit('guild_ban_failed', async () => {
                try {
                    await guild.members.fetch({ user: ban.userid, force: true });
                } catch (error) {
                    if (error.code === 10007) return false;
                    throw error;
                }
                return enforce(client, db, guild, ban, 'ban');
            }, { guildId: guild.id, recordId: ban.banid }));
        }
        if (!active && settings.autounbans) {
            changed = Boolean(await afterCommit('guild_unban_failed',
                () => enforce(client, db, guild, ban, 'unban'), { guildId: guild.id, recordId: ban.banid }));
        }
        await sendGuildLog(db, guild, settings, guildBanMessage(client, ban, active, changed));
    }), { recordId: ban.banid });
}

async function postDecision(client, db, kind, result, accept) {
    const { row, changedBan } = result;
    if (changedBan) await postBan(client, db, changedBan, kind === 'report');
    await dm(client, kind === 'report' ? row.reportedby : row.userid,
        { content: `Your ${kind} #${row.recordId} was ${accept ? 'accepted' : 'denied'}.` });
}

module.exports = { baseEmbed, button, reviewMessage, postReview, guildBanMessage, postBan, postDecision };

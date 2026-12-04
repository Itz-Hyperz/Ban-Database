const { RequestError, recordId } = require('../security');
const { currentGuild, loggingChannel, guildSettings, enforce } = require('../discord-access');
const { ActionRowBuilder, ButtonStyle } = require('discord.js');
const { button } = require('../notifications');

async function localModeration(client, db, interaction, [action, rawId]) {
    const banId = recordId(rawId);
    await interaction.deferUpdate();
    const guild = await currentGuild(client, interaction.guildId);
    const settings = await guildSettings(db, guild.id);
    if (interaction.channelId !== settings.logging || !await loggingChannel(guild, settings.logging)) {
        throw new RequestError(403, 'Use the moderation controls in the current guild log channel.');
    }
    const ban = await db.one('SELECT banid, userid, active FROM bannedusers WHERE banid = ?', [banId]);
    if (!ban || Boolean(ban.active) !== ['ban', 'release'].includes(action)) {
        throw new RequestError(409, 'This moderation notice is out of date.');
    }
    if (!await enforce(client, db, guild, ban, action, interaction.user.id)) {
        throw new RequestError(409, 'The local action could not be verified or is already complete.');
    }
    const next = { ban: ['release', 'Reverse bot-issued ban'], release: ['ban', 'Apply local ban'] }[action];
    const components = next ? [new ActionRowBuilder().addComponents(
        button(`local:${next[0]}:${banId}`, next[1], ButtonStyle.Secondary))] : [];
    await interaction.editReply({ content: 'Local moderation action completed.', components });
}

module.exports = { localModeration };

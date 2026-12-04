const { ApplicationCommandOptionType, MessageFlags } = require('discord.js');
const { RequestError, isOwner, text } = require('../../security');
const { notifyGuilds, sendGuildLog } = require('../../discord-access');
const { baseEmbed } = require('../../notifications');

exports.run = async (client, db, interaction) => {
    if (!isOwner(client.config, interaction.user.id)) throw new RequestError(403, 'This operation requires bot owner access.');
    const message = text(interaction.options.getString('message', true), 4096);
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const embed = baseEmbed(client, 'Announcement').setDescription(message);
    await notifyGuilds(client, db, (guild, settings) => sendGuildLog(db, guild, settings, { embeds: [embed] }));
    await interaction.editReply('Announcement processed.');
};
exports.info = { name: 'announce', description: 'Send an announcement to configured guild log channels.',
    options: [{ name: 'message', description: 'Announcement text', type: ApplicationCommandOptionType.String, required: true }] };

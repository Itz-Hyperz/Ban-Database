const { ActionRowBuilder, ButtonBuilder, ButtonStyle, MessageFlags } = require('discord.js');
const { inviteURL } = require('../../discord-access');

exports.run = async (client, db, interaction) => {
    await interaction.reply({
        components: [new ActionRowBuilder().addComponents(
            new ButtonBuilder().setLabel('Invite the bot').setStyle(ButtonStyle.Link).setURL(inviteURL(client.user.id)))],
        ...(client.config.commands.ephemeral && { flags: MessageFlags.Ephemeral }),
    });
};
exports.info = { name: 'invite', description: 'Get the invite link for this bot.' };

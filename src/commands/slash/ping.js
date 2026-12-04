const { MessageFlags } = require('discord.js');
const { baseEmbed } = require('../../notifications');

exports.run = async (client, db, interaction) => {
    await interaction.reply({ embeds: [baseEmbed(client, 'Latency').setDescription(`**${Date.now() - interaction.createdTimestamp} ms**`)],
        ...(client.config.commands.ephemeral && { flags: MessageFlags.Ephemeral }) });
};
exports.info = { name: 'ping', description: 'View the latency of this bot.' };

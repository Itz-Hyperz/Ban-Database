const { MessageFlags } = require('discord.js');
const { baseEmbed } = require('../../notifications');

exports.run = async (client, db, interaction) => {
    await interaction.reply({ embeds: [baseEmbed(client, 'Credits').setDescription(
        'Created by Hyperz, LouDawg, Joe Mama, Jordan2139 and Sandwich.')],
        ...(client.config.commands.ephemeral && { flags: MessageFlags.Ephemeral }) });
};
exports.info = { name: 'credits', description: 'View the creators of this bot.' };

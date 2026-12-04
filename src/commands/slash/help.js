const { ApplicationCommandOptionType, ActionRowBuilder, StringSelectMenuBuilder, MessageFlags } = require('discord.js');
const { baseEmbed } = require('../../notifications');

exports.run = async (client, db, interaction) => {
    const name = interaction.options.getString('command')?.toLowerCase();
    if (name) {
        const command = require('../registry').get(name);
        return interaction.reply({ content: command ? `**/${name}** — ${command.info.description}` : 'Unknown command.',
            flags: MessageFlags.Ephemeral });
    }
    const menu = new StringSelectMenuBuilder().setCustomId('helpPageSelect').setPlaceholder('Select a group')
        .setOptions(['User commands', 'Guild owner commands', 'Moderation commands', 'Credits'].map((label, index) => ({
            label, value: String(index),
        })));
    await interaction.reply({ flags: MessageFlags.Ephemeral,
        embeds: [baseEmbed(client, 'Help').setDescription(client.config.aboutServer.slice(0, 4096))],
        components: [new ActionRowBuilder().addComponents(menu)] });
};
exports.info = { name: 'help', description: 'View available bot commands.',
    options: [{ name: 'command', description: 'Look up a command', type: ApplicationCommandOptionType.String }] };

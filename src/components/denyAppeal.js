module.exports = async function(client, con, interaction) {
    const reason = new client.discord.TextInputComponent()
        .setCustomId('reason')
        .setLabel('Please input the reason for denial.')
        .setStyle('PARAGRAPH')
        .setMaxLength(1900)
        .setRequired(true);

    const modal = new client.discord.Modal()
        .setCustomId('appealDenyModal')
        .setTitle('Reason for denial')
        .addComponents(new client.discord.MessageActionRow().addComponents(reason));

    return interaction.showModal(modal);
};

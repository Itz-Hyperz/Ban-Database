module.exports = async function(client, con, interaction, data) {
    let embed = interaction.message.embeds[0];
    let confirmation = '**Appeal Received!**';
    const appealId = /^Appeal ID: ([1-9][0-9]{0,9})$/.exec(embed.footer?.text || '')?.[1];
    if (client.program && appealId) {
        const { origin } = client.program.settings;
        embed = new client.discord.MessageEmbed(embed).addFields({
            name: 'Ownership verification',
            value: '[Open staff verification review](' + origin + '/program/review/' + appealId + ')'
        });
        confirmation += '\n[Request or manage ownership verification](' + origin + '/program/appeals/' + appealId + ')';
    }
    let channel = await client.channels.cache.get(client.config.appealLogs)

    let buttons = new client.discord.MessageActionRow()
    .addComponents(
        new client.discord.MessageButton()
            .setCustomId('acceptAppeal')
            .setLabel(`Accept`)
            .setStyle('SUCCESS')
    )
    .addComponents(
        new client.discord.MessageButton()
            .setCustomId('denyAppeal')
            .setLabel(`Deny`)
            .setStyle('DANGER')
    )
    .addComponents(
        new client.discord.MessageButton()
            .setCustomId('updateReviewing')
            .setLabel(`Start Reviewing`)
            .setStyle('SECONDARY')
    )

    await channel.send({ embeds: [embed], components: [buttons] }).catch(e => {});
    return interaction.update({ content: confirmation, embeds: [], components: [], ephemeral: true }).catch(e => {});
};

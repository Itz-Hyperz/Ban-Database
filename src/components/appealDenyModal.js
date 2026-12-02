module.exports = async function(client, con, interaction, data) {
    let reportid = await interaction.fields.getTextInputValue('reportid');
    let reason = await interaction.fields.getTextInputValue('reason');

    reportid = reportid.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
    reason = reason.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");

    await con.query(`SELECT * FROM appeals WHERE appealid=${reportid} AND status=0`, async (err, row) => {
        if(err) throw err;
        if(!row[0]) return interaction.reply({content: `The appeal with the ID of ${reportid} could not be found or is marked complete!`, ephemeral: true}).catch(e => {});
        let embed = new client.discord.MessageEmbed()
        .setColor(client.config.themeColor)
        .setTitle(`Appeal Denied!`)
        .setDescription(`${interaction.user.tag} has denied your appeal.\n\n**Reason:**\n${reason}`)
        .setThumbnail(client.user.avatarURL({ dynamic: true }))
        .setTimestamp()
        try {
            await user.send({ embeds: [embed] }).catch(e => {});
        } catch(e) {}

        let sanitizedReason = reason.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
        let newWebReason = row[0].reason + ` | Denied by ${interaction.user.username} - Reason:\n${sanitizedReason}`;

        await con.query(`UPDATE appeals SET status=2, reason="${newWebReason}" WHERE appealid=${reportid}`, async (err, row) => { if(err) throw err; });
        
        let buttons = new client.discord.MessageActionRow()
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportDisabled')
                .setLabel(`Status:`)
                .setStyle('SECONDARY')
                .setDisabled(true)
        )
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportDisabled2')
                .setLabel(`Denied`)
                .setStyle('DANGER')
                .setDisabled(true)
        )
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportDisabled3')
                .setLabel(`Denied by:`)
                .setStyle('SECONDARY')
                .setDisabled(true)
        )
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportDisabled4')
                .setLabel(`${interaction.user.username}`)
                .setStyle('SECONDARY')
                .setDisabled(true)
        )

        await interaction.update({ content: `**Denial Reason:**\n${reason}`, components: [buttons] }).catch(e => {});
    });
    
};
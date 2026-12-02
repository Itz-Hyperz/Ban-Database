module.exports = async function(client, con, interaction, data) {
    let staffUser = interaction.user;

    let reportid = await interaction.fields.getTextInputValue('reportid');
    let reason = await interaction.fields.getTextInputValue('reason');

    reportid = reportid.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
    reason = reason.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");

    await con.query(`SELECT * FROM reports WHERE reportid=${reportid} AND status=0`, async (err, row) => {
        if(err) throw err;
        if(!row[0]) return interaction.reply({content: `The report with the ID of ${reportid} could not be found or is marked complete!`, ephemeral: true}).catch(e => {});
        let report = row[0];
        let user = await client.users.fetch(report.reportedby);
        if(!user) return interaction.reply({content: `The reporting user (${report.reportedby}) could not be found!`, ephemeral: true}).catch(e => {});
        let embed = new client.discord.MessageEmbed()
        .setColor(client.config.themeColor)
        .setTitle(`Report Denied!`)
        .setDescription(`${interaction.user.tag} has denied your report. There was either not enough evidence, or the report was not upheld. Feel free to create a new report, and better specify the evidence.\n\n**Reason:**\n${reason}`)
        .setThumbnail(client.user.avatarURL({ dynamic: true }))
        .setTimestamp()
        try {
            await user.send({ embeds: [embed] }).catch(e => {});
        } catch(e) {}

        let sanitizedReason = reason.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
        let newWebReason = row[0].reason + ` | Denied by ${interaction.user.username} - Reason:\n${sanitizedReason}`;

        await con.query(`UPDATE reports SET status=2, reason="${newWebReason}" WHERE reportid=${reportid}`, async (err, row) => { if(err) throw err; });
        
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
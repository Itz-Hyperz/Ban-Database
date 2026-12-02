module.exports = async function(client, con, interaction, data) {
    let reportId = Number(interaction.message.embeds[0].footer.text.replaceAll('Report ID: ', ''))
    await con.query(`SELECT * FROM reports WHERE reportid=${reportId}`, async (err, row) => {
        if(err) throw err;
        let report = row[0];

        const modal = new client.discord.Modal()
            .setCustomId('reportDenyModal')
            .setTitle(`Reason for denial.`);
            
            const reportid = new client.discord.TextInputComponent()
            .setCustomId('reportid')
            .setLabel(`Report ID. (${report.reportid} DONT CHANGE)`)
            .setStyle('SHORT')
            .setValue(`${report.reportid}`)
            .setRequired(true);

            const reason = new client.discord.TextInputComponent()
            .setCustomId('reason')
            .setLabel("Please input the reason for denial.")
            .setStyle('PARAGRAPH')
            .setRequired(true);

            const one = new client.discord.MessageActionRow().addComponents(reason);
            const two = new client.discord.MessageActionRow().addComponents(reportid);

            await modal.addComponents(one);
            await modal.addComponents(two);
            await interaction.showModal(modal);

        // let embed = new client.discord.MessageEmbed()
        // .setColor(client.config.themeColor)
        // .setTitle(`Report Denied!`)
        // .setDescription(`${interaction.user.tag} has denied your report. There was either not enough evidence, or the report was not upheld. Feel free to create a new report, and better specify the evidence.`)
        // .setThumbnail(client.user.avatarURL({ dynamic: true }))
        // .setTimestamp()
        // try {
        //     await user.send({ embeds: [embed] }).catch(e => {});
        // } catch(e) {}
        
        // let buttons = new client.discord.MessageActionRow()
        // .addComponents(
        //     new client.discord.MessageButton()
        //         .setCustomId('reportDisabled')
        //         .setLabel(`Status:`)
        //         .setStyle('SECONDARY')
        //         .setDisabled(true)
        // )
        // .addComponents(
        //     new client.discord.MessageButton()
        //         .setCustomId('reportDisabled2')
        //         .setLabel(`Denied`)
        //         .setStyle('DANGER')
        //         .setDisabled(true)
        // )
        // .addComponents(
        //     new client.discord.MessageButton()
        //         .setCustomId('reportDisabled')
        //         .setLabel(`Denied by:`)
        //         .setStyle('SECONDARY')
        //         .setDisabled(true)
        // )
        // .addComponents(
        //     new client.discord.MessageButton()
        //         .setCustomId('reportDisabled2')
        //         .setLabel(`${interaction.user.username}`)
        //         .setStyle('SECONDARY')
        //         .setDisabled(true)
        // )

        // await interaction.update({ components: [buttons] }).catch(e => {});
    });
};
module.exports = async function(client, con, interaction, data) {
    let staffUser = interaction.user;

    let reportid = await interaction.fields.getTextInputValue('reportid');
    let reason = await interaction.fields.getTextInputValue('reason');
    let proof = await interaction.fields.getTextInputValue('proof');

    reportid = reportid.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
    reason = reason.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
    proof = proof.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");

    await con.query(`SELECT * FROM reports WHERE reportid=${reportid}`, async (err, row) => {
        if(err) throw err;
        if(!row[0]) return interaction.reply({content: `The report with the ID of ${reportid} could not be found!`, ephemeral: true}).catch(e => {});
        let report = row[0];
        let user = await client.users.fetch(report.reportedby);
        if(!user) return interaction.reply({content: `The reporting user (${report.reportedby}) could not be found!`, ephemeral: true}).catch(e => {});
        let embed = new client.discord.MessageEmbed()
        .setColor(client.config.themeColor)
        .setTitle(`Report Accepted!`)
        .setDescription(`${interaction.user.tag} has accepted your report. It has now entered the processing phase...`)
        .setThumbnail(client.user.avatarURL({ dynamic: true }))
        .setTimestamp()
        try {
            await user.send({ embeds: [embed] }).catch(e => {});
        } catch(e) {}

        await con.query(`UPDATE reports SET status=1 WHERE reportid=${reportid}`, async (err, row) => { if(err) throw err; });

        let redefproof;
        if(report.proof.includes(' ')) {
            redefproof = proof.split(' ')[0];
        } else {
            redefproof = proof;
        }

        await client.utils.addBan(client, con, report.userid, reason, redefproof, interaction.user.id);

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
                .setLabel(`Accepted`)
                .setStyle('SUCCESS')
                .setDisabled(true)
        )
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportDisabled3')
                .setLabel(`Accepted by:`)
                .setStyle('SECONDARY')
                .setDisabled(true)
        )
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportDisabled4')
                .setLabel(`${interaction.user.tag}`)
                .setStyle('SECONDARY')
                .setDisabled(true)
        )

        await interaction.update({ components: [buttons], ephemeral: true }).catch(e => {});
    });
    
};
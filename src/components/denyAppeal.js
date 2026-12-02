module.exports = async function(client, con, interaction, data) {
    let appealId = Number(interaction.message.embeds[0].footer.text.replaceAll('Appeal ID: ', ''))
    await con.query(`SELECT * FROM appeals WHERE appealid=${appealId}`, async (err, row) => {
        if(err) throw err;
        let appeal = row[0];
        let user = await client.users.fetch(appeal.userid);

        const modal = new client.discord.Modal()
            .setCustomId('appealDenyModal')
            .setTitle(`Reason for denial.`);
            
            const reportid = new client.discord.TextInputComponent()
            .setCustomId('reportid')
            .setLabel(`Appeal ID. (${appeal.appealid} DONT CHANGE)`)
            .setStyle('SHORT')
            .setValue(`${appeal.appealid}`)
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
        // .setTitle(`Appeal Denied!`)
        // .setDescription(`${interaction.user.tag} has denied your appeal. Feel free to create a ticket within our Discord for more information!`)
        // .setThumbnail(client.user.avatarURL({ dynamic: true }))
        // .setTimestamp()
        // try {
        //     await user.send({ embeds: [embed] }).catch(e => {});
        // } catch(e) {}
        
        // let buttons = new client.discord.MessageActionRow()
        // .addComponents(
        //     new client.discord.MessageButton()
        //         .setCustomId('appealDisabled')
        //         .setLabel(`Status:`)
        //         .setStyle('SECONDARY')
        //         .setDisabled(true)
        // )
        // .addComponents(
        //     new client.discord.MessageButton()
        //         .setCustomId('appealDisabled2')
        //         .setLabel(`Denied`)
        //         .setStyle('DANGER')
        //         .setDisabled(true)
        // )

        // await interaction.update({ components: [buttons] }).catch(e => {});
    });
};
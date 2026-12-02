module.exports = async function(client, con, interaction, data) {
    let appealId = Number(interaction.message.embeds[0].footer.text.replaceAll('Appeal ID: ', ''))
    await con.query(`SELECT * FROM staff WHERE userid="${interaction.user.id}"`, async (err, row) => {
        if(err) throw err;
        if(!row[0]) return interaction.reply({ content: "You are not a staff member in this database.", ephemeral: true }).catch(e => {});
        await con.query(`SELECT * FROM appeals WHERE appealid=${appealId} AND status=0`, async (err, row) => {
            if(err) throw err;
            if(!row[0]) return interaction.reply({content: `The appeal with the ID of ${appealId} could not be found or is marked complete!`, ephemeral: true}).catch(e => {});
            let appeal = row[0];
            let user = await client.users.fetch(appeal.userid);
            
            let embed = new client.discord.MessageEmbed()
            .setColor(client.config.themeColor)
            .setTitle(`Appeal Accepted!`)
            .setDescription(`${interaction.user.tag} has accepted your appeal. It has now entered the processing phase...`)
            .setThumbnail(client.user.avatarURL({ dynamic: true }))
            .setTimestamp()
            try {
                await user.send({ embeds: [embed] }).catch(e => {});
            } catch(e) {}

            await con.query(`UPDATE appeals SET status=1 WHERE appealid=${appealId}`, async (err, row) => { if(err) throw err; });
        
            await client.utils.removeBan(client, con, appeal.userid, interaction.user.id);

            let buttons = new client.discord.MessageActionRow()
            .addComponents(
                new client.discord.MessageButton()
                    .setCustomId('appealDisabled')
                    .setLabel(`Status:`)
                    .setStyle('SECONDARY')
                    .setDisabled(true)
            )
            .addComponents(
                new client.discord.MessageButton()
                    .setCustomId('appealDisabled2')
                    .setLabel(`Accepted`)
                    .setStyle('SUCCESS')
                    .setDisabled(true)
            )
            .addComponents(
            new client.discord.MessageButton()
                .setCustomId('appealDisabled3')
                .setLabel(`Accepted by:`)
                .setStyle('SECONDARY')
                .setDisabled(true)
            )
            .addComponents(
                new client.discord.MessageButton()
                    .setCustomId('appealDisabled4')
                    .setLabel(`${interaction.user.tag}`)
                    .setStyle('SECONDARY')
                    .setDisabled(true)
            )

            await interaction.update({ components: [buttons], ephemeral: true }).catch(e => {});

        });
    });
};
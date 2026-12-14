module.exports = async function(client, con, interaction, data) {
    let reporter = interaction.user;
    let userid = await interaction.fields.getTextInputValue('userid');
    let reason = await interaction.fields.getTextInputValue('reason');
    let proof = await interaction.fields.getTextInputValue('proof');

    await interaction.deferReply({ ephemeral: true }).catch(e => {});

    userid = userid.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "").replaceAll(' ', '');
    reason = reason.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
    proof = proof.replaceAll(`'`, ``).replaceAll('"', '').replaceAll("'", "");
    
    if(isNaN(userid)) return interaction.editReply({content: `Input: \`${userid}\`\nis not a valid number. It should look like: \`123456789876543210\` so make sure your not including any text, spaces, or colons (\`:\`). __If you are reporting multiple people, you need to make multiple reports.__`}).catch(e => {});
    let user = await client.users.fetch(userid);
    if(!user) return interaction.editReply({content: 'The user you\'ve reported could not be found!'}).catch(e => {});

    await con.query(`INSERT INTO reports (status, userid, reason, proof, reportedby) VALUES (0, "${userid}", "${reason}", "${proof}", "${interaction.user.id}")`, async (err, row) => {
        if(err) throw err;
        let reportConfirmEmbed = new client.discord.MessageEmbed()
        .setColor(client.config.themeColor)
        .setTitle("Confirm Report")
        .setThumbnail(client.user.avatarURL({ dynamic: true }))
        .addFields(
            { name: "__Reporter Info__", value: `**User Tag:** ||${reporter.tag}||\n**User ID:** [\`${reporter.id}\`](https://discord.com/users/${reporter.id})`, inline: true },
            { name: "__Defendant Info__", value: `**User Tag:** ||${user.tag}||\n**User ID:** [\`${user.id}\`](https://discord.com/users/${user.id})`, inline: true },
            { name: "Reason for Report", value: `\`\`\`${reason}\`\`\``, inline: false },
            { name: "Provided Evidence", value: `${proof.replaceAll(" ", " \n")}`, inline: false },
        )
        .setFooter({ text: `Report ID: ${row.insertId}`, iconURL: client.user.avatarURL({ dynamic: true }) });

        let buttons = new client.discord.MessageActionRow()
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportConfirm')
                .setLabel(`Confirm`)
                .setStyle('SUCCESS')
        )
        .addComponents(
            new client.discord.MessageButton()
                .setCustomId('reportDeny')
                .setLabel(`Deny`)
                .setStyle('DANGER')
        )

        await interaction.editReply({ content: "Does this all look right?", embeds: [reportConfirmEmbed], components: [buttons] }).catch(e => {});
    });
    
};

exports.run = async function(client, con, interaction, data) {
    let userid = await interaction.options.getString('userid');
    userid = userid.replaceAll('"', '').replaceAll("'", "").replaceAll("`", "");

    await interaction.deferReply({ ephemeral: true }).catch(e => {});

    await con.query(`SELECT * FROM bannedusers WHERE userid="${userid}" ORDER BY active DESC, banid DESC`, async function(err, rows) {
        if(err) throw err;
        if(!rows[0]) return interaction.editReply({ content: "That user has no bans in our database." }).catch(e => {});

        let banned;
        try {
            banned = await client.users.fetch(userid);
        } catch(e) {
            return interaction.editReply({ content: "That user does not exist anymore." }).catch(e => {});
        }

        const curr = 0;
        const ban = rows[curr];

        let staff;
        try {
            staff = await client.users.fetch(ban.bannedby);
        } catch(e) {
            staff = { id: ban.bannedby, tag: "Unknown User" };
        }

        let embed = new client.discord.MessageEmbed()
            .setColor(client.config.themeColor)
            .setTitle("Ban Record")
            .setURL(ban.proof)
            .setThumbnail(client.user.avatarURL({ dynamic: true }))
            .setAuthor({ 
                name: ban.active ? "🟢 Active Ban" : "🔴 Inactive Ban", 
                iconURL: client.user.avatarURL({ dynamic: true }) 
            })
            .addFields(
                { name: "__Banned User__", value: `**ID:** ${banned.id}\n**Tag:** [||\`${banned.tag}\`||](https://discord.com/users/${banned.id})`, inline: true },
                { name: "__Staff Member__", value: `**ID:** ${staff.id}\n**Tag:** [${staff.tag}](https://discord.com/users/${staff.id})`, inline: true },
                { name: "Reason", value: `${ban.reason}`, inline: false },
            )
            .setFooter({ 
                text: `Ban ID: ${ban.banid}  •  Page ${curr + 1} of ${rows.length}`, 
                iconURL: client.user.avatarURL({ dynamic: true }) 
            });

        try {
            embed.setImage(ban.proof);
        } catch(e) {}

        let components = [];
        if (rows.length > 1) {
            const buttons = new client.discord.MessageActionRow()
                .addComponents(
                    new client.discord.MessageButton()
                        .setStyle('SECONDARY')
                        .setLabel('Back')
                        .setCustomId('backSearch')
                )
                .addComponents(
                    new client.discord.MessageButton()
                        .setStyle('SECONDARY')
                        .setLabel('Next')
                        .setCustomId('nextSearch')
                );
            components.push(buttons);
        }

        await interaction.editReply({ embeds: [embed], components }).catch(e => { console.log(e) });
    });
};

exports.info = {
    name: 'search',
    description: 'Check if a user is banned in the database',
    options: [
        {
            name: 'userid',
            description: 'The user Id to check.',
            required: true,
            type: 'STRING'
        }
    ]
}
